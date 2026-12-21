import { analyzeTf, type TfAnalysis } from "./indicators";
import { scoreTf, type Direction, type TfSignal } from "./signal";
import { readTools, TOOL_KEYS, type ToolKey, type ToolReading } from "./tools";
import { TF_MS, TFS, type Candle, type Tf } from "./types";

export const HORIZONS: Record<Tf, { bars: number; label: string; days: number }> = {
  "15m": { bars: 16, label: "4h", days: 365 },
  "1h": { bars: 24, label: "24h", days: 730 },
  "4h": { bars: 18, label: "3d", days: 1095 },
  "1d": { bars: 7, label: "7d", days: 1460 },
};
export const WINDOW = 120;
export const MIN_N = 30;
export const MIN_EDGE = 0.02;
export const Z_CRIT = 1.96;
export const RECENT_DAYS = 90;
export const DEV_SHARE = 0.7;
export const TOOL_MIN_DIFF = 0.03;
export const TOOL_MIN_N = 100;
export const REGIME_MIN_DIFF = 0.01;
const DAY = 86_400_000;
const WEEK_MS = 7 * DAY;

export type Side = "LONG" | "SHORT";
export type ScoredGrade = "moderate" | "strong";
export type Verdict = "edge" | "none" | "few";

export interface Sample {
  /** Open time of the evaluated (last closed) candle. */
  t: number;
  a: TfAnalysis;
  readings: ToolReading[];
  /** Signal without any tool. */
  base: TfSignal;
  /** Signal with the accepted tools — what the app shows. */
  signal: TfSignal;
  /** Forward return over the horizon. */
  r: number;
}

