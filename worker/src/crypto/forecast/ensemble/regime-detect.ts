import { rng } from "../metrics.js";
import { REGIME_DIM, regimeRow, type RegimeSeries } from "./regime-features.js";

/**
 * Market-regime detectors compared in the experiment. Every detector is fitted on
 * rows before a cut-off only and then labels later rows causally:
 *  - rules  — fixed thresholds on trend / volatility / drawdown (no fitting);
 *  - kmeans — k-means++ on standardised inputs (hard clusters, soft confidence from distances);
 *  - gmm    — diagonal Gaussian mixture, posterior per bar (no memory);
 *  - hmm    — Gaussian HMM; the posterior is the *filtered* probability P(state_t | x_1..x_t)
 *             (forward pass only — never the smoothed or Viterbi path, which use future bars).
 */

export const DETECTORS = ["rules", "kmeans", "gmm", "hmm"] as const;
export type DetectorId = (typeof DETECTORS)[number];

/** Named regimes (product vocabulary); a fitted state maps to one trend name and optional volatility tags. */
export type TrendName = "strong_up" | "weak_up" | "sideways" | "weak_down" | "strong_down";
export type VolTag = "high_vol" | "low_vol" | "vol_expansion" | "vol_contraction" | "stress";

export const REGIME_TITLES: Record<TrendName | VolTag, string> = {
  strong_up: "Сильный восходящий тренд",
  weak_up: "Слабый восходящий тренд",
  sideways: "Боковик",
  weak_down: "Слабый нисходящий тренд",
  strong_down: "Сильный нисходящий тренд",
  high_vol: "Высокая волатильность",
  low_vol: "Низкая волатильность",
  vol_expansion: "Расширение волатильности",
  vol_contraction: "Сжатие волатильности",
  stress: "Стресс / паника",
};

export interface StateInfo {
  /** Mean raw inputs of the state on the training rows (trend, trendS, eff, volLvl, volChg, drawdown). */
  centroid: number[];
  /** Share of training rows (soft). */
  weight: number;
  trend: TrendName;
  tags: VolTag[];
}

export interface Labelling {
  /** Row-major [n × k] posterior (NaN rows where the regime inputs are unavailable). */
  post: Float64Array;
  /** Most probable state, −1 if unavailable. */
  state: Int16Array;
  /** Max posterior (rules: 1 − closeness to a threshold). */
  conf: Float64Array;
}

export interface Detector {
  method: DetectorId;
  k: number;
  states: StateInfo[];
  /** Labels every row of the series causally (row i uses rows ≤ i only). */
  label(s: RegimeSeries): Labelling;
  /** Log-likelihood / BIC of the training fit (null for rules). */
  bic: number | null;
}

/* ------------------------------------------------------------------ naming */

export const TREND_T = { strong: 1.5, weak: 0.5 };
export const VOL_T = { level: 0.3, change: 0.25 };
export const STRESS_T = { drawdown: -2.5, volChg: 0.25 };

export function trendName(trend: number, eff: number): TrendName {
  if (trend > TREND_T.strong && eff >= 0.25) return "strong_up";
  if (trend > TREND_T.weak) return "weak_up";
  if (trend < -TREND_T.strong && eff <= -0.25) return "strong_down";
  if (trend < -TREND_T.weak) return "weak_down";
  return "sideways";
}

export function volTags(volLvl: number, volChg: number, drawdown: number): VolTag[] {
  const out: VolTag[] = [];
  if (drawdown < STRESS_T.drawdown && volChg > STRESS_T.volChg) out.push("stress");
  if (volLvl > VOL_T.level) out.push("high_vol");
  else if (volLvl < -VOL_T.level) out.push("low_vol");
  if (volChg > VOL_T.change) out.push("vol_expansion");
  else if (volChg < -VOL_T.change) out.push("vol_contraction");
  return out;
}

const describe = (c: number[], weight: number): StateInfo => ({
  centroid: c,
  weight,
  trend: trendName(c[0] as number, c[2] as number),
  tags: volTags(c[3] as number, c[4] as number, c[5] as number),
});

/* ------------------------------------------------------------------ rules */

