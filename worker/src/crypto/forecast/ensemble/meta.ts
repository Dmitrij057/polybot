import type { Sample } from "../dataset.js";
import { predict } from "../logistic.js";
import type { Probs } from "../metrics.js";
import { trainPredictor } from "../walkforward.js";
import { fitGbm, predictGbm } from "./gbm.js";

/**
 * Meta-models (level 2). They see only level-1 *out-of-sample* predictions
 * (each produced by a model trained before its block) plus the regime posterior,
 * and are fitted on earlier blocks only; nothing here ever looks at the block
 * being predicted.
 */

export const META_METHODS = ["avg", "wpool", "stack_lr", "stack_gbm", "regime_w", "hedge"] as const;
export type MetaMethod = (typeof META_METHODS)[number];

export const META_TITLES: Record<MetaMethod, string> = {
  avg: "Простое среднее вероятностей",
  wpool: "Взвешенное среднее (веса по Log Loss на прошлых блоках)",
  stack_lr: "Стекинг: логистическая регрессия",
  stack_gbm: "Стекинг: градиентный бустинг",
  regime_w: "Веса по рыночному режиму",
  hedge: "Динамические веса с забыванием (ухудшение качества снижает вес)",
};

/** One level-2 row: member probabilities and the regime posterior at the forecast origin. */
export interface MetaRow {
  t: number;
  y: number;
  /** members × [down, flat, up]. */
  p: Float64Array;
  /** Regime posterior (k values). */
  post: Float64Array;
}

const EPS = 1e-6;

export function mix(p: Float64Array, w: ArrayLike<number>, m: number): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  for (let j = 0; j < m; j++) for (let c = 0; c < 3; c++) out[c] = (out[c] as number) + (w[j] as number) * (p[j * 3 + c] as number);
  return out;
}

/** Linear-pool weights maximising the log-likelihood on the rows (EM for mixture weights; monotone, stays on the simplex). */
export function poolWeights(rows: readonly MetaRow[], m: number, iters = 200, rowWeight?: (r: MetaRow) => number): Float64Array {
  const w = new Float64Array(m).fill(1 / m);
  if (rows.length === 0) return w;
  for (let it = 0; it < iters; it++) {
    const acc = new Float64Array(m);
    let tot = 0;
    for (const r of rows) {
      const rw = rowWeight ? rowWeight(r) : 1;
      if (rw === 0) continue;
      let den = 0;
      for (let j = 0; j < m; j++) den += (w[j] as number) * Math.max(r.p[j * 3 + r.y] as number, EPS);
      for (let j = 0; j < m; j++) acc[j] = (acc[j] as number) + (rw * (w[j] as number) * Math.max(r.p[j * 3 + r.y] as number, EPS)) / den;
      tot += rw;
    }
    if (tot === 0) break;
    let delta = 0;
    for (let j = 0; j < m; j++) {
      const nw = (acc[j] as number) / tot;
      delta = Math.max(delta, Math.abs(nw - (w[j] as number)));
      w[j] = nw;
    }
    if (delta < 1e-7) break;
  }
  return w;
}

/** Stacking inputs: log(p_down / p_flat), log(p_up / p_flat) per member, regime posterior, mean edge and disagreement. */
export function stackFeatures(r: MetaRow, m: number): Float64Array {
  const k = r.post.length;
  const out = new Float64Array(2 * m + Math.max(0, k - 1) + 2);
  let mean = 0;
  const edges: number[] = [];
  for (let j = 0; j < m; j++) {
    const d = Math.max(r.p[j * 3] as number, EPS);
    const f = Math.max(r.p[j * 3 + 1] as number, EPS);
    const u = Math.max(r.p[j * 3 + 2] as number, EPS);
    out[2 * j] = Math.log(d / f);
    out[2 * j + 1] = Math.log(u / f);
    const e = u - d;
    edges.push(e);
    mean += e / m;
  }
  for (let c = 0; c < k - 1; c++) out[2 * m + c] = Number.isFinite(r.post[c] as number) ? (r.post[c] as number) : 1 / k;
  const sd = Math.sqrt(edges.reduce((s, e) => s + (e - mean) ** 2, 0) / m);
  out[out.length - 2] = mean;
  out[out.length - 1] = sd;
  return out;
}

export interface FittedMeta {
  method: MetaMethod;
  predict(r: MetaRow): [number, number, number];
  /** Member weights (pool methods; for regime_w the posterior-weighted weights are returned by `weightsFor`). */
  weights: Float64Array | null;
  weightsFor?: (r: MetaRow) => Float64Array;
}

export interface MetaFitOptions {
  members: number;
  horizonMs: number;
  /** Prior strength (in rows) that shrinks per-regime weights to the global ones. */
  regimeShrink?: number;
}

