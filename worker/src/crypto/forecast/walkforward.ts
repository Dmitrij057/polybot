import type { Sample } from "./dataset.js";
import { fitLogistic, predict, type LogisticModel } from "./logistic.js";
import { blockBootstrapTest, logLoss, quantileSorted, summarize, type ImprovementTest, type MetricSummary, type Probs, type ScoredForecast } from "./metrics.js";
import { REGIMES, type Regime } from "./regime.js";

export const LAMBDA_GRID = [1e-4, 1e-3, 1e-2, 1e-1, 1];
/** Range quantiles of the vol-standardised return (an 80% interval plus the median). */
export const RANGE_Q = [0.1, 0.5, 0.9] as const;

export interface Predictor {
  model: LogisticModel | null;
  /** Class frequencies of the training window (the climatology baseline). */
  climatology: [number, number, number];
  /** Quantiles of r / sigmaH in the training window, see RANGE_Q. */
  zq: [number, number, number];
  trainN: number;
}

/** Training rows whose outcome window ends before `cutoff` (purging overlap with what follows). */
export const purged = (samples: readonly Sample[], cutoff: number, horizonMs: number) => samples.filter((s) => s.t + horizonMs <= cutoff);

export function climatologyOf(samples: readonly Sample[]): [number, number, number] {
  // Laplace smoothing keeps every class strictly possible.
  const c = [1, 1, 1];
  for (const s of samples) c[s.y] = (c[s.y] as number) + 1;
  const n = samples.length + 3;
  return [(c[0] as number) / n, (c[1] as number) / n, (c[2] as number) / n];
}

function zQuantiles(samples: readonly Sample[]): [number, number, number] {
  const z = Float64Array.from(samples, (s) => s.r / s.sigmaH).sort();
  return [quantileSorted(z, RANGE_Q[0]), quantileSorted(z, RANGE_Q[1]), quantileSorted(z, RANGE_Q[2])];
}

const fit = (rows: readonly Sample[], lambda: number) =>
  fitLogistic(
    rows.map((s) => s.x),
    Uint8Array.from(rows, (s) => s.y),
    lambda,
  );

/** Chooses λ on the last quarter of the training window (purged), then refits on all of it. */
export function selectLambda(train: readonly Sample[], horizonMs: number): number {
  const split = train[Math.floor(train.length * 0.75)]?.t;
  if (split === undefined) return LAMBDA_GRID[2] as number;
  const inner = purged(train, split, horizonMs);
  const val = train.filter((s) => s.t >= split);
  if (inner.length < 200 || val.length < 50) return LAMBDA_GRID[LAMBDA_GRID.length - 1] as number;
  let best = LAMBDA_GRID[0] as number;
  let bestLoss = Infinity;
  for (const lambda of LAMBDA_GRID) {
    const m = fit(inner, lambda);
    const loss = val.reduce((s, v) => s + logLoss(predict(m, v.x), v.y), 0) / val.length;
    if (loss < bestLoss) {
      bestLoss = loss;
      best = lambda;
    }
  }
  return best;
}

export function trainPredictor(train: readonly Sample[], horizonMs: number, minRows = 300): Predictor {
  const climatology = climatologyOf(train);
  const zq = zQuantiles(train);
  if (train.length < minRows) return { model: null, climatology, zq, trainN: train.length };
  return { model: fit(train, selectLambda(train, horizonMs)), climatology, zq, trainN: train.length };
}

export interface OosRecord {
  t: number;
  y: number;
  r: number;
  sigmaH: number;
  regime: Regime;
  pModel: Probs;
  pBase: Probs;
  lo: number;
  mid: number;
  hi: number;
  fold: number;
}

export interface FoldInfo {
  fold: number;
  trainFrom: number;
  trainTo: number;
  trainN: number;
  testFrom: number;
  testTo: number;
  testN: number;
  lambda: number | null;
}

/**
 * Expanding-window walk-forward: the second half of the history is cut into
 * `folds` consecutive test blocks; each block is predicted by a model trained only
 * on samples whose outcome was known before the block starts.
 */
export function walkForward(samples: readonly Sample[], horizonMs: number, folds = 5, testShare = 0.5): { records: OosRecord[]; folds: FoldInfo[] } {
  const records: OosRecord[] = [];
  const info: FoldInfo[] = [];
  const start = Math.floor(samples.length * (1 - testShare));
  const size = Math.ceil((samples.length - start) / folds);
  for (let f = 0; f < folds; f++) {
    const test = samples.slice(start + f * size, start + (f + 1) * size);
    const first = test[0];
    if (!first) break;
    const train = purged(samples, first.t, horizonMs);
    const pred = trainPredictor(train, horizonMs);
    info.push({
      fold: f + 1,
      trainFrom: train[0]?.t ?? 0,
      trainTo: train[train.length - 1]?.t ?? 0,
      trainN: train.length,
      testFrom: first.t,
      testTo: (test[test.length - 1] as Sample).t,
      testN: test.length,
      lambda: pred.model?.lambda ?? null,
    });
    for (const s of test) {
      const pModel = pred.model ? predict(pred.model, s.x) : pred.climatology;
      records.push({
        t: s.t,
        y: s.y,
        r: s.r,
        sigmaH: s.sigmaH,
        regime: s.regime,
        pModel,
        pBase: pred.climatology,
        lo: pred.zq[0] * s.sigmaH,
        mid: pred.zq[1] * s.sigmaH,
        hi: pred.zq[2] * s.sigmaH,
        fold: f + 1,
      });
    }
  }
  return { records, folds: info };
}