const TRENDS: TrendName[] = ["strong_down", "weak_down", "sideways", "weak_up", "strong_up"];
/** rules states: 5 trend classes × 3 volatility levels + stress = 16. */
const RULE_K = 16;

function ruleState(r: ArrayLike<number>): { s: number; conf: number } {
  const [trend, , eff, volLvl, volChg, dd] = Array.from(r) as [number, number, number, number, number, number];
  // Distance to the nearest threshold that decides the label, in "margin" units: < 1 = transitional.
  const near = (x: number, thr: number, m: number) => Math.min(1, Math.abs(x - thr) / m);
  if (dd < STRESS_T.drawdown && volChg > STRESS_T.volChg) return { s: 15, conf: Math.min(near(dd, STRESS_T.drawdown, 0.3), near(volChg, STRESS_T.volChg, 0.05)) };
  const t = TRENDS.indexOf(trendName(trend, eff));
  const v = volLvl > VOL_T.level ? 2 : volLvl < -VOL_T.level ? 0 : 1;
  const conf = Math.min(
    ...[TREND_T.strong, TREND_T.weak, -TREND_T.weak, -TREND_T.strong].map((thr) => near(trend, thr, 0.15)),
    near(volLvl, VOL_T.level, 0.05),
    near(volLvl, -VOL_T.level, 0.05),
  );
  return { s: t * 3 + v, conf };
}

function rulesDetector(): Detector {
  const states: StateInfo[] = Array.from({ length: RULE_K }, (_, s) => {
    if (s === 15) return { centroid: [], weight: 0, trend: "sideways", tags: ["stress"] };
    const v = s % 3;
    return { centroid: [], weight: 0, trend: TRENDS[Math.floor(s / 3)] as TrendName, tags: v === 2 ? ["high_vol"] : v === 0 ? ["low_vol"] : [] };
  });
  return {
    method: "rules",
    k: RULE_K,
    states,
    bic: null,
    label(s) {
      const post = new Float64Array(s.n * RULE_K).fill(Number.NaN);
      const state = new Int16Array(s.n).fill(-1);
      const conf = new Float64Array(s.n).fill(Number.NaN);
      for (let i = 0; i < s.n; i++) {
        const r = regimeRow(s, i);
        if (!r) continue;
        const { s: st, conf: c } = ruleState(r);
        post.fill(0, i * RULE_K, (i + 1) * RULE_K);
        post[i * RULE_K + st] = 1;
        state[i] = st;
        conf[i] = c;
      }
      return { post, state, conf };
    },
  };
}

/* ------------------------------------------------------------------ shared helpers */

interface Scale {
  mean: Float64Array;
  std: Float64Array;
}

function trainRows(s: RegimeSeries, endExclusive: number, maxRows: number): number[] {
  const idx: number[] = [];
  for (let i = 0; i < Math.min(endExclusive, s.n); i++) if (s.ok[i]) idx.push(i);
  if (idx.length <= maxRows) return idx;
  // Keep the most recent rows (contiguous, for the HMM) when the history is very long.
  return idx.slice(idx.length - maxRows);
}

function scaleOf(s: RegimeSeries, idx: readonly number[]): Scale {
  const mean = new Float64Array(REGIME_DIM);
  const std = new Float64Array(REGIME_DIM);
  for (const i of idx) for (let j = 0; j < REGIME_DIM; j++) mean[j] = (mean[j] as number) + (s.x[i * REGIME_DIM + j] as number);
  for (let j = 0; j < REGIME_DIM; j++) mean[j] = (mean[j] as number) / idx.length;
  for (const i of idx) for (let j = 0; j < REGIME_DIM; j++) std[j] = (std[j] as number) + ((s.x[i * REGIME_DIM + j] as number) - (mean[j] as number)) ** 2;
  for (let j = 0; j < REGIME_DIM; j++) std[j] = Math.sqrt((std[j] as number) / Math.max(1, idx.length - 1)) || 1;
  return { mean, std };
}

function zRow(s: RegimeSeries, i: number, sc: Scale, out: Float64Array): Float64Array {
  for (let j = 0; j < REGIME_DIM; j++) out[j] = Math.max(-6, Math.min(6, ((s.x[i * REGIME_DIM + j] as number) - (sc.mean[j] as number)) / (sc.std[j] as number)));
  return out;
}

