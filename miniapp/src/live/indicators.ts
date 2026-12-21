import { TF_MS, type Candle, type Tf } from "./types";

/** Exponential moving average seeded with the SMA of the first `period` values; NaN before that. NaN inputs at the start are skipped. */
export function ema(values: readonly number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  const start = values.findIndex((v) => Number.isFinite(v));
  if (start < 0 || values.length - start < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = start; i < start + period; i++) sum += values[i] as number;
  let prev = sum / period;
  out[start + period - 1] = prev;
  for (let i = start + period; i < values.length; i++) {
    prev = (values[i] as number) * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder's RSI. */
export function rsi(closes: readonly number[], period = 14): number[] {
  const out = new Array<number>(closes.length).fill(NaN);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const value = () => (loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss));
  out[period] = value();
  for (let i = period + 1; i < closes.length; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = value();
  }
  return out;
}

/** MACD 12/26/9. */
export function macd(closes: readonly number[]): { macd: number[]; signal: number[]; hist: number[] } {
  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  const line = closes.map((_, i) => (fast[i] as number) - (slow[i] as number));
  const signal = ema(line, 9);
  return { macd: line, signal, hist: line.map((v, i) => v - (signal[i] as number)) };
}

/** Wilder's average true range. */
export function atr(c: readonly Candle[], period = 14): number[] {
  const out = new Array<number>(c.length).fill(NaN);
  if (c.length <= period) return out;
  const tr = c.map((x, i) => (i === 0 ? x.h - x.l : Math.max(x.h - x.l, Math.abs(x.h - (c[i - 1] as Candle).c), Math.abs(x.l - (c[i - 1] as Candle).c))));
  let prev = 0;
  for (let i = 1; i <= period; i++) prev += tr[i] as number;
  prev /= period;
  out[period] = prev;
  for (let i = period + 1; i < c.length; i++) {
    prev = (prev * (period - 1) + (tr[i] as number)) / period;
    out[i] = prev;
  }
  return out;
}

/** Wilder's ADX; NaN until 2·period candles. */
export function adx(c: readonly Candle[], period = 14): number[] {
  const n = c.length;
  const out = new Array<number>(n).fill(NaN);
  if (n <= 2 * period) return out;
  let tr = 0;
  let pdm = 0;
  let mdm = 0;
  const dx: number[] = [];
  for (let i = 1; i < n; i++) {
    const x = c[i] as Candle;
    const p = c[i - 1] as Candle;
    const up = x.h - p.h;
    const down = p.l - x.l;
    const t = Math.max(x.h - x.l, Math.abs(x.h - p.c), Math.abs(x.l - p.c));
    const pd = up > down && up > 0 ? up : 0;
    const md = down > up && down > 0 ? down : 0;
    if (i <= period) {
      tr += t;
      pdm += pd;
      mdm += md;
      if (i < period) continue;
    } else {
      tr = tr - tr / period + t;
      pdm = pdm - pdm / period + pd;
      mdm = mdm - mdm / period + md;
    }
    const pdi = tr > 0 ? (100 * pdm) / tr : 0;
    const mdi = tr > 0 ? (100 * mdm) / tr : 0;
    const v = pdi + mdi > 0 ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
    dx.push(v);
    const k = dx.length;
    if (k === period) out[i] = dx.reduce((s, y) => s + y, 0) / period;
    else if (k > period) out[i] = ((out[i - 1] as number) * (period - 1) + v) / period;
  }
  return out;
}

/** Bollinger bands (population standard deviation). */
export function bollinger(closes: readonly number[], period = 20, k = 2): { mid: number[]; upper: number[]; lower: number[] } {
  const mid = new Array<number>(closes.length).fill(NaN);
  const upper = mid.slice();
  const lower = mid.slice();
  for (let i = period - 1; i < closes.length; i++) {
    const w = closes.slice(i - period + 1, i + 1);
    const m = w.reduce((s, v) => s + v, 0) / period;
    const sd = Math.sqrt(w.reduce((s, v) => s + (v - m) ** 2, 0) / period);
    mid[i] = m;
    upper[i] = m + k * sd;
    lower[i] = m - k * sd;
  }
  return { mid, upper, lower };
}

const PIVOT_SPAN = 3;
const LEVEL_LOOKBACK = 120;

/** Nearest swing low below and swing high above `price` (pivot = strict extreme of ±3 bars) over the last 120 candles. */
export function levels(c: readonly Candle[], price: number): { support: number | null; resistance: number | null } {
  const from = Math.max(0, c.length - LEVEL_LOOKBACK);
  let support: number | null = null;
  let resistance: number | null = null;
  for (let i = from + PIVOT_SPAN; i < c.length - PIVOT_SPAN; i++) {
    const x = c[i] as Candle;
    let isLow = true;
    let isHigh = true;
    for (let j = i - PIVOT_SPAN; j <= i + PIVOT_SPAN; j++) {
      if (j === i) continue;
      const y = c[j] as Candle;
      if (y.l <= x.l) isLow = false;
      if (y.h >= x.h) isHigh = false;
    }
    if (isLow && x.l < price && (support === null || x.l > support)) support = x.l;
    if (isHigh && x.h > price && (resistance === null || x.h < resistance)) resistance = x.h;
  }
  return { support, resistance };
}

export const closedOnly = (c: readonly Candle[]): Candle[] => c.filter((x) => x.closed);

export interface TfAnalysis {
  tf: Tf;
  last: number;
  trend: "up" | "down" | "flat";
  ema20: number;
  ema50: number;
  rsi: number;
  macdHist: number;
  macdHistPrev: number;
  /** ATR as % of price. */
  atrPct: number;
  /** 0 = lower Bollinger band, 1 = upper. */
  bbPos: number;
  /** Last closed candle's quote volume / mean of the previous 20. */
  volRatio: number | null;
  lastBodySign: -1 | 0 | 1;
  support: number | null;
  resistance: number | null;
  change24hPct: number | null;
}

export const MIN_CANDLES = 60;

/** Indicators of one timeframe on closed candles only; null if fewer than 60. */
export function analyzeTf(tf: Tf, candles: readonly Candle[]): TfAnalysis | null {
  const c = closedOnly(candles);
  if (c.length < MIN_CANDLES) return null;
  const closes = c.map((x) => x.c);
  const n = c.length - 1;
  const lastC = c[n] as Candle;
  const last = lastC.c;
  const e20 = ema(closes, 20)[n] as number;
  const e50 = ema(closes, 50)[n] as number;
  const m = macd(closes).hist;
  const bb = bollinger(closes);
  const up = bb.upper[n] as number;
  const lo = bb.lower[n] as number;
  const prev20 = c.slice(-21, -1);
  const meanVol = prev20.length === 20 ? prev20.reduce((s, x) => s + x.quoteVol, 0) / 20 : 0;
  const back = Math.round(86_400_000 / TF_MS[tf]);
  const ref = n - back >= 0 ? (c[n - back] as Candle).c : null;
  const lv = levels(c, last);
  return {
    tf,
    last,
    trend: last > e20 && e20 > e50 ? "up" : last < e20 && e20 < e50 ? "down" : "flat",
    ema20: e20,
    ema50: e50,
    rsi: rsi(closes)[n] as number,
    macdHist: m[n] as number,
    macdHistPrev: m[n - 1] as number,
    atrPct: ((atr(c)[n] as number) / last) * 100,
    bbPos: up > lo ? (last - lo) / (up - lo) : 0.5,
    volRatio: meanVol > 0 ? lastC.quoteVol / meanVol : null,
    lastBodySign: lastC.c > lastC.o ? 1 : lastC.c < lastC.o ? -1 : 0,
    support: lv.support,
    resistance: lv.resistance,
    change24hPct: ref ? ((last - ref) / ref) * 100 : null,
  };
}