export function fitMeta(method: Exclude<MetaMethod, "hedge">, train: readonly MetaRow[], o: MetaFitOptions): FittedMeta | null {
  const m = o.members;
  if (train.length < 200) return null;
  switch (method) {
    case "avg": {
      const w = new Float64Array(m).fill(1 / m);
      return { method, weights: w, predict: (r) => mix(r.p, w, m) };
    }
    case "wpool": {
      const w = poolWeights(train, m);
      return { method, weights: w, predict: (r) => mix(r.p, w, m) };
    }
    case "regime_w": {
      const k = train[0]?.post.length ?? 0;
      const global = poolWeights(train, m);
      const n0 = o.regimeShrink ?? 500;
      const per: Float64Array[] = [];
      for (let c = 0; c < k; c++) {
        // Soft membership: each row counts with its posterior of state c.
        const nc = train.reduce((s, r) => s + (Number.isFinite(r.post[c] as number) ? (r.post[c] as number) : 0), 0);
        const wc = nc > 20 ? poolWeights(train, m, 200, (r) => (Number.isFinite(r.post[c] as number) ? (r.post[c] as number) : 0)) : global;
        per.push(Float64Array.from(global, (g, j) => (nc * (wc[j] as number) + n0 * g) / (nc + n0)));
      }
      const weightsFor = (r: MetaRow) => {
        const w = new Float64Array(m);
        let tot = 0;
        for (let c = 0; c < k; c++) {
          const pc = Number.isFinite(r.post[c] as number) ? (r.post[c] as number) : 0;
          tot += pc;
          for (let j = 0; j < m; j++) w[j] = (w[j] as number) + pc * ((per[c] as Float64Array)[j] as number);
        }
        return tot > 0 ? w.map((v) => v / tot) : global;
      };
      return { method, weights: global, weightsFor, predict: (r) => mix(r.p, weightsFor(r), m) };
    }
    case "stack_lr": {
      const rows = train.map((r) => ({ t: r.t, y: r.y as 0 | 1 | 2, x: stackFeatures(r, m), r: 0, sigmaH: 1, regime: "range" as const, price: 0 })) as Sample[];
      const pred = trainPredictor(rows, o.horizonMs, 200);
      if (!pred.model) return null;
      const model = pred.model;
      return { method, weights: null, predict: (r) => predict(model, stackFeatures(r, m)) };
    }
    case "stack_gbm": {
      const X = train.map((r) => stackFeatures(r, m));
      const model = fitGbm(
        X,
        train.map((r) => r.y),
      );
      return { method, weights: null, predict: (r) => predictGbm(model, stackFeatures(r, m)) };
    }
  }
}

/**
 * Online exponential weights with forgetting (Bayesian model averaging with a
 * discount): a member's weight falls when its recent log loss rises. Only
 * outcomes already *resolved* at the forecast time (t_j + horizon ≤ t) are used.
 * A fixed share keeps every member reachable after a regime change.
 */
export function hedgeWeights(rows: readonly MetaRow[], m: number, horizonMs: number, halfLifeMs: number, share = 0.05): Float64Array[] {
  const order = rows.map((_, i) => i).sort((a, b) => (rows[a] as MetaRow).t - (rows[b] as MetaRow).t);
  const resolve = [...order].sort((a, b) => (rows[a] as MetaRow).t - (rows[b] as MetaRow).t);
  const S = new Float64Array(m);
  let clock = Number.NEGATIVE_INFINITY;
  const decayTo = (t: number) => {
    if (clock === Number.NEGATIVE_INFINITY) {
      clock = t;
      return;
    }
    const f = Math.pow(0.5, (t - clock) / halfLifeMs);
    for (let j = 0; j < m; j++) S[j] = (S[j] as number) * f;
    clock = t;
  };
  const out: Float64Array[] = new Array(rows.length);
  let q = 0;
  for (const i of order) {
    const r = rows[i] as MetaRow;
    while (q < resolve.length && (rows[resolve[q] as number] as MetaRow).t + horizonMs <= r.t) {
      const z = rows[resolve[q] as number] as MetaRow;
      decayTo(z.t + horizonMs);
      for (let j = 0; j < m; j++) S[j] = (S[j] as number) - Math.log(Math.max(z.p[j * 3 + z.y] as number, EPS));
      q++;
    }
    decayTo(r.t);
    let mn = Infinity;
    for (let j = 0; j < m; j++) mn = Math.min(mn, S[j] as number);
    const w = new Float64Array(m);
    let tot = 0;
    for (let j = 0; j < m; j++) {
      w[j] = Math.exp(-((S[j] as number) - mn));
      tot += w[j] as number;
    }
    for (let j = 0; j < m; j++) w[j] = (1 - share) * ((w[j] as number) / tot) + share / m;
    out[i] = w;
  }
  return out;
}

/* ------------------------------------------------------------------ agreement and uncertainty */

export interface Agreement {
  /** Weighted share of members whose direction (P(up) vs P(down)) agrees with the ensemble; neutral members excluded. */
  agreement: number;
  /** Standard deviation of member edges P(up) − P(down). */
  dispersion: number;
}

export function agreementOf(p: Float64Array, w: ArrayLike<number>, m: number, ens: Probs): Agreement {
  const ensEdge = (ens[2] as number) - (ens[0] as number);
  let agree = 0;
  let tot = 0;
  let mean = 0;
  const edges: number[] = [];
  for (let j = 0; j < m; j++) {
    const e = (p[j * 3 + 2] as number) - (p[j * 3] as number);
    edges.push(e);
    mean += e / m;
    if (Math.abs(e) < 0.01) continue;
    tot += w[j] as number;
    if (Math.sign(e) === Math.sign(ensEdge)) agree += w[j] as number;
  }
  const dispersion = Math.sqrt(edges.reduce((s, e) => s + (e - mean) ** 2, 0) / m);
  return { agreement: tot > 0 ? agree / tot : 0, dispersion };
}

/** Thresholds of the "uncertain forecast" rule — fixed before any evaluation. */
export const UNCERTAIN = { minEdge: 0.05, minAgreement: 0.6, minRegimeConf: 0.5 };

export function uncertaintyReasons(ens: Probs, ag: Agreement, regimeConf: number): string[] {
  const out: string[] = [];
  if (Math.abs((ens[2] as number) - (ens[0] as number)) < UNCERTAIN.minEdge) out.push("вероятности роста и падения почти равны");
  if (ag.agreement < UNCERTAIN.minAgreement) out.push("модели противоречат друг другу");
  if (!(regimeConf >= UNCERTAIN.minRegimeConf)) out.push("режим рынка определён неуверенно (переходное состояние)");
  return out;
}
