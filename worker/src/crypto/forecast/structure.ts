import type { Bar } from "./series.js";

/**
 * Module A context: key levels and market structure from closed bars. These are
 * descriptive (shown in the UI); the probabilities come only from the validated
 * model or the baseline.
 */

export interface Pivot {
  t: number;
  price: number;
  kind: "high" | "low";
}

/** Fractal pivots: a high (low) strictly above (below) the `k` bars on each side. */
export function pivots(bars: readonly Bar[], k = 3): Pivot[] {
  const out: Pivot[] = [];
  for (let i = k; i < bars.length - k; i++) {
    const b = bars[i] as Bar;
    let hi = true;
    let lo = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      const o = bars[j] as Bar;
      if (o.h >= b.h) hi = false;
      if (o.l <= b.l) lo = false;
    }
    if (hi) out.push({ t: b.t, price: b.h, kind: "high" });
    if (lo) out.push({ t: b.t, price: b.l, kind: "low" });
  }
  return out;
}

export type StructureTrend = "bullish" | "bearish" | "mixed";
export type StructureEvent = "bos_up" | "bos_down" | "choch_up" | "choch_down" | null;

export interface MarketStructure {
  /** HH/HL, LH/LL from the last two swing highs and lows. */
  highs: "HH" | "LH" | "EQ" | null;
  lows: "HL" | "LL" | "EQ" | null;
  trend: StructureTrend;
  /** Break of structure (continuation) or change of character (reversal) on the last close. */
  event: StructureEvent;
  lastSwingHigh: number | null;
  lastSwingLow: number | null;
}

export function marketStructure(bars: readonly Bar[], k = 3): MarketStructure {
  const ps = pivots(bars, k);
  const highs = ps.filter((p) => p.kind === "high");
  const lows = ps.filter((p) => p.kind === "low");
  const h2 = highs.slice(-2);
  const l2 = lows.slice(-2);
  const cmp = (a: number, b: number, up: string, down: string) => (Math.abs(a - b) / b < 0.0005 ? "EQ" : a > b ? up : down);
  const hs = h2.length === 2 ? (cmp((h2[1] as Pivot).price, (h2[0] as Pivot).price, "HH", "LH") as MarketStructure["highs"]) : null;
  const ls = l2.length === 2 ? (cmp((l2[1] as Pivot).price, (l2[0] as Pivot).price, "HL", "LL") as MarketStructure["lows"]) : null;
  const trend: StructureTrend = hs === "HH" && ls === "HL" ? "bullish" : hs === "LH" && ls === "LL" ? "bearish" : "mixed";
  const lastHigh = highs[highs.length - 1]?.price ?? null;
  const lastLow = lows[lows.length - 1]?.price ?? null;
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  let event: StructureEvent = null;
  if (last && prev && lastHigh !== null && prev.c <= lastHigh && last.c > lastHigh) event = trend === "bearish" ? "choch_up" : "bos_up";
  if (last && prev && lastLow !== null && prev.c >= lastLow && last.c < lastLow) event = trend === "bullish" ? "choch_down" : "bos_down";
  return { highs: hs, lows: ls, trend, event, lastSwingHigh: lastHigh, lastSwingLow: lastLow };
}

export interface KeyLevel {
  price: number;
  kind: "resistance" | "support";
  source: "swing_1h" | "swing_4h" | "swing_1d" | "poc_7d" | "vwap_24h" | "ema_1d_50" | "ema_1d_200";
  /** Distance from the current price, %. */
  distancePct: number;
}

export interface VolumeProfile {
  poc: number;
  valueAreaLow: number;
  valueAreaHigh: number;
}

/** Volume-at-price from bars (typical price, `bins` buckets) with a 70% value area. */
export function volumeProfile(bars: readonly Bar[], bins = 40): VolumeProfile | null {
  if (bars.length < 10) return null;
  const lo = Math.min(...bars.map((b) => b.l));
  const hi = Math.max(...bars.map((b) => b.h));
  if (!(hi > lo)) return null;
  const w = (hi - lo) / bins;
  const vol = new Array<number>(bins).fill(0);
  for (const b of bars) {
    const tp = (b.h + b.l + b.c) / 3;
    const k = Math.min(bins - 1, Math.floor((tp - lo) / w));
    vol[k] = (vol[k] as number) + b.v;
  }
  let poc = 0;
  for (let k = 1; k < bins; k++) if ((vol[k] as number) > (vol[poc] as number)) poc = k;
  const total = vol.reduce((s, v) => s + v, 0);
  let a = poc;
  let z = poc;
  let acc = vol[poc] as number;
  while (acc < 0.7 * total && (a > 0 || z < bins - 1)) {
    const left = a > 0 ? (vol[a - 1] as number) : -1;
    const right = z < bins - 1 ? (vol[z + 1] as number) : -1;
    if (right >= left) acc += vol[++z] as number;
    else acc += vol[--a] as number;
  }
  return { poc: lo + (poc + 0.5) * w, valueAreaLow: lo + a * w, valueAreaHigh: lo + (z + 1) * w };
}

export function vwap(bars: readonly Bar[]): number | null {
  let pv = 0;
  let v = 0;
  for (const b of bars) {
    pv += ((b.h + b.l + b.c) / 3) * b.v;
    v += b.v;
  }
  return v > 0 ? pv / v : null;
}

