import { marketFactors, WINDOW, type FactorReading } from "./factors";
import { MODEL_TFS, scoreFactors, versionAt, type ModelFile, type ModelTf, type TfSignal } from "./signal";
import { TF_MS, type Candle } from "./types";

/** How long a signal is held, and how much history measures it. */
export const HORIZONS: Record<ModelTf, { bars: number; label: string; days: number }> = {
  "15m": { bars: 16, label: "4h", days: 730 },
  "1h": { bars: 24, label: "24h", days: 1600 },
  "4h": { bars: 6, label: "24h", days: 1600 },
};
export const MIN_N = 30;
export const MIN_EDGE = 0.02;
export const Z_CRIT = 1.96;
export const RECENT_DAYS = 90;
const DAY = 86_400_000;

export type Side = "LONG" | "SHORT";
export type Verdict = "edge" | "none" | "few";

export interface MarketSample {
  coin: string;
  /** Open time of the evaluated (last closed) candle. */
  t: number;
  readings: FactorReading[];
  /** Forward return over the horizon. */
  r: number;
}

export interface Sample {
  t: number;
  signal: TfSignal;
  r: number;
}

/** All coins at every `step`-th candle of [fromMs, toMs): factors on the 120 candles closed by then, and what the price did next. */
export function sampleMarket(tf: ModelTf, series: ReadonlyMap<string, readonly Candle[]>, step: number, fromMs: number, toMs: number): MarketSample[] {
  const ms = TF_MS[tf];
  const bars = HORIZONS[tf].bars;
  const closed = new Map([...series].map(([id, c]) => [id, c.filter((x) => x.closed)]));
  const index = new Map([...closed].map(([id, c]) => [id, new Map(c.map((x, i) => [x.t, i]))]));
  const starts = [...closed.values()].filter((c) => c.length).map((c) => (c[0] as Candle).t);
  const ends = [...closed.values()].filter((c) => c.length).map((c) => (c.at(-1) as Candle).t);
  if (!starts.length) return [];
  // The grid is tied to the clock, so the same moments are evaluated whatever the first candle is.
  const grid = step * ms;
  const first = Math.max(fromMs, Math.min(...starts) + (WINDOW - 1) * ms);
  const last = Math.min(toMs - 1, Math.max(...ends) - bars * ms);
  const out: MarketSample[] = [];
  for (let t = Math.ceil(first / grid) * grid; t <= last; t += grid) {
    const windows = new Map<string, Candle[]>();
    const ahead = new Map<string, number>();
    for (const [id, c] of closed) {
      const i = index.get(id)?.get(t);
      if (i === undefined || i < WINDOW - 1) continue;
      // A gap would silently stretch the window or the horizon: leave the coin out.
      if ((c[i - WINDOW + 1] as Candle).t !== t - (WINDOW - 1) * ms) continue;
      windows.set(id, c.slice(i - WINDOW + 1, i + 1));
      const end = c[i + bars];
      if (end && end.t === t + bars * ms) ahead.set(id, end.c / (c[i] as Candle).c - 1);
    }
    for (const [coin, readings] of marketFactors(windows)) {
      const r = ahead.get(coin);
      if (r !== undefined) out.push({ coin, t, readings, r });
    }
  }
  return out;
}

export interface Bucket {
  n: number;
  /** Distinct moments: 20 coins at one moment are not 20 independent cases. */
  nEff: number;
  hit: number;
  base: number;
  edge: number;
  avgMovePct: number;
  verdict: Verdict;
  recent: { n: number; hit: number; base: number };
}

const won = (r: number, s: number) => r * s > 0;
const share = (xs: readonly Sample[], s: number) => (xs.length ? xs.filter((x) => won(x.r, s)).length / xs.length : 0);

/** Moments and the standard error of the hit rate with coins of one moment treated as one cluster (they move together, but not in lockstep). */
function clustered(xs: readonly Sample[], s: number, hit: number): { nEff: number; se: number } {
  const sums = new Map<number, number>();
  for (const x of xs) sums.set(x.t, (sums.get(x.t) ?? 0) + (won(x.r, s) ? 1 : 0) - hit);
  const ss = [...sums.values()].reduce((a, v) => a + v * v, 0);
  return { nEff: sums.size, se: xs.length ? Math.sqrt(ss) / xs.length : 0 };
}

/** Accuracy of `samples` (all with direction `dir`) against always taking `dir` on `all` samples of the same coin/tf (or pool). */
export function bucketStats(samples: readonly Sample[], all: readonly Sample[], dir: Side, nowMs: number): Bucket {
  const s = dir === "LONG" ? 1 : -1;
  const n = samples.length;
  const hit = share(samples, s);
  const base = share(all, s);
  const edge = hit - base;
  const { nEff, se } = clustered(samples, s, hit);
  const since = nowMs - RECENT_DAYS * DAY;
  const rs = samples.filter((x) => x.t >= since);
  const ra = all.filter((x) => x.t >= since);
  return {
    n,
    nEff,
    hit,
    base,
    edge,
    avgMovePct: n ? (samples.reduce((acc, x) => acc + x.r * s, 0) / n) * 100 : 0,
    verdict: nEff < MIN_N ? "few" : edge >= MIN_EDGE && edge >= Z_CRIT * se - 1e-9 ? "edge" : "none",
    recent: { n: rs.length, hit: share(rs, s), base: share(ra, s) },
  };
}

export type BySide = Partial<Record<Side, Bucket>>;

export interface StatsFile {
  generatedAt: string;
  /** Id of the model measured. */
  model: string;
  horizons: Partial<Record<ModelTf, string>>;
  pooled: Partial<Record<ModelTf, BySide>>;
  coins: Record<string, Partial<Record<ModelTf, BySide>>>;
  errors: Record<string, string>;
}

const bySide = (samples: readonly Sample[], nowMs: number): BySide =>
  Object.fromEntries((["LONG", "SHORT"] as const).map((dir) => [dir, bucketStats(samples.filter((x) => x.signal.direction === dir), samples, dir, nowMs)]));

/** Accuracy of the signal the app would have shown: every moment is scored with the weights known by then. */
export function buildStats(byTf: Partial<Record<ModelTf, MarketSample[]>>, nowMs: number, model: ModelFile, errors: Record<string, string>): StatsFile {
  const coins: StatsFile["coins"] = {};
  const pooled: StatsFile["pooled"] = {};
  const horizons: StatsFile["horizons"] = {};
  for (const tf of MODEL_TFS) {
    horizons[tf] = HORIZONS[tf].label;
    const byCoin = new Map<string, Sample[]>();
    for (const m of byTf[tf] ?? []) {
      const v = versionAt(tf, m.t + TF_MS[tf], model);
      if (!v) continue;
      const s = { t: m.t, signal: scoreFactors(tf, m.readings, v), r: m.r };
      const xs = byCoin.get(m.coin);
      if (xs) xs.push(s);
      else byCoin.set(m.coin, [s]);
    }
    if (!byCoin.size) continue;
    pooled[tf] = bySide([...byCoin.values()].flat(), nowMs);
    for (const [coin, xs] of byCoin) (coins[coin] ??= {})[tf] = bySide(xs, nowMs);
  }
  return { generatedAt: new Date(nowMs).toISOString(), model: model.id, horizons, pooled, coins, errors };
}
