import type { Bar } from "./series.js";

/**
 * Feature extraction. Every value at index i uses bars 0..i only (the bar at i is
 * closed), so the same function serves training and live forecasting and cannot
 * look ahead. Values are dimensionless (returns are scaled by the current
 * volatility estimate) so a model transfers across price levels.
 */

export type FeatureGroup = "structure" | "flow" | "cross" | "time";

export interface FeatureDef {
  id: string;
  group: FeatureGroup;
  /** Present only for assets other than the reference asset (BTC). */
  crossOnly?: boolean;
  /** Present only for intraday bar timeframes. */
  intradayOnly?: boolean;
}

export const FEATURES: FeatureDef[] = [
  { id: "ret_1", group: "structure" },
  { id: "ret_4", group: "structure" },
  { id: "ret_16", group: "structure" },
  { id: "ema20_dist", group: "structure" },
  { id: "ema_trend", group: "structure" },
  { id: "rsi14", group: "structure" },
  { id: "bb_pos", group: "structure" },
  { id: "range_pos48", group: "structure" },
  { id: "efficiency20", group: "structure" },
  { id: "vol_ratio", group: "structure" },
  { id: "volume_z", group: "flow" },
  { id: "taker_imb_1", group: "flow" },
  { id: "taker_imb_8", group: "flow" },
  { id: "ref_ret_1", group: "cross", crossOnly: true },
  { id: "ref_ret_4", group: "cross", crossOnly: true },
  { id: "rel_ret_16", group: "cross", crossOnly: true },
  { id: "hour_sin", group: "time", intradayOnly: true },
  { id: "hour_cos", group: "time", intradayOnly: true },
];

export function featureIdsFor(opts: { cross: boolean; intraday: boolean }): string[] {
  return FEATURES.filter((f) => (!f.crossOnly || opts.cross) && (!f.intradayOnly || opts.intraday)).map((f) => f.id);
}

export const groupOf = (id: string): FeatureGroup => FEATURES.find((f) => f.id === id)?.group ?? "structure";

/** Bars needed before the first usable feature row (EWMA volatility and the 100-bar windows). */
export const WARMUP_BARS = 200;
const VOL_SPAN = 50;

export interface BarStats {
  /** Per-bar EWMA volatility of log returns (NaN during warm-up). */
  sigma: Float64Array;
  /** Index of the first bar of the gap-free run that contains bar i. */
  runStart: Int32Array;
}

export function barStats(bars: readonly Bar[], tfMs: number): BarStats {
  const n = bars.length;
  const sigma = new Float64Array(n).fill(Number.NaN);
  const runStart = new Int32Array(n);
  const alpha = 2 / (VOL_SPAN + 1);
  let v = Number.NaN;
  let seen = 0;
  for (let i = 0; i < n; i++) {
    const b = bars[i] as Bar;
    const prev = i > 0 ? (bars[i - 1] as Bar) : null;
    const contiguous = prev !== null && b.t - prev.t === tfMs;
    runStart[i] = contiguous ? (runStart[i - 1] as number) : i;
    if (!contiguous) {
      v = Number.NaN;
      seen = 0;
      continue;
    }
    const r = Math.log(b.c / (prev as Bar).c);
    v = Number.isNaN(v) ? r * r : alpha * r * r + (1 - alpha) * v;
    seen++;
    // Floor avoids division by ~0 on frozen markets.
    if (seen >= VOL_SPAN) sigma[i] = Math.max(Math.sqrt(v), 1e-5);
  }
  return { sigma, runStart };
}

export const usable = (s: BarStats, i: number): boolean => i - (s.runStart[i] as number) >= WARMUP_BARS && Number.isFinite(s.sigma[i] as number);

function ema(values: ArrayLike<number>, span: number, upto: number): number {
  const a = 2 / (span + 1);
  const start = Math.max(0, upto - span * 4);
  let e = values[start] as number;
  for (let i = start + 1; i <= upto; i++) e = a * (values[i] as number) + (1 - a) * e;
  return e;
}