export function emaLast(bars: readonly Bar[], span: number): number | null {
  if (bars.length < span) return null;
  const a = 2 / (span + 1);
  let e = (bars[0] as Bar).c;
  for (const b of bars) e = a * b.c + (1 - a) * e;
  return e;
}

export function rsiLast(bars: readonly Bar[], period = 14): number | null {
  if (bars.length < period * 3) return null;
  let g = 0;
  let l = 0;
  for (let i = 1; i <= period; i++) {
    const d = (bars[i] as Bar).c - (bars[i - 1] as Bar).c;
    if (d > 0) g += d;
    else l -= d;
  }
  g /= period;
  l /= period;
  for (let i = period + 1; i < bars.length; i++) {
    const d = (bars[i] as Bar).c - (bars[i - 1] as Bar).c;
    g = (g * (period - 1) + Math.max(d, 0)) / period;
    l = (l * (period - 1) + Math.max(-d, 0)) / period;
  }
  return g + l === 0 ? 50 : 100 - 100 / (1 + g / Math.max(l, 1e-12));
}

export function atrPct(bars: readonly Bar[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  let s = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const b = bars[i] as Bar;
    const pc = (bars[i - 1] as Bar).c;
    s += Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
  }
  return (s / period / (bars[bars.length - 1] as Bar).c) * 100;
}

export interface TimeframeSummary {
  tf: "1h" | "4h" | "1d";
  close: number;
  ema20: number | null;
  ema50: number | null;
  rsi14: number | null;
  /** MACD histogram (12/26/9) in % of price. */
  macdHistPct: number | null;
  /** Position inside Bollinger(20, 2): 0 = lower band, 1 = upper band. */
  bollingerPos: number | null;
  atrPct: number | null;
  structure: MarketStructure;
}

function macdHistPct(bars: readonly Bar[]): number | null {
  if (bars.length < 60) return null;
  const k = (s: number) => 2 / (s + 1);
  let e12 = (bars[0] as Bar).c;
  let e26 = e12;
  let sig = 0;
  bars.forEach((b, i) => {
    e12 = k(12) * b.c + (1 - k(12)) * e12;
    e26 = k(26) * b.c + (1 - k(26)) * e26;
    const m = e12 - e26;
    sig = i === 0 ? m : k(9) * m + (1 - k(9)) * sig;
  });
  return ((e12 - e26 - sig) / (bars[bars.length - 1] as Bar).c) * 100;
}

function bollingerPos(bars: readonly Bar[]): number | null {
  if (bars.length < 20) return null;
  const w = bars.slice(-20).map((b) => b.c);
  const m = w.reduce((s, x) => s + x, 0) / 20;
  const sd = Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / 20);
  if (sd === 0) return 0.5;
  return ((bars[bars.length - 1] as Bar).c - (m - 2 * sd)) / (4 * sd);
}

export function summarizeTimeframe(tf: TimeframeSummary["tf"], bars: readonly Bar[]): TimeframeSummary | null {
  const last = bars[bars.length - 1];
  if (!last || bars.length < 60) return null;
  return {
    tf,
    close: last.c,
    ema20: emaLast(bars, 20),
    ema50: emaLast(bars, 50),
    rsi14: rsiLast(bars),
    macdHistPct: macdHistPct(bars),
    bollingerPos: bollingerPos(bars),
    atrPct: atrPct(bars),
    structure: marketStructure(bars.slice(-200)),
  };
}

/** Nearest supports/resistances around `price` from several sources (max `perSide` each side). */
export function keyLevels(price: number, src: { h1: readonly Bar[]; h4: readonly Bar[]; d1: readonly Bar[]; m5: readonly Bar[] }, perSide = 3): KeyLevel[] {
  const cands: Array<Omit<KeyLevel, "kind" | "distancePct">> = [];
  const add = (p: number | null | undefined, source: KeyLevel["source"]) => {
    if (p !== null && p !== undefined && Number.isFinite(p) && p > 0) cands.push({ price: p, source });
  };
  for (const p of pivots(src.h1.slice(-168), 3)) add(p.price, "swing_1h");
  for (const p of pivots(src.h4.slice(-180), 3)) add(p.price, "swing_4h");
  for (const p of pivots(src.d1.slice(-365), 3)) add(p.price, "swing_1d");
  add(volumeProfile(src.h1.slice(-168))?.poc, "poc_7d");
  add(vwap(src.m5.slice(-288)), "vwap_24h");
  add(emaLast(src.d1, 50), "ema_1d_50");
  add(emaLast(src.d1, 200), "ema_1d_200");
  const dist = (p: number) => ((p - price) / price) * 100;
  const pick = (side: "above" | "below"): KeyLevel[] => {
    const list = cands
      .filter((c) => (side === "above" ? c.price > price : c.price < price))
      .sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price));
    const out: KeyLevel[] = [];
    for (const c of list) {
      // Merge levels closer than 0.25% to one already chosen (keep the nearer one).
      if (out.some((o) => Math.abs(o.price - c.price) / price < 0.0025)) continue;
      out.push({ ...c, kind: side === "above" ? "resistance" : "support", distancePct: dist(c.price) });
      if (out.length >= perSide) break;
    }
    return out;
  };
  return [...pick("above").reverse(), ...pick("below")];
}
