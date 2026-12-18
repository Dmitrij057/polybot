import { barStats, featureIdsFor, featureRow, refContext, type FeatureContext } from "./features.js";
import type { HorizonSpec } from "./horizons.js";
import { regimeAt, type Regime } from "./regime.js";
import { TF_MS, type Bar } from "./series.js";

/** Class indices: 0 = down, 1 = flat, 2 = up. */
export type Outcome = 0 | 1 | 2;
export const OUTCOMES = ["down", "flat", "up"] as const;

/**
 * "Flat" band in units of the horizon volatility. 0.43σ makes the three classes
 * roughly equally likely for Gaussian returns; real (fat-tailed) returns give a
 * somewhat larger flat share, which the climatology baseline picks up.
 */
export const FLAT_K = 0.43;

export const classify = (z: number): Outcome => (z > FLAT_K ? 2 : z < -FLAT_K ? 0 : 1);

export interface Sample {
  /** Forecast origin: close time of the last bar used (ms). */
  t: number;
  x: Float64Array;
  y: Outcome;
  /** Log return over the horizon. */
  r: number;
  /** Horizon volatility estimate at the origin (log-return units). */
  sigmaH: number;
  regime: Regime;
  price: number;
  /** Index of the origin bar in the input bars (used by the additional layers). */
  i?: number;
}

export interface DatasetInput {
  spec: HorizonSpec;
  bars: readonly Bar[];
  /** Reference asset bars on the same timeframe (omit for BTC). */
  refBars?: readonly Bar[] | undefined;
}

export function featureContext(bars: readonly Bar[], tfMs: number, refBars?: readonly Bar[]): FeatureContext {
  const stats = barStats(bars, tfMs);
  return { bars, stats, tfMs, ref: refBars ? refContext(refBars, barStats(refBars, tfMs)) : undefined };
}

export function featureIdsForSpec(spec: HorizonSpec, cross: boolean): string[] {
  return featureIdsFor({ cross, intraday: TF_MS[spec.bar] < TF_MS["1d"] });
}

/** Labelled samples: features at bar i, outcome from the close of bar i + steps (contiguous only). */
export function buildDataset(input: DatasetInput): { ids: string[]; samples: Sample[] } {
  const { spec, bars } = input;
  const tfMs = TF_MS[spec.bar];
  const ctx = featureContext(bars, tfMs, input.refBars);
  const ids = featureIdsForSpec(spec, Boolean(input.refBars));
  const closes = Float64Array.from(bars, (b) => b.c);
  const samples: Sample[] = [];
  for (let i = 0; i + spec.steps < bars.length; i++) {
    const j = i + spec.steps;
    const b = bars[i] as Bar;
    if ((bars[j] as Bar).t - b.t !== spec.steps * tfMs) continue;
    const x = featureRow(ctx, i, ids, closes);
    if (!x) continue;
    const regime = regimeAt(bars, ctx.stats, i);
    if (!regime) continue;
    const sigmaH = (ctx.stats.sigma[i] as number) * Math.sqrt(spec.steps);
    const r = Math.log((bars[j] as Bar).c / b.c);
    samples.push({ t: b.t + tfMs, x, y: classify(r / sigmaH), r, sigmaH, regime, price: b.c, i });
  }
  return { ids, samples };
}
