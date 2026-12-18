import { TF_MS, type BarTf } from "./series.js";

export const HORIZON_IDS = ["5m", "15m", "1h", "4h", "24h", "7d"] as const;
export type HorizonId = (typeof HORIZON_IDS)[number];

export interface HorizonSpec {
  id: HorizonId;
  /** Forecast horizon in ms. */
  ms: number;
  /** Timeframe of the bars the features are computed on; forecasts are issued at its closes. */
  bar: BarTf;
  /** Horizon length in bars. */
  steps: number;
  /** Source timeframe fetched from the exchange (the bar timeframe is aggregated from it). */
  source: "5m" | "1h" | "1d";
  /** Training history (days) for the walk-forward evaluation. */
  trainDays: number;
  /** Latest acceptable issuance delay after the origin bar close, as a share of the horizon. */
  maxIssueDelayShare: number;
}

const H: Record<HorizonId, Omit<HorizonSpec, "id" | "ms">> = {
  "5m": { bar: "5m", steps: 1, source: "5m", trainDays: 270, maxIssueDelayShare: 0.5 },
  "15m": { bar: "15m", steps: 1, source: "5m", trainDays: 540, maxIssueDelayShare: 0.5 },
  "1h": { bar: "1h", steps: 1, source: "1h", trainDays: 2200, maxIssueDelayShare: 0.5 },
  "4h": { bar: "4h", steps: 1, source: "1h", trainDays: 2200, maxIssueDelayShare: 0.5 },
  "24h": { bar: "1d", steps: 1, source: "1d", trainDays: 3300, maxIssueDelayShare: 0.25 },
  "7d": { bar: "1d", steps: 7, source: "1d", trainDays: 3300, maxIssueDelayShare: 0.15 },
};

export function horizonSpec(id: HorizonId): HorizonSpec {
  const h = H[id];
  return { id, ms: TF_MS[h.bar] * h.steps, ...h };
}

export const HORIZONS: HorizonSpec[] = HORIZON_IDS.map(horizonSpec);
