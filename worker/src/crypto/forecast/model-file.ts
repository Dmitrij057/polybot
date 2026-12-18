import { createHash } from "node:crypto";
import { FLAT_K } from "./dataset.js";
import { FEATURES, WARMUP_BARS } from "./features.js";
import type { HorizonId } from "./horizons.js";
import type { LogisticModel } from "./logistic.js";
import type { MetricSummary } from "./metrics.js";
import type { Regime } from "./regime.js";
import type { FoldInfo, TradeSim } from "./walkforward.js";
import { RANGE_Q } from "./walkforward.js";

/** Changes whenever feature definitions or labelling change: stored models then stop being used. */
export const ENGINE_VERSION = `fe1-${createHash("sha1")
  .update(JSON.stringify({ f: FEATURES.map((f) => f.id), k: FLAT_K, w: WARMUP_BARS, q: RANGE_Q }))
  .digest("hex")
  .slice(0, 8)}`;

export type MetricBrief = Pick<MetricSummary, "n" | "logLoss" | "brier" | "accuracy" | "directionalAccuracy" | "directionalN" | "rangeCoverage" | "maePct" | "rangeWidthPct" | "ece" | "classShare">;

export const brief = (m: MetricSummary): MetricBrief => ({
  n: m.n,
  logLoss: m.logLoss,
  brier: m.brier,
  accuracy: m.accuracy,
  directionalAccuracy: m.directionalAccuracy,
  directionalN: m.directionalN,
  rangeCoverage: m.rangeCoverage,
  maePct: m.maePct,
  rangeWidthPct: m.rangeWidthPct,
  ece: m.ece,
  classShare: m.classShare,
});

export type Decision = "model" | "baseline";

export interface HorizonModel {
  asset: string;
  horizon: HorizonId;
  featureIds: string[];
  /** What live forecasts use: the trained model only if it beat the baseline out of sample. */
  decision: Decision;
  decisionReason: string;
  model: Pick<LogisticModel, "scaler" | "w" | "lambda"> | null;
  climatology: [number, number, number];
  zq: [number, number, number];
  train: { from: number; to: number; n: number };
  oos: {
    from: number;
    to: number;
    model: MetricBrief;
    baseline: MetricBrief;
    /** Mean log-loss improvement (baseline − model) with bootstrap CI and p-value. */
    logLossGain: number;
    ci90: [number, number];
    pValue: number;
    holmPass: boolean;
    brierGain: number;
    /** Direction-only log-loss gain on moves outside the flat band (not multiplicity-corrected). */
    direction: { gain: number; ci90: [number, number]; pValue: number; n: number };
    byRegime: Partial<Record<Regime, { n: number; model: { logLoss: number; directionalAccuracy: number | null }; baseline: { logLoss: number } }>>;
    calibration: MetricSummary["calibration"];
    folds: FoldInfo[];
    trading: TradeSim[];
  } | null;
}

export interface ModelsFile {
  version: 1;
  engineVersion: string;
  trainedAt: string;
  source: string;
  flatK: number;
  rangeQ: readonly number[];
  alpha: number;
  models: Record<string, HorizonModel>;
}

export const modelKey = (asset: string, horizon: HorizonId) => `${asset}:${horizon}`;