function rawCentroids(s: RegimeSeries, idx: readonly number[], resp: (row: number) => ArrayLike<number>, k: number): StateInfo[] {
  const sums = Array.from({ length: k }, () => new Float64Array(REGIME_DIM));
  const w = new Float64Array(k);
  idx.forEach((i, row) => {
    const r = resp(row);
    for (let c = 0; c < k; c++) {
      const g = r[c] as number;
      if (g === 0) continue;
      w[c] = (w[c] as number) + g;
      for (let j = 0; j < REGIME_DIM; j++) (sums[c] as Float64Array)[j] = ((sums[c] as Float64Array)[j] as number) + g * (s.x[i * REGIME_DIM + j] as number);
    }
  });
  const total = w.reduce((a, b) => a + b, 0) || 1;
  return sums.map((sm, c) => describe(Array.from(sm, (v) => v / Math.max(w[c] as number, 1e-9)), (w[c] as number) / total));
}

/* ------------------------------------------------------------------ k-means */

interface KMeansFit {
  centers: Float64Array[];
}

function kmeansFit(Z: Float64Array[], k: number, seed: number, iters = 50): KMeansFit {
  const rand = rng(seed);
  const n = Z.length;
  const centers: Float64Array[] = [Float64Array.from(Z[Math.floor(rand() * n)] as Float64Array)];
  const d2 = new Float64Array(n).fill(Infinity);
  const dist = (a: Float64Array, b: Float64Array) => {
    let s = 0;
    for (let j = 0; j < a.length; j++) s += ((a[j] as number) - (b[j] as number)) ** 2;
    return s;
  };
  while (centers.length < k) {
    let tot = 0;
    for (let i = 0; i < n; i++) {
      d2[i] = Math.min(d2[i] as number, dist(Z[i] as Float64Array, centers[centers.length - 1] as Float64Array));
      tot += d2[i] as number;
    }
    let u = rand() * tot;
    let pick = n - 1;
    for (let i = 0; i < n; i++) {
      u -= d2[i] as number;
      if (u <= 0) {
        pick = i;
        break;
      }
    }
    centers.push(Float64Array.from(Z[pick] as Float64Array));
  }
  const assign = new Int32Array(n);
  for (let it = 0; it < iters; it++) {
    let moved = 0;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bd = Infinity;
      for (let c = 0; c < k; c++) {
        const d = dist(Z[i] as Float64Array, centers[c] as Float64Array);
        if (d < bd) {
          bd = d;
          best = c;
        }
      }
      if (assign[i] !== best) moved++;
      assign[i] = best;
    }
    const sums = Array.from({ length: k }, () => new Float64Array(REGIME_DIM));
    const cnt = new Float64Array(k);
    for (let i = 0; i < n; i++) {
      const c = assign[i] as number;
      cnt[c] = (cnt[c] as number) + 1;
      for (let j = 0; j < REGIME_DIM; j++) (sums[c] as Float64Array)[j] = ((sums[c] as Float64Array)[j] as number) + ((Z[i] as Float64Array)[j] as number);
    }
    for (let c = 0; c < k; c++) if ((cnt[c] as number) > 0) centers[c] = (sums[c] as Float64Array).map((v) => v / (cnt[c] as number));
    if (it > 0 && moved === 0) break;
  }
  return { centers };
}

