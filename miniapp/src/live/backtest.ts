import type { FactorReading } from "./factors";
import { SETUP_IDS, setupOf, SETUPS, type ModelFile, type ModelTf, type SetupId, type TfSignal } from "./signal";
import { groupBy, signalsAt, tape, type Tapes } from "./tape";
import { TF_MS, type Candle } from "./types";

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
  coin: string;
  /** Moment of the decision: the end of the last closed candle. */
  t: number;
  signal: TfSignal;
  /** Forward return over the setup's horizon. */
  r: number;
}

/** Candles from the evaluated one to the end of the horizon the weights of `tf` are fitted for. */
export const targetBars = (tf: ModelTf): number => SETUPS[setupOf(tf)].horizonMs / TF_MS[tf];

/** All coins at every `step`-th candle opened in [fromMs, toMs): factors on the 120 candles closed by its end, and what the price did next. */
export function sampleMarket(tf: ModelTf, series: ReadonlyMap<string, readonly Candle[]>, step: number, fromMs: number, toMs: number): MarketSample[] {
  const ms = TF_MS[tf];
  const p = tape(tf, series);
  const horizon = targetBars(tf) * ms;
  // The grid is tied to the clock, so the same moments are evaluated whatever the first candle is.
  const grid = step * ms;
  const out: MarketSample[] = [];
  for (let t = Math.ceil(Math.max(fromMs, p.start) / grid) * grid; t <= Math.min(toMs - 1, p.end - ms); t += grid) {
    const end = t + ms;
    for (const [coin, readings] of p.readings(end)) {
      const r = p.forward(coin, end, horizon);
      if (r !== null) out.push({ coin, t, readings, r });
    }
  }
  return out;
}

/** Candles between two evaluated moments. With 5 every hour of the day gets its turn; a grid as rare as the horizon would judge the signal by one hour's luck. */
const STEP_BARS = 5;
const stepOf = (id: SetupId) => STEP_BARS * TF_MS[SETUPS[id].tfs[0] as ModelTf];

/** The signal the app would have shown at every fifth candle of [fromMs, toMs), and what the price did over its horizon. */
export function sampleSetup(id: SetupId, tapes: Tapes, model: ModelFile, fromMs: number, toMs: number): Sample[] {
  const { tfs, horizonMs } = SETUPS[id];
  const base = tfs[0] as ModelTf;
  const p = tapes[base];
  if (!p) return [];
  const step = stepOf(id);
  const out: Sample[] = [];
  for (let at = Math.ceil(Math.max(fromMs, p.start) / step) * step; at < toMs && at + horizonMs <= p.end; at += step) {
    for (const [coin, signal] of signalsAt(id, tapes, at, model)) {
      const r = p.forward(coin, at, horizonMs);
      if (r !== null) out.push({ coin, t: at, signal, r });
    }
  }
  return out;
}

export interface Bucket {
  /** Cases without overlap: five signals within one horizon are not five trades. */
  n: number;
  /** Separate periods of two horizons: what the verdict counts, as coins and neighbouring hours move together. */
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

/** Separate periods and the standard error of the hit rate, with everything inside one period treated as one cluster (coins and overlapping cases move together, but not in lockstep). */
function clustered(xs: readonly Sample[], s: number, hit: number, periodMs: number): { nEff: number; se: number } {
  const sums = new Map<number, number>();
  for (const x of xs) {
    const k = Math.floor(x.t / periodMs);
    sums.set(k, (sums.get(k) ?? 0) + (won(x.r, s) ? 1 : 0) - hit);
  }
  const ss = [...sums.values()].reduce((a, v) => a + v * v, 0);
  return { nEff: sums.size, se: xs.length ? Math.sqrt(ss) / xs.length : 0 };
}

export interface Grid {
  horizonMs: number;
  stepMs: number;
}
/** Cases that do not overlap: every moment stands on its own. */
const APART: Grid = { horizonMs: 0.5, stepMs: 0.5 };

/** Accuracy of `samples` (all with direction `dir`) against always taking `dir` on `all` samples of the same coin/tf (or pool). */
export function bucketStats(samples: readonly Sample[], all: readonly Sample[], dir: Side, nowMs: number, grid: Grid = APART): Bucket {
  const s = dir === "LONG" ? 1 : -1;
  const n = samples.length;
  const hit = share(samples, s);
  const base = share(all, s);
  const edge = hit - base;
  const { nEff, se } = clustered(samples, s, hit, 2 * grid.horizonMs);
  const apart = (count: number) => Math.round((count * grid.stepMs) / grid.horizonMs);
  const since = nowMs - RECENT_DAYS * DAY;
  const rs = samples.filter((x) => x.t >= since);
  const ra = all.filter((x) => x.t >= since);
  return {
    n: apart(n),
    nEff,
    hit,
    base,
    edge,
    avgMovePct: n ? (samples.reduce((acc, x) => acc + x.r * s, 0) / n) * 100 : 0,
    verdict: nEff < MIN_N ? "few" : edge >= MIN_EDGE && edge >= Z_CRIT * se - 1e-9 ? "edge" : "none",
    recent: { n: apart(rs.length), hit: share(rs, s), base: share(ra, s) },
  };
}

export type BySide = Partial<Record<Side, Bucket>>;

export interface StatsFile {
  generatedAt: string;
  /** Id of the model measured. */
  model: string;
  horizons: Partial<Record<SetupId, string>>;
  pooled: Partial<Record<SetupId, BySide>>;
  coins: Record<string, Partial<Record<SetupId, BySide>>>;
  errors: Record<string, string>;
}

const bySide = (samples: readonly Sample[], nowMs: number, grid: Grid): BySide =>
  Object.fromEntries((["LONG", "SHORT"] as const).map((dir) => [dir, bucketStats(samples.filter((x) => x.signal.direction === dir), samples, dir, nowMs, grid)]));

/** Accuracy of every signal, all coins together and each on its own. */
export function buildStats(samples: Partial<Record<SetupId, Sample[]>>, nowMs: number, modelId: string, errors: Record<string, string>): StatsFile {
  const out: StatsFile = { generatedAt: new Date(nowMs).toISOString(), model: modelId, horizons: {}, pooled: {}, coins: {}, errors };
  for (const id of SETUP_IDS) {
    out.horizons[id] = SETUPS[id].label;
    const xs = samples[id] ?? [];
    if (!xs.length) continue;
    const grid = { horizonMs: SETUPS[id].horizonMs, stepMs: stepOf(id) };
    out.pooled[id] = bySide(xs, nowMs, grid);
    for (const [coin, own] of groupBy(xs, (x) => x.coin)) (out.coins[coin] ??= {})[id] = bySide(own, nowMs, grid);
  }
  return out;
}
