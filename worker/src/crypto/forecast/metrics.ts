/** Probabilistic forecast metrics. `p` = [P(down), P(flat), P(up)], `y` = 0 | 1 | 2. */

export type Probs = readonly [number, number, number];

const EPS = 1e-12;
export const logLoss = (p: Probs, y: number): number => -Math.log(Math.max(p[y] as number, EPS));
export const brier = (p: Probs, y: number): number => p.reduce((s, pk, k) => s + (pk - (k === y ? 1 : 0)) ** 2, 0);
export const argmax = (p: Probs): number => (p[0] >= p[1] && p[0] >= p[2] ? 0 : p[2] >= p[1] ? 2 : 1);

export interface ScoredForecast {
  p: Probs;
  y: number;
  /** Realised log return and the forecast range (log-return units). */
  r: number;
  lo: number;
  mid: number;
  hi: number;
}

export interface CalibrationBin {
  /** Bin lower edge (0, 0.1, … 0.9). */
  from: number;
  n: number;
  predicted: number;
  observed: number;
}

export interface MetricSummary {
  n: number;
  logLoss: number;
  brier: number;
  /** Arg-max class hit rate (3 classes). */
  accuracy: number;
  /** Among outcomes that moved (not flat): share where P(up) vs P(down) picked the right side. */
  directionalAccuracy: number | null;
  directionalN: number;
  /** Share of outcomes inside the [lo, hi] range. */
  rangeCoverage: number;
  /** Mean absolute error of the range midpoint, in % of price. */
  maePct: number;
  /** Mean width of the range, in % of price. */
  rangeWidthPct: number;
  /** Expected calibration error over the three classes (10 bins). */
  ece: number;
  calibration: CalibrationBin[];
  classShare: [number, number, number];
}

export function summarize(items: readonly ScoredForecast[]): MetricSummary {
  const n = items.length;
  let ll = 0;
  let br = 0;
  let acc = 0;
  let dirHit = 0;
  let dirN = 0;
  let cover = 0;
  let mae = 0;
  let width = 0;
  const share: [number, number, number] = [0, 0, 0];
  const bins = Array.from({ length: 10 }, (_, k) => ({ from: k / 10, n: 0, ps: 0, os: 0 }));
  for (const it of items) {
    ll += logLoss(it.p, it.y);
    br += brier(it.p, it.y);
    if (argmax(it.p) === it.y) acc++;
    if (it.y !== 1 && it.p[0] !== it.p[2]) {
      dirN++;
      if ((it.p[2] > it.p[0]) === (it.y === 2)) dirHit++;
    }
    if (it.r >= it.lo && it.r <= it.hi) cover++;
    mae += Math.abs(Math.exp(it.r) - Math.exp(it.mid)) * 100;
    width += (Math.exp(it.hi) - Math.exp(it.lo)) * 100;
    share[it.y as 0 | 1 | 2]++;
    for (let k = 0; k < 3; k++) {
      const pk = it.p[k] as number;
      const bin = bins[Math.min(9, Math.floor(pk * 10))] as (typeof bins)[number];
      bin.n++;
      bin.ps += pk;
      bin.os += it.y === k ? 1 : 0;
    }
  }
  const total = bins.reduce((s, b) => s + b.n, 0);
  const ece = total ? bins.reduce((s, b) => s + (b.n ? Math.abs(b.ps / b.n - b.os / b.n) * b.n : 0), 0) / total : 0;
  const d = Math.max(n, 1);
  return {
    n,
    logLoss: ll / d,
    brier: br / d,
    accuracy: acc / d,
    directionalAccuracy: dirN ? dirHit / dirN : null,
    directionalN: dirN,
    rangeCoverage: cover / d,
    maePct: mae / d,
    rangeWidthPct: width / d,
    ece,
    calibration: bins.filter((b) => b.n > 0).map((b) => ({ from: b.from, n: b.n, predicted: b.ps / b.n, observed: b.os / b.n })),
    classShare: [share[0] / d, share[1] / d, share[2] / d],
  };
}

/** Deterministic PRNG (mulberry32) so reports are reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ImprovementTest {
  /** Mean of (baseline loss − model loss); > 0 means the model is better. */
  meanDiff: number;
  /** 90% bootstrap interval of the mean difference. */
  ci90: [number, number];
  /** One-sided p-value for H0: mean difference ≤ 0 (moving-block bootstrap). */
  pValue: number;
  blockLength: number;
  n: number;
}

/**
 * Moving-block bootstrap of the mean loss difference. Blocks preserve the serial
 * correlation of overlapping horizons; `minBlock` should be at least the number of
 * samples one outcome window overlaps.
 */
export function blockBootstrapTest(diffs: readonly number[], minBlock: number, resamples = 2000, seed = 7): ImprovementTest {
  const n = diffs.length;
  const mean = n ? diffs.reduce((s, x) => s + x, 0) / n : 0;
  const L = Math.max(1, Math.min(n, Math.max(minBlock, Math.ceil(Math.cbrt(n)))));
  if (n < 2) return { meanDiff: mean, ci90: [mean, mean], pValue: 1, blockLength: L, n };
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = (prefix[i] as number) + (diffs[i] as number);
  const rand = rng(seed);
  const blocks = Math.ceil(n / L);
  const means: number[] = [];
  let atOrBelowZero = 0;
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    let cnt = 0;
    for (let k = 0; k < blocks; k++) {
      const start = Math.floor(rand() * (n - L + 1));
      const len = Math.min(L, n - cnt);
      s += (prefix[start + len] as number) - (prefix[start] as number);
      cnt += len;
    }
    const m = s / cnt;
    means.push(m);
    // Centred bootstrap: distribution of (m* − mean) approximates that of (mean − μ) under H0 (μ = 0).
    if (m - mean >= mean) atOrBelowZero++;
  }
  means.sort((a, b) => a - b);
  const q = (f: number) => means[Math.min(means.length - 1, Math.max(0, Math.floor(f * means.length)))] as number;
  return { meanDiff: mean, ci90: [q(0.05), q(0.95)], pValue: (atOrBelowZero + 1) / (resamples + 1), blockLength: L, n };
}

/** Holm–Bonferroni: which of the p-values are rejected at family-wise level alpha. */
export function holm(pValues: readonly number[], alpha = 0.05): boolean[] {
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Array<boolean>(pValues.length).fill(false);
  for (let k = 0; k < order.length; k++) {
    const o = order[k] as { p: number; i: number };
    if (o.p > alpha / (order.length - k)) break;
    out[o.i] = true;
  }
  return out;
}

/** Empirical quantile (linear interpolation) of a sorted array. */
export function quantileSorted(sorted: ArrayLike<number>, q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  return a + ((sorted[hi] as number) - a) * (pos - lo);
}