function kmeansDetector(s: RegimeSeries, idx: number[], k: number, seed: number): Detector {
  const sc = scaleOf(s, idx);
  const sub = idx.filter((_, r) => r % Math.max(1, Math.floor(idx.length / 20000)) === 0);
  const Z = sub.map((i) => Float64Array.from(zRow(s, i, sc, new Float64Array(REGIME_DIM))));
  const { centers } = kmeansFit(Z, k, seed);
  // Soft confidence: softmax of −d²/2 (unit-variance clusters in standardised space).
  const soft = (z: Float64Array, out: Float64Array) => {
    let m = -Infinity;
    for (let c = 0; c < k; c++) {
      let d = 0;
      for (let j = 0; j < REGIME_DIM; j++) d += ((z[j] as number) - ((centers[c] as Float64Array)[j] as number)) ** 2;
      out[c] = -d / 2;
      m = Math.max(m, out[c] as number);
    }
    let tot = 0;
    for (let c = 0; c < k; c++) {
      out[c] = Math.exp((out[c] as number) - m);
      tot += out[c] as number;
    }
    for (let c = 0; c < k; c++) out[c] = (out[c] as number) / tot;
    return out;
  };
  const z = new Float64Array(REGIME_DIM);
  const tmp = new Float64Array(k);
  const hard = (row: number) => {
    soft(zRow(s, sub[row] as number, sc, z), tmp);
    const best = tmp.indexOf(Math.max(...tmp));
    return Array.from({ length: k }, (_, c) => (c === best ? 1 : 0));
  };
  return {
    method: "kmeans",
    k,
    states: rawCentroids(s, sub, hard, k),
    bic: null,
    label(ss) {
      const post = new Float64Array(ss.n * k).fill(Number.NaN);
      const state = new Int16Array(ss.n).fill(-1);
      const conf = new Float64Array(ss.n).fill(Number.NaN);
      for (let i = 0; i < ss.n; i++) {
        if (!ss.ok[i]) continue;
        soft(zRow(ss, i, sc, z), tmp);
        let best = 0;
        for (let c = 1; c < k; c++) if ((tmp[c] as number) > (tmp[best] as number)) best = c;
        // k-means is a hard clustering: the label is one-hot, the soft weights only give its confidence.
        for (let c = 0; c < k; c++) post[i * k + c] = c === best ? 1 : 0;
        state[i] = best;
        conf[i] = tmp[best] as number;
      }
      return { post, state, conf };
    },
  };
}

/* ------------------------------------------------------------------ Gaussian mixture / HMM emissions */

interface Gauss {
  w: Float64Array;
  mu: Float64Array[];
  v: Float64Array[];
}

const VAR_FLOOR = 1e-3;

function logEmit(g: Gauss, z: Float64Array, out: Float64Array): void {
  for (let c = 0; c < g.w.length; c++) {
    let s = 0;
    const mu = g.mu[c] as Float64Array;
    const v = g.v[c] as Float64Array;
    for (let j = 0; j < REGIME_DIM; j++) s += ((z[j] as number) - (mu[j] as number)) ** 2 / (v[j] as number) + Math.log(2 * Math.PI * (v[j] as number));
    out[c] = -0.5 * s;
  }
}

function gmmFit(Z: Float64Array[], k: number, seed: number, iters = 100): { g: Gauss; ll: number; resp: Float64Array[] } {
  const { centers } = kmeansFit(Z, k, seed, 20);
  const n = Z.length;
  const g: Gauss = { w: new Float64Array(k).fill(1 / k), mu: centers.map((c) => Float64Array.from(c)), v: Array.from({ length: k }, () => new Float64Array(REGIME_DIM).fill(1)) };
  const resp = Array.from({ length: n }, () => new Float64Array(k));
  const le = new Float64Array(k);
  let ll = -Infinity;
  for (let it = 0; it < iters; it++) {
    let tot = 0;
    for (let i = 0; i < n; i++) {
      logEmit(g, Z[i] as Float64Array, le);
      let m = -Infinity;
      for (let c = 0; c < k; c++) {
        le[c] = (le[c] as number) + Math.log(Math.max(g.w[c] as number, 1e-12));
        m = Math.max(m, le[c] as number);
      }
      let s = 0;
      for (let c = 0; c < k; c++) s += Math.exp((le[c] as number) - m);
      tot += m + Math.log(s);
      const r = resp[i] as Float64Array;
      for (let c = 0; c < k; c++) r[c] = Math.exp((le[c] as number) - m) / s;
    }
    mStep(g, Z, resp);
    if (tot - ll < 1e-6 * n) {
      ll = tot;
      break;
    }
    ll = tot;
  }
  return { g, ll, resp };
}