function rsi(c: ArrayLike<number>, i: number, period = 14): number {
  // Wilder smoothing over a finite window (4 × period) – deterministic for a given index.
  const start = Math.max(1, i - period * 4);
  let gain = 0;
  let loss = 0;
  for (let k = start; k < start + period && k <= i; k++) {
    const d = (c[k] as number) - (c[k - 1] as number);
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  for (let k = start + period; k <= i; k++) {
    const d = (c[k] as number) - (c[k - 1] as number);
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (gain + loss === 0) return 50;
  return 100 - 100 / (1 + gain / Math.max(loss, 1e-12));
}

export interface FeatureContext {
  bars: readonly Bar[];
  stats: BarStats;
  /** Reference asset (BTC) bars on the same timeframe, for cross-asset features. */
  ref?: { bars: readonly Bar[]; stats: BarStats; indexByT: Map<number, number> } | undefined;
  tfMs: number;
}

export function refContext(bars: readonly Bar[], stats: BarStats): NonNullable<FeatureContext["ref"]> {
  const indexByT = new Map<number, number>();
  bars.forEach((b, i) => indexByT.set(b.t, i));
  return { bars, stats, indexByT };
}

/** Feature vector at bar i (ordered as `ids`), or null when the data is insufficient. */
export function featureRow(ctx: FeatureContext, i: number, ids: readonly string[], closes?: Float64Array): Float64Array | null {
  const { bars, stats, tfMs } = ctx;
  if (!usable(stats, i)) return null;
  const c = closes ?? Float64Array.from(bars, (b) => b.c);
  const b = bars[i] as Bar;
  const sig = stats.sigma[i] as number;
  const lr = (k: number) => Math.log(b.c / (c[i - k] as number)) / (sig * Math.sqrt(k));
  let refIdx = -1;
  if (ctx.ref) {
    refIdx = ctx.ref.indexByT.get(b.t) ?? -1;
    if (refIdx < 0 || !usable(ctx.ref.stats, refIdx)) return null;
  }
  const out = new Float64Array(ids.length);
  for (let f = 0; f < ids.length; f++) {
    let x: number;
    switch (ids[f]) {
      case "ret_1":
        x = lr(1);
        break;
      case "ret_4":
        x = lr(4);
        break;
      case "ret_16":
        x = lr(16);
        break;
      case "ema20_dist":
        x = (b.c - ema(c, 20, i)) / (b.c * sig);
        break;
      case "ema_trend":
        x = (ema(c, 20, i) - ema(c, 50, i)) / (b.c * sig);
        break;
      case "rsi14":
        x = (rsi(c, i) - 50) / 50;
        break;
      case "bb_pos": {
        let s = 0;
        let s2 = 0;
        for (let k = i - 19; k <= i; k++) {
          s += c[k] as number;
          s2 += (c[k] as number) ** 2;
        }
        const m = s / 20;
        const sd = Math.sqrt(Math.max(s2 / 20 - m * m, 0));
        x = sd > 0 ? (b.c - m) / (2 * sd) : 0;
        break;
      }
      case "range_pos48": {
        let hi = -Infinity;
        let lo = Infinity;
        for (let k = i - 47; k <= i; k++) {
          hi = Math.max(hi, (bars[k] as Bar).h);
          lo = Math.min(lo, (bars[k] as Bar).l);
        }
        x = hi > lo ? (b.c - lo) / (hi - lo) - 0.5 : 0;
        break;
      }
      case "efficiency20": {
        let path = 0;
        for (let k = i - 19; k <= i; k++) path += Math.abs((c[k] as number) - (c[k - 1] as number));
        x = path > 0 ? (b.c - (c[i - 20] as number)) / path : 0;
        break;
      }
      case "vol_ratio": {
        // Short realised volatility vs. the slow EWMA (log ratio).
        let s2 = 0;
        for (let k = i - 9; k <= i; k++) s2 += Math.log((c[k] as number) / (c[k - 1] as number)) ** 2;
        x = Math.log(Math.max(Math.sqrt(s2 / 10), 1e-6) / sig);
        break;
      }
      case "volume_z": {
        let s = 0;
        let s2 = 0;
        for (let k = i - 50; k < i; k++) {
          const lv = Math.log((bars[k] as Bar).v + 1e-9);
          s += lv;
          s2 += lv * lv;
        }
        const m = s / 50;
        const sd = Math.sqrt(Math.max(s2 / 50 - m * m, 1e-9));
        x = (Math.log(b.v + 1e-9) - m) / sd;
        break;
      }
      case "taker_imb_1":
        x = b.v > 0 && Number.isFinite(b.tb) ? (2 * b.tb) / b.v - 1 : 0;
        break;
      case "taker_imb_8": {
        let tb = 0;
        let v = 0;
        for (let k = i - 7; k <= i; k++) {
          tb += (bars[k] as Bar).tb;
          v += (bars[k] as Bar).v;
        }
        x = v > 0 && Number.isFinite(tb) ? (2 * tb) / v - 1 : 0;
        break;
      }
      case "ref_ret_1":
      case "ref_ret_4":
      case "rel_ret_16": {
        const ref = ctx.ref;
        if (!ref) return null;
        const rb = ref.bars;
        const rs = ref.stats.sigma[refIdx] as number;
        const rr = (k: number) => Math.log((rb[refIdx] as Bar).c / (rb[refIdx - k] as Bar).c) / (rs * Math.sqrt(k));
        x = ids[f] === "ref_ret_1" ? rr(1) : ids[f] === "ref_ret_4" ? rr(4) : lr(16) - rr(16);
        break;
      }
      case "hour_sin":
      case "hour_cos": {
        const closeHour = (((b.t + tfMs) % 86_400_000) / 3_600_000) * ((2 * Math.PI) / 24);
        x = ids[f] === "hour_sin" ? Math.sin(closeHour) : Math.cos(closeHour);
        break;
      }
      default:
        throw new Error(`unknown feature ${ids[f]}`);
    }
    if (!Number.isFinite(x)) return null;
    out[f] = x;
  }
  return out;
}
