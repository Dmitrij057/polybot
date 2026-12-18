import type { Candle } from "../types.js";

/** Compact OHLCV bar used by the forecasting engine; `t` is the bar open time (ms, UTC). */
export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** Base-asset volume. */
  v: number;
  /** Taker-buy base volume (NaN when the venue does not report it). */
  tb: number;
  /** Number of trades (NaN when unknown, e.g. bars cached before trade counts were stored). */
  n?: number;
}

export const TF_MS = {
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
  "1d": 86_400_000,
} as const;
export type BarTf = keyof typeof TF_MS;

export function barsFromCandles(candles: readonly Candle[]): Bar[] {
  return candles.map((c) => ({ t: c.openTime, o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume, tb: c.takerBuyVolume ?? Number.NaN, n: c.trades ?? Number.NaN }));
}

/** Sorts by time and drops duplicate / non-positive bars (keeps the last copy of a duplicate). */
export function cleanBars(bars: readonly Bar[]): Bar[] {
  const byT = new Map<number, Bar>();
  for (const b of bars) {
    if (!(b.c > 0 && b.h >= b.l && Number.isFinite(b.v) && b.v >= 0)) continue;
    byT.set(b.t, b);
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

/**
 * Aggregates bars of `fromMs` into UTC-aligned buckets of `toMs`. Only complete
 * buckets (every sub-bar present) are emitted, so a gap never produces a bar
 * that silently covers less time than its timeframe.
 */
export function aggregateBars(bars: readonly Bar[], fromMs: number, toMs: number): Bar[] {
  if (toMs === fromMs) return bars.slice();
  if (toMs % fromMs !== 0) throw new Error(`cannot aggregate ${fromMs}ms bars into ${toMs}ms`);
  const per = toMs / fromMs;
  const out: Bar[] = [];
  let cur: Bar | null = null;
  let n = 0;
  let bucket = Number.NaN;
  const flush = () => {
    if (cur && n === per) out.push(cur);
  };
  for (const b of bars) {
    const k = Math.floor(b.t / toMs) * toMs;
    if (k !== bucket) {
      flush();
      bucket = k;
      cur = { t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, tb: b.tb, n: b.n ?? Number.NaN };
      n = 1;
      continue;
    }
    if (!cur) continue;
    cur.h = Math.max(cur.h, b.h);
    cur.l = Math.min(cur.l, b.l);
    cur.c = b.c;
    cur.v += b.v;
    cur.tb += b.tb;
    cur.n = (cur.n ?? Number.NaN) + (b.n ?? Number.NaN);
    n++;
  }
  flush();
  return out;
}

/** Bars whose close time is at or before `now` (a bar closes at t + tf). */
export function closedBars(bars: readonly Bar[], tfMs: number, now: number): Bar[] {
  let end = bars.length;
  while (end > 0 && (bars[end - 1] as Bar).t + tfMs > now) end--;
  return bars.slice(0, end);
}