/** Index of the first element with closeTime > limit (candles sorted by t). */
function cut(c: readonly Candle[], periodMs: number, limit: number): number {
  let lo = 0;
  let hi = c.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((c[mid] as Candle).t + periodMs <= limit) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Non-overlapping evaluation points of one coin/tf: every `bars`-th closed candle from index WINDOW−1. */
export function sampleSeries(tf: Tf, candles: readonly Candle[], higher: readonly Candle[] | null, btc: readonly Candle[] | null, isBtc: boolean, accepted: readonly ToolKey[]): Sample[] {
  const c = candles.filter((x) => x.closed);
  const bars = HORIZONS[tf].bars;
  const higherMs = tf === "1d" ? WEEK_MS : TF_MS[TFS[TFS.indexOf(tf) + 1] as Tf];
  const out: Sample[] = [];
  for (let i = WINDOW - 1; i + bars < c.length; i += bars) {
    const now = c[i] as Candle;
    const ahead = c[i + bars] as Candle;
    // A gap in the history would silently stretch the horizon: skip such points.
    if (ahead.t - now.t !== bars * TF_MS[tf]) continue;
    const win = c.slice(i - WINDOW + 1, i + 1);
    const a = analyzeTf(tf, win);
    if (!a) continue;
    const evalAt = now.t + TF_MS[tf];
    const hEnd = higher ? cut(higher, higherMs, evalAt) : 0;
    const bEnd = btc ? cut(btc, TF_MS[tf], evalAt) : 0;
    const readings = readTools({
      tf,
      candles: win,
      higher: higher ? higher.slice(Math.max(0, hEnd - WINDOW), hEnd) : null,
      btc: btc ? btc.slice(Math.max(0, bEnd - WINDOW), bEnd) : null,
      isBtc,
    });
    const base = scoreTf(a, null);
    const signal = accepted.length ? scoreTf(a, null, { readings, accepted }) : base;
    out.push({ t: now.t, a, readings, base, signal, r: ahead.c / now.c - 1 });
  }
  return out;
}

export interface Bucket {
  n: number;
  /** Distinct timestamps: coins sampled at the same moment move together, so they count once for significance. */
  nEff: number;
  hit: number;
  base: number;
  edge: number;
  avgMovePct: number;
  verdict: Verdict;
  recent: { n: number; hit: number; base: number };
}

const dirSign = (d: Direction) => (d === "LONG" ? 1 : d === "SHORT" ? -1 : 0);
const won = (r: number, s: number) => r * s > 0;
const share = (xs: readonly Sample[], s: number) => (xs.length ? xs.filter((x) => won(x.r, s)).length / xs.length : 0);

const clusters = (xs: readonly Sample[]) => new Set(xs.map((x) => x.t)).size;

/** Verdict from the hit rate against the base rate; `nEff` (independent moments) sets the significance. */
export function verdictOf(n: number, hit: number, base: number, nEff = n): Verdict {
  if (nEff < MIN_N) return "few";
  const edge = hit - base;
  const se = Math.sqrt((base * (1 - base)) / nEff);
  return edge >= MIN_EDGE && se > 0 && edge / se >= Z_CRIT - 1e-9 ? "edge" : "none";
}

/** Accuracy of `samples` (all with direction `dir`) against always taking `dir` on `all` samples of the same coin/tf (or pool). */
export function bucketStats(samples: readonly Sample[], all: readonly Sample[], dir: Side, nowMs: number): Bucket {
  const s = dir === "LONG" ? 1 : -1;
  const n = samples.length;
  const nEff = clusters(samples);
  const hit = share(samples, s);
  const base = share(all, s);
  const since = nowMs - RECENT_DAYS * DAY;
  const rs = samples.filter((x) => x.t >= since);
  const ra = all.filter((x) => x.t >= since);
  return {
    n,
    nEff,
    hit,
    base,
    edge: hit - base,
    avgMovePct: n ? (samples.reduce((acc, x) => acc + x.r * s, 0) / n) * 100 : 0,
    verdict: verdictOf(n, hit, base, nEff),
    recent: { n: rs.length, hit: share(rs, s), base: share(ra, s) },
  };
}

export type DirGradeMap = Partial<Record<Side, Partial<Record<ScoredGrade, Bucket>>>>;

export interface StatsFile {
  generatedAt: string;
  acceptedTools: Partial<Record<Tf, ToolKey[]>>;
  horizons: Record<Tf, string>;
  pooled: Partial<Record<Tf, DirGradeMap>>;
  coins: Record<string, Partial<Record<Tf, DirGradeMap>>>;
  errors: Record<string, string>;
}

function grid(samples: readonly Sample[], nowMs: number): DirGradeMap {
  const out: DirGradeMap = {};
  for (const dir of ["LONG", "SHORT"] as const) {
    for (const g of ["moderate", "strong"] as const) {
      const xs = samples.filter((x) => x.signal.direction === dir && x.signal.grade === g);
      (out[dir] ??= {})[g] = bucketStats(xs, samples, dir, nowMs);
    }
  }
  return out;
}

export type ByCoin = Record<string, Partial<Record<Tf, Sample[]>>>;

export function buildStats(byCoin: ByCoin, nowMs: number, accepted: Partial<Record<Tf, readonly ToolKey[]>>, errors: Record<string, string>): StatsFile {
  const coins: StatsFile["coins"] = {};
  const pooled: StatsFile["pooled"] = {};
  for (const tf of TFS) {
    const pool: Sample[] = [];
    for (const [coin, m] of Object.entries(byCoin)) {
      const xs = m[tf];
      if (!xs?.length) continue;
      (coins[coin] ??= {})[tf] = grid(xs, nowMs);
      pool.push(...xs);
    }
    if (pool.length) pooled[tf] = grid(pool, nowMs);
  }
  const acceptedTools: StatsFile["acceptedTools"] = {};
  for (const tf of TFS) acceptedTools[tf] = [...(accepted[tf] ?? [])];
  const horizons = Object.fromEntries(TFS.map((tf) => [tf, HORIZONS[tf].label])) as Record<Tf, string>;
  return { generatedAt: new Date(nowMs).toISOString(), acceptedTools, horizons, pooled, coins, errors };
}

export interface ToolEval {
  tool: ToolKey;
  tf: Tf;
  /** Test split. For regime: "agree" = signals rescored with the regime scaling, "disagree" = plain signals, on the same points.
   *  Acceptance compares edges over the market (not raw hit rates); z counts co-timed samples once. */
  nAgree: number;
  nDisagree: number;
  hitAgree: number;
  hitDisagree: number;
  z: number;
  /** hitAgree − hitDisagree on the dev split. */
  devDiff: number;
  devSameSign: boolean;
  accepted: boolean;
}

export interface ToolReport {
  generatedAt: string;
  results: ToolEval[];
}

interface Arm {
  n: number;
  hits: number;
  /** Sum of (won − base rate of that direction): the edge over always taking that side. */
  excess: number;
  times: Set<number>;
}
const arm = (): Arm => ({ n: 0, hits: 0, excess: 0, times: new Set() });

function push(a: Arm, x: Sample, s: number, baseUp: number) {
  const w = won(x.r, s);
  a.n++;
  if (w) a.hits++;
  a.excess += (w ? 1 : 0) - (s > 0 ? baseUp : 1 - baseUp);
  a.times.add(x.t);
}

/** Difference of the two arms' edges over the market, z with co-timed samples counted once. */
function compare(a: Arm, d: Arm): { diff: number; z: number } {
  if (!a.n || !d.n) return { diff: 0, z: 0 };
  const diff = a.excess / a.n - d.excess / d.n;
  const se = Math.sqrt(0.25 * (1 / a.times.size + 1 / d.times.size));
  return { diff, z: se > 0 ? diff / se : 0 };
}

const rate = (a: Arm) => (a.n ? a.hits / a.n : 0);

/** Agree/disagree arms of one tool; for regime: rescored signals against plain ones on the same points. */
function arms(xs: readonly Sample[], tool: ToolKey): { a: Arm; d: Arm } {
  const a = arm();
  const d = arm();
  const baseUp = xs.length ? xs.filter((x) => x.r > 0).length / xs.length : 0.5;
  for (const x of xs) {
    const s = dirSign(x.base.direction);
    if (tool === "regime") {
      if (s) push(d, x, s, baseUp);
      const rs = dirSign(scoreTf(x.a, null, { readings: x.readings, accepted: ["regime"] }).direction);
      if (rs) push(a, x, rs, baseUp);
      continue;
    }
    if (!s) continue;
    const v = Math.sign(x.readings.find((r) => r.key === tool)?.vote ?? 0);
    if (!v) continue;
    push(v === s ? a : d, x, s, baseUp);
  }
  return { a, d };
}

/** Each tool per tf, pooled over coins, on a 70/30 time split. */
export function evaluateTools(byCoin: ByCoin, nowMs = Date.now()): ToolReport {
  const results: ToolEval[] = [];
  for (const tf of TFS) {
    const pool = Object.values(byCoin).flatMap((m) => m[tf] ?? []);
    if (!pool.length) continue;
    const times = pool.map((x) => x.t).sort((a, b) => a - b);
    const splitAt = times[Math.floor(times.length * DEV_SHARE)] as number;
    const dev = pool.filter((x) => x.t < splitAt);
    const test = pool.filter((x) => x.t >= splitAt);
    for (const tool of TOOL_KEYS) {
      const dv = arms(dev, tool);
      const ts = arms(test, tool);
      const { diff, z } = compare(ts.a, ts.d);
      const devDiff = compare(dv.a, dv.d).diff;
      const devSameSign = Math.sign(devDiff) === Math.sign(diff) && diff !== 0;
      const accepted =
        tool === "regime"
          ? diff >= REGIME_MIN_DIFF && z >= Z_CRIT && devSameSign && ts.a.n >= TOOL_MIN_N
          : diff >= TOOL_MIN_DIFF && z >= Z_CRIT && ts.a.n >= TOOL_MIN_N && ts.d.n >= TOOL_MIN_N && devSameSign;
      results.push({ tool, tf, nAgree: ts.a.n, nDisagree: ts.d.n, hitAgree: rate(ts.a), hitDisagree: rate(ts.d), z, devDiff, devSameSign, accepted });
    }
  }
  return { generatedAt: new Date(nowMs).toISOString(), results };
}
