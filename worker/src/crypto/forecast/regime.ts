import type { Bar } from "./series.js";
import type { BarStats } from "./features.js";

export type Regime = "trend_up" | "trend_down" | "range" | "high_vol";
export const REGIMES: Regime[] = ["trend_up", "trend_down", "range", "high_vol"];

/**
 * Market regime at bar i from closed bars only:
 *  - high_vol: 10-bar realised volatility ≥ 1.6 × the slow EWMA volatility;
 *  - trend:    Kaufman efficiency ratio over 20 bars ≥ 0.3 (sign = direction);
 *  - range:    otherwise.
 */
export function regimeAt(bars: readonly Bar[], stats: BarStats, i: number): Regime | null {
  if (i < 21) return null;
  const sig = stats.sigma[i] as number;
  if (!Number.isFinite(sig)) return null;
  let s2 = 0;
  for (let k = i - 9; k <= i; k++) s2 += Math.log((bars[k] as Bar).c / (bars[k - 1] as Bar).c) ** 2;
  if (Math.sqrt(s2 / 10) >= 1.6 * sig) return "high_vol";
  let path = 0;
  for (let k = i - 19; k <= i; k++) path += Math.abs((bars[k] as Bar).c - (bars[k - 1] as Bar).c);
  const er = path > 0 ? ((bars[i] as Bar).c - (bars[i - 20] as Bar).c) / path : 0;
  if (er >= 0.3) return "trend_up";
  if (er <= -0.3) return "trend_down";
  return "range";
}
