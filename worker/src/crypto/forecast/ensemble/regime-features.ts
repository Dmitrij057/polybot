import type { Bar } from "../series.js";

/**
 * Point-in-time inputs of the market-regime detectors. The value at bar i uses
 * closes 0..i only (the bar at i is closed), so a regime is never derived from
 * future prices. Every input is dimensionless.
 *
 *  trend    — log return over 64 bars / (σ50 · √64): trend direction and strength;
 *  trendS   — the same over 16 bars (short trend / momentum);
 *  eff      — signed Kaufman efficiency over 32 bars (−1…1): how "straight" the move is;
 *  volLvl   — log(σ50 / σ500): volatility level against its own long history;
 *  volChg   — log(σ10 / σ50): short-term volatility expansion (> 0) or contraction (< 0);
 *  drawdown — log(close / max close of 48 bars) / (σ50 · √48) (≤ 0): stress / panic.
 */
export const REGIME_INPUTS = ["trend", "trendS", "eff", "volLvl", "volChg", "drawdown"] as const;
export type RegimeInput = (typeof REGIME_INPUTS)[number];
export const REGIME_DIM = REGIME_INPUTS.length;

/** Bars of contiguous history needed before the first regime vector. */
export const REGIME_WARMUP = 600;

export interface RegimeSeries {
  /** Row-major [n × REGIME_DIM]; NaN rows are unavailable. */
  x: Float64Array;
  ok: Uint8Array;
  n: number;
}

function ewmaVar(bars: readonly Bar[], tfMs: number, span: number): Float64Array {
  const a = 2 / (span + 1);
  const out = new Float64Array(bars.length).fill(Number.NaN);
  let v = Number.NaN;
  let seen = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i] as Bar;
    const p = bars[i - 1] as Bar;
    if (b.t - p.t !== tfMs) {
      v = Number.NaN;
      seen = 0;
      continue;
    }
    const r = Math.log(b.c / p.c);
    v = Number.isNaN(v) ? r * r : a * r * r + (1 - a) * v;
    seen++;
    if (seen >= Math.min(span, 200)) out[i] = Math.max(v, 1e-10);
  }
  return out;
}

export function regimeSeries(bars: readonly Bar[], tfMs: number): RegimeSeries {
  const n = bars.length;
  const x = new Float64Array(n * REGIME_DIM).fill(Number.NaN);
  const ok = new Uint8Array(n);
  const v10 = ewmaVar(bars, tfMs, 10);
  const v50 = ewmaVar(bars, tfMs, 50);
  const v500 = ewmaVar(bars, tfMs, 500);
  let runStart = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0 && (bars[i] as Bar).t - (bars[i - 1] as Bar).t !== tfMs) runStart = i;
    if (i - runStart < REGIME_WARMUP) continue;
    const s10 = Math.sqrt(v10[i] as number);
    const s50 = Math.sqrt(v50[i] as number);
    const s500 = Math.sqrt(v500[i] as number);
    if (!(s10 > 0 && s50 > 0 && s500 > 0)) continue;
    const c = (bars[i] as Bar).c;
    const lr = (k: number) => Math.log(c / (bars[i - k] as Bar).c);
    let path = 0;
    for (let k = i - 31; k <= i; k++) path += Math.abs(Math.log((bars[k] as Bar).c / (bars[k - 1] as Bar).c));
    let peak = 0;
    for (let k = i - 47; k <= i; k++) peak = Math.max(peak, (bars[k] as Bar).c);
    const row = [lr(64) / (s50 * 8), lr(16) / (s50 * 4), path > 0 ? lr(32) / path : 0, Math.log(s50 / s500), Math.log(s10 / s50), Math.log(c / peak) / (s50 * Math.sqrt(48))];
    if (!row.every(Number.isFinite)) continue;
    x.set(row, i * REGIME_DIM);
    ok[i] = 1;
  }
  return { x, ok, n };
}

export const regimeRow = (s: RegimeSeries, i: number): Float64Array | null => (s.ok[i] ? s.x.subarray(i * REGIME_DIM, (i + 1) * REGIME_DIM) : null);