const scored = (rs: readonly OosRecord[], which: "pModel" | "pBase"): ScoredForecast[] => rs.map((r) => ({ p: r[which], y: r.y, r: r.r, lo: r.lo, mid: r.mid, hi: r.hi }));

export interface TradeSim {
  /** Minimum |P(up) − P(down)| to take a position. */
  margin: number;
  trades: number;
  hitRate: number | null;
  /** Mean net return per trade, %. */
  avgNetPct: number | null;
  /** Sum of net returns, %. */
  totalNetPct: number;
  maxDrawdownPct: number;
  /** Same windows, always long, net of the same costs (%). */
  alwaysLongTotalPct: number;
}

/**
 * Hypothetical applicability check only (the product does not trade): one
 * position at a time, opened at the forecast origin and closed at the horizon,
 * cost = 2 × (fee + slippage).
 */
export function simulateTrades(records: readonly OosRecord[], horizonMs: number, margin: number, feePerSide = 0.0005, slippagePerSide = 0.0002): TradeSim {
  const cost = 2 * (feePerSide + slippagePerSide);
  let busyUntil = -Infinity;
  let trades = 0;
  let wins = 0;
  let total = 0;
  let peak = 0;
  let dd = 0;
  let longTotal = 0;
  let longBusy = -Infinity;
  for (const r of records) {
    const gross = Math.exp(r.r) - 1;
    if (r.t >= longBusy) {
      longTotal += gross - cost;
      longBusy = r.t + horizonMs;
    }
    if (r.t < busyUntil) continue;
    const edge = (r.pModel[2] as number) - (r.pModel[0] as number);
    if (Math.abs(edge) < margin) continue;
    const net = Math.sign(edge) * gross - cost;
    trades++;
    if (net > 0) wins++;
    total += net;
    peak = Math.max(peak, total);
    dd = Math.max(dd, peak - total);
    busyUntil = r.t + horizonMs;
  }
  return {
    margin,
    trades,
    hitRate: trades ? wins / trades : null,
    avgNetPct: trades ? (total / trades) * 100 : null,
    totalNetPct: total * 100,
    maxDrawdownPct: dd * 100,
    alwaysLongTotalPct: longTotal * 100,
  };
}

export interface Evaluation {
  model: MetricSummary;
  baseline: MetricSummary;
  /** Log-loss improvement of the model over the baseline, with a block-bootstrap test. */
  logLossTest: ImprovementTest;
  brierImprovement: number;
  /**
   * Direction only: binary log loss of P(up) / (P(up) + P(down)) on outcomes that left
   * the flat band, model vs baseline. Separates "knows the side" from "knows the size".
   */
  directionTest: ImprovementTest;
  byRegime: Partial<Record<Regime, { model: MetricSummary; baseline: MetricSummary }>>;
  trading: TradeSim[];
}

export function evaluate(records: readonly OosRecord[], horizonMs: number, sampleStepMs: number): Evaluation {
  const model = summarize(scored(records, "pModel"));
  const baseline = summarize(scored(records, "pBase"));
  const diffs = records.map((r) => logLoss(r.pBase, r.y) - logLoss(r.pModel, r.y));
  // Overlapping outcome windows are serially correlated: blocks of at least 2× the overlap.
  const overlap = Math.max(1, Math.round(horizonMs / sampleStepMs));
  const logLossTest = blockBootstrapTest(diffs, 2 * overlap);
  const moved = records.filter((r) => r.y !== 1);
  const dirLoss = (p: Probs, y: number) => {
    const up = (p[2] as number) / Math.max((p[2] as number) + (p[0] as number), 1e-12);
    return -Math.log(Math.max(y === 2 ? up : 1 - up, 1e-12));
  };
  const directionTest = blockBootstrapTest(
    moved.map((r) => dirLoss(r.pBase, r.y) - dirLoss(r.pModel, r.y)),
    2 * overlap,
  );
  const byRegime: Evaluation["byRegime"] = {};
  for (const g of REGIMES) {
    const sub = records.filter((r) => r.regime === g);
    if (sub.length >= 30) byRegime[g] = { model: summarize(scored(sub, "pModel")), baseline: summarize(scored(sub, "pBase")) };
  }
  return {
    model,
    baseline,
    logLossTest,
    brierImprovement: baseline.brier - model.brier,
    directionTest,
    byRegime,
    trading: [0.1, 0.2].map((m) => simulateTrades(records, horizonMs, m)),
  };
}
