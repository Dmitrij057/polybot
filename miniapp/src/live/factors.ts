import type { Candle } from "./types";

/**
 * The indicators that move the signal. Each compares a coin with the whole list of coins at the same closed candle.
 * Chosen on 2022–2025 history out of ~70 candidates (trend, RSI, MACD, bands, volume, order flow, open interest, …): see README.
 */
export const FACTOR_KEYS = ["run", "btcStretch", "calm", "shake", "ethBtc"] as const;
export type FactorKey = (typeof FACTOR_KEYS)[number];

export interface FactorReading {
  key: FactorKey;
  /** The normalised reading, −1 … 1: what the model multiplies by its weight. */
  x: number;
  /** The number to show: run = move over the window, %; btcStretch = σ from the mean; calm = place by calmness (1 = calmest); shake = volatility against usual, ×; ethBtc = ETH move − BTC move, p.p. */
  value: number;
}

export const WINDOW = 120;
const MIN_CANDLES = 60;
/** Fewer coins than this cannot be ranked against each other. */
const MIN_COINS = 8;
const DAY_BARS = 24;
const STRETCH_BARS = 20;

const clamp = (v: number) => Math.min(1, Math.max(-1, v));

function mean(v: readonly number[]): number {
  return v.reduce((s, x) => s + x, 0) / v.length;
}
function std(v: readonly number[], ddof: 0 | 1): number {
  const m = mean(v);
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - ddof));
}

interface Shape {
  vol: number;
  /** Log move over the window and over the last 24 candles. */
  move: number;
  move24: number;
  bars: number;
  vol24: number;
  stretch: number;
}

function shapeOf(c: readonly Candle[]): Shape | null {
  const n = c.length;
  const logs = c.map((x) => Math.log(x.c));
  const at = (i: number) => logs[i] as number;
  const r = Array.from({ length: n - 1 }, (_, i) => at(i + 1) - at(i));
  const vol = std(r, 1);
  const tail = c.slice(-STRETCH_BARS).map((x) => x.c);
  const sd = std(tail, 0);
  if (!(vol > 0) || !(sd > 0)) return null;
  return {
    vol,
    move: at(n - 1) - at(0),
    move24: at(n - 1) - at(n - 1 - DAY_BARS),
    bars: n - 1,
    vol24: std(r.slice(-DAY_BARS), 1),
    stretch: ((c[n - 1] as Candle).c - mean(tail)) / sd,
  };
}

/** Factors of every coin at the latest candle closed for the market; coins lagging behind it are left out. Empty without BTC, ETH or enough coins. */
export function marketFactors(windows: ReadonlyMap<string, readonly Candle[]>): Map<string, FactorReading[]> {
  const out = new Map<string, FactorReading[]>();
  const closed = [...windows].map(([id, c]) => [id, c.filter((x) => x.closed).slice(-WINDOW)] as const).filter(([, c]) => c.length >= MIN_CANDLES);
  const t = Math.max(...closed.map(([, c]) => (c.at(-1) as Candle).t));
  const shapes = new Map<string, Shape>();
  for (const [id, c] of closed) {
    const s = (c.at(-1) as Candle).t === t ? shapeOf(c) : null;
    if (s) shapes.set(id, s);
  }
  const btc = shapes.get("BTC");
  const eth = shapes.get("ETH");
  if (!btc || !eth || shapes.size < MIN_COINS) return out;

  const all = [...shapes.values()];
  const shake = mean(all.map((s) => Math.log(Math.max(s.vol24, 1e-12) / s.vol)));
  const pace = (s: Shape) => s.move24 / (s.vol * Math.sqrt(DAY_BARS));
  const market: Record<"btcStretch" | "shake" | "ethBtc", FactorReading> = {
    btcStretch: { key: "btcStretch", x: clamp(btc.stretch / 2.5), value: btc.stretch },
    shake: { key: "shake", x: clamp(2 * shake), value: Math.exp(shake) },
    ethBtc: { key: "ethBtc", x: clamp(pace(eth) - pace(btc)), value: (Math.exp(eth.move24) - Math.exp(btc.move24)) * 100 },
  };
  for (const [id, s] of shapes) {
    const place = 1 + all.filter((o) => o.vol < s.vol).length;
    out.set(id, [
      { key: "run", x: clamp(s.move / (s.vol * Math.sqrt(s.bars)) / 2), value: (Math.exp(s.move) - 1) * 100 },
      market.btcStretch,
      { key: "calm", x: 1 - (2 * place) / all.length, value: place },
      market.shake,
      market.ethBtc,
    ]);
  }
  return out;
}