function mStep(g: Gauss, Z: readonly Float64Array[], resp: readonly Float64Array[]): void {
  const k = g.w.length;
  const n = Z.length;
  for (let c = 0; c < k; c++) {
    let nk = 0;
    const mu = new Float64Array(REGIME_DIM);
    for (let i = 0; i < n; i++) {
      const r = (resp[i] as Float64Array)[c] as number;
      nk += r;
      for (let j = 0; j < REGIME_DIM; j++) mu[j] = (mu[j] as number) + r * ((Z[i] as Float64Array)[j] as number);
    }
    nk = Math.max(nk, 1e-6);
    for (let j = 0; j < REGIME_DIM; j++) mu[j] = (mu[j] as number) / nk;
    const v = new Float64Array(REGIME_DIM);
    for (let i = 0; i < n; i++) {
      const r = (resp[i] as Float64Array)[c] as number;
      for (let j = 0; j < REGIME_DIM; j++) v[j] = (v[j] as number) + r * (((Z[i] as Float64Array)[j] as number) - (mu[j] as number)) ** 2;
    }
    for (let j = 0; j < REGIME_DIM; j++) v[j] = Math.max((v[j] as number) / nk, VAR_FLOOR);
    g.w[c] = nk / n;
    g.mu[c] = mu;
    g.v[c] = v;
  }
}

const gaussParams = (k: number) => k - 1 + 2 * k * REGIME_DIM;

function gmmDetector(s: RegimeSeries, idx: number[], k: number, seed: number): Detector {
  const sc = scaleOf(s, idx);
  const stride = Math.max(1, Math.floor(idx.length / 20000));
  const sub = idx.filter((_, r) => r % stride === 0);
  const Z = sub.map((i) => Float64Array.from(zRow(s, i, sc, new Float64Array(REGIME_DIM))));
  const { g, ll, resp } = gmmFit(Z, k, seed);
  const z = new Float64Array(REGIME_DIM);
  const le = new Float64Array(k);
  return {
    method: "gmm",
    k,
    states: rawCentroids(s, sub, (row) => resp[row] as Float64Array, k),
    bic: -2 * ll + gaussParams(k) * Math.log(Z.length),
    label(ss) {
      const post = new Float64Array(ss.n * k).fill(Number.NaN);
      const state = new Int16Array(ss.n).fill(-1);
      const conf = new Float64Array(ss.n).fill(Number.NaN);
      for (let i = 0; i < ss.n; i++) {
        if (!ss.ok[i]) continue;
        logEmit(g, zRow(ss, i, sc, z), le);
        let m = -Infinity;
        for (let c = 0; c < k; c++) {
          le[c] = (le[c] as number) + Math.log(Math.max(g.w[c] as number, 1e-12));
          m = Math.max(m, le[c] as number);
        }
        let tot = 0;
        for (let c = 0; c < k; c++) tot += Math.exp((le[c] as number) - m);
        let best = 0;
        for (let c = 0; c < k; c++) {
          const p = Math.exp((le[c] as number) - m) / tot;
          post[i * k + c] = p;
          if (p > (post[i * k + best] as number)) best = c;
        }
        state[i] = best;
        conf[i] = post[i * k + best] as number;
      }
      return { post, state, conf };
    },
  };
}

/* ------------------------------------------------------------------ hidden Markov model */

interface Hmm {
  g: Gauss;
  A: Float64Array[];
  pi: Float64Array;
}

/** Scaled forward pass; returns filtered posteriors and the log-likelihood. Gaps (`reset`) restart from pi. */
function forward(h: Hmm, Z: readonly Float64Array[], reset: Uint8Array, alpha: Float64Array[]): number {
  const k = h.pi.length;
  const le = new Float64Array(k);
  let ll = 0;
  for (let t = 0; t < Z.length; t++) {
    logEmit(h.g, Z[t] as Float64Array, le);
    let m = -Infinity;
    for (let c = 0; c < k; c++) m = Math.max(m, le[c] as number);
    const a = alpha[t] as Float64Array;
    let s = 0;
    for (let c = 0; c < k; c++) {
      let prior: number;
      if (t === 0 || reset[t]) prior = h.pi[c] as number;
      else {
        prior = 0;
        const prev = alpha[t - 1] as Float64Array;
        for (let d = 0; d < k; d++) prior += (prev[d] as number) * ((h.A[d] as Float64Array)[c] as number);
      }
      a[c] = prior * Math.exp((le[c] as number) - m);
      s += a[c] as number;
    }
    s = Math.max(s, 1e-300);
    for (let c = 0; c < k; c++) a[c] = (a[c] as number) / s;
    ll += Math.log(s) + m;
  }
  return ll;
}

function hmmFit(Z: Float64Array[], reset: Uint8Array, k: number, seed: number, iters = 15): { h: Hmm; ll: number; gamma: Float64Array[] } {
  const init = gmmFit(Z.filter((_, i) => i % Math.max(1, Math.floor(Z.length / 20000)) === 0), k, seed, 50);
  const h: Hmm = {
    g: init.g,
    A: Array.from({ length: k }, (_, d) => Float64Array.from({ length: k }, (_, c) => (c === d ? 0.95 : 0.05 / (k - 1)))),
    pi: Float64Array.from(init.g.w),
  };
  const n = Z.length;
  const alpha = Array.from({ length: n }, () => new Float64Array(k));
  const beta = Array.from({ length: n }, () => new Float64Array(k));
  const gamma = Array.from({ length: n }, () => new Float64Array(k));
  const em = Array.from({ length: n }, () => new Float64Array(k));
  let ll = -Infinity;
  const le = new Float64Array(k);
  for (let it = 0; it < iters; it++) {
    // Emissions (scaled per row).
    for (let t = 0; t < n; t++) {
      logEmit(h.g, Z[t] as Float64Array, le);
      let m = -Infinity;
      for (let c = 0; c < k; c++) m = Math.max(m, le[c] as number);
      for (let c = 0; c < k; c++) (em[t] as Float64Array)[c] = Math.exp((le[c] as number) - m);
    }
    const cur = forward(h, Z, reset, alpha);
    // Backward pass (scaled) — used for *training* only, never for labelling.
    (beta[n - 1] as Float64Array).fill(1);
    for (let t = n - 2; t >= 0; t--) {
      const b = beta[t] as Float64Array;
      if (reset[t + 1]) {
        b.fill(1);
        continue;
      }
      let s = 0;
      for (let d = 0; d < k; d++) {
        let v = 0;
        for (let c = 0; c < k; c++) v += ((h.A[d] as Float64Array)[c] as number) * ((em[t + 1] as Float64Array)[c] as number) * ((beta[t + 1] as Float64Array)[c] as number);
        b[d] = v;
        s += v;
      }
      for (let d = 0; d < k; d++) b[d] = (b[d] as number) / Math.max(s, 1e-300);
    }
    const xi = Array.from({ length: k }, () => new Float64Array(k));
    for (let t = 0; t < n; t++) {
      const gm = gamma[t] as Float64Array;
      let s = 0;
      for (let c = 0; c < k; c++) {
        gm[c] = ((alpha[t] as Float64Array)[c] as number) * ((beta[t] as Float64Array)[c] as number);
        s += gm[c] as number;
      }
      for (let c = 0; c < k; c++) gm[c] = (gm[c] as number) / Math.max(s, 1e-300);
      if (t + 1 < n && !reset[t + 1]) {
        let tot = 0;
        const tmp = new Float64Array(k * k);
        for (let d = 0; d < k; d++)
          for (let c = 0; c < k; c++) {
            const v = ((alpha[t] as Float64Array)[d] as number) * ((h.A[d] as Float64Array)[c] as number) * ((em[t + 1] as Float64Array)[c] as number) * ((beta[t + 1] as Float64Array)[c] as number);
            tmp[d * k + c] = v;
            tot += v;
          }
        for (let d = 0; d < k; d++) for (let c = 0; c < k; c++) (xi[d] as Float64Array)[c] = ((xi[d] as Float64Array)[c] as number) + (tmp[d * k + c] as number) / Math.max(tot, 1e-300);
      }
    }
    for (let d = 0; d < k; d++) {
      const row = xi[d] as Float64Array;
      const s = row.reduce((a, b) => a + b, 0);
      for (let c = 0; c < k; c++) (h.A[d] as Float64Array)[c] = s > 0 ? ((row[c] as number) + 1e-3) / (s + k * 1e-3) : 1 / k;
    }
    mStep(h.g, Z, gamma);
    h.pi = Float64Array.from(h.g.w);
    if (cur - ll < 1e-6 * n) {
      ll = cur;
      break;
    }
    ll = cur;
  }
  return { h, ll, gamma };
}

function hmmDetector(s: RegimeSeries, idx: number[], k: number, seed: number): Detector {
  const sc = scaleOf(s, idx);
  const Z = idx.map((i) => Float64Array.from(zRow(s, i, sc, new Float64Array(REGIME_DIM))));
  const reset = Uint8Array.from(idx, (i, r) => (r > 0 && i !== (idx[r - 1] as number) + 1 ? 1 : 0));
  const { h, ll, gamma } = hmmFit(Z, reset, k, seed);
  const params = gaussParams(k) + k * (k - 1);
  return {
    method: "hmm",
    k,
    states: rawCentroids(s, idx, (row) => gamma[row] as Float64Array, k),
    bic: -2 * ll + params * Math.log(Z.length),
    label(ss) {
      const post = new Float64Array(ss.n * k).fill(Number.NaN);
      const state = new Int16Array(ss.n).fill(-1);
      const conf = new Float64Array(ss.n).fill(Number.NaN);
      const z = new Float64Array(REGIME_DIM);
      const le = new Float64Array(k);
      let prev: Float64Array | null = null;
      const a = new Float64Array(k);
      for (let i = 0; i < ss.n; i++) {
        if (!ss.ok[i]) {
          prev = null;
          continue;
        }
        logEmit(h.g, zRow(ss, i, sc, z), le);
        let m = -Infinity;
        for (let c = 0; c < k; c++) m = Math.max(m, le[c] as number);
        let tot = 0;
        for (let c = 0; c < k; c++) {
          let prior = 0;
          if (!prev) prior = h.pi[c] as number;
          else for (let d = 0; d < k; d++) prior += (prev[d] as number) * ((h.A[d] as Float64Array)[c] as number);
          a[c] = prior * Math.exp((le[c] as number) - m);
          tot += a[c] as number;
        }
        let best = 0;
        for (let c = 0; c < k; c++) {
          a[c] = (a[c] as number) / Math.max(tot, 1e-300);
          post[i * k + c] = a[c] as number;
          if ((a[c] as number) > (a[best] as number)) best = c;
        }
        prev = Float64Array.from(a);
        state[i] = best;
        conf[i] = a[best] as number;
      }
      return { post, state, conf };
    },
  };
}

/* ------------------------------------------------------------------ factory */

export const K_GRID = [3, 4, 5, 6];
/** Row cap for fitting (the most recent rows are kept). */
const MAX_FIT_ROWS = 60_000;

export interface FitOptions {
  /** Fit on rows with index < endExclusive only. */
  endExclusive: number;
  seed?: number;
  /** Fixed number of states (otherwise chosen by BIC of the Gaussian mixture on the training rows). */
  k?: number;
}

/** Number of states chosen by BIC of the diagonal Gaussian mixture on the training rows. */
export function chooseK(s: RegimeSeries, endExclusive: number, seed = 11): { k: number; bic: Record<number, number> } {
  const idx = trainRows(s, endExclusive, MAX_FIT_ROWS);
  const bic: Record<number, number> = {};
  let best = K_GRID[0] as number;
  for (const k of K_GRID) {
    const d = gmmDetector(s, idx, k, seed);
    bic[k] = d.bic as number;
    if ((d.bic as number) < (bic[best] as number)) best = k;
  }
  return { k: best, bic };
}

export function fitDetector(method: DetectorId, s: RegimeSeries, opts: FitOptions): Detector | null {
  if (method === "rules") return rulesDetector();
  const idx = trainRows(s, opts.endExclusive, MAX_FIT_ROWS);
  if (idx.length < 500) return null;
  const seed = opts.seed ?? 11;
  const k = opts.k ?? chooseK(s, opts.endExclusive, seed).k;
  if (method === "kmeans") return kmeansDetector(s, idx, k, seed);
  if (method === "gmm") return gmmDetector(s, idx, k, seed);
  return hmmDetector(s, idx, k, seed);
}
