import { adx, analyzeTf, atr, closedOnly, rsi } from "./indicators";
import { scoreTf } from "./signal";
import type { Candle, Tf } from "./types";

export const TOOL_KEYS = ["htf", "regime", "btc", "flow", "vprofile", "divergence"] as const;
export type ToolKey = (typeof TOOL_KEYS)[number];
export type ToolLabel = "up" | "down" | "flat" | "range" | "trend" | "none" | "bull" | "bear";

export interface ToolInput {
  tf: Tf;
  /** Closed candles up to the evaluation time. */
  candles: readonly Candle[];
  /** Candles of HIGHER_TF[tf] (weekly for 1d), closed before the evaluation time. */
  higher: readonly Candle[] | null;
  /** BTC candles of the same tf, closed before the evaluation time. */
  btc: readonly Candle[] | null;
  isBtc: boolean;
}

export interface ToolReading {
  key: ToolKey;
  /** −1 … 1: bearish … bullish; 0 = no opinion (always 0 for regime). */
  vote: number;
  /** The number behind the reading (trend distance %, ADX, BTC score, taker share, node price, …). */
  value: number;
  label: ToolLabel;
}

export const HIGHER_TF: Record<Tf, Tf | "1w"> = { "15m": "1h", "1h": "4h", "4h": "1d", "1d": "1w" };

/** Tools that passed the historical evaluation, per timeframe. Changed by hand after the user sees tool-report.json. */
export const ACCEPTED_TOOLS: Partial<Record<Tf, readonly ToolKey[]>> = {};

export const REGIME_RANGE_BELOW = 20;
export const REGIME_TREND_ABOVE = 25;
const MIN = 60;
const DAY = 86_400_000;

const clamp = (v: number) => Math.min(1, Math.max(-1, v));

/** Weekly candles from daily ones (weeks start Monday 00:00 UTC); a week is closed only with all 7 closed days. */
export function toWeekly(daily: readonly Candle[]): Candle[] {
  const out: Array<Candle & { days: number }> = [];
  for (const d of daily) {
    const dow = (new Date(d.t).getUTCDay() + 6) % 7;
    const start = Math.floor(d.t / DAY) * DAY - dow * DAY;
    const w = out.at(-1);
    if (w && w.t === start) {
      w.h = Math.max(w.h, d.h);
      w.l = Math.min(w.l, d.l);
      w.c = d.c;
      w.quoteVol += d.quoteVol;
      w.takerBuyQuoteVol = w.takerBuyQuoteVol === null || d.takerBuyQuoteVol === null ? null : w.takerBuyQuoteVol + d.takerBuyQuoteVol;
      w.days += 1;
      w.closed = d.closed && w.days === 7;
    } else {
      out.push({ ...d, t: start, days: 1, closed: false });
    }
  }
  return out.map(({ days: _d, ...w }) => w);
}

function htf(x: ToolInput): ToolReading {
  const c = x.higher ? closedOnly(x.higher) : [];
  const a = c.length >= MIN ? analyzeTf("1d", c) : null;
  if (!a) return { key: "htf", vote: 0, value: 0, label: "none" };
  const value = a.ema50 > 0 ? ((a.last - a.ema50) / a.ema50) * 100 : 0;
  return { key: "htf", vote: a.trend === "up" ? 1 : a.trend === "down" ? -1 : 0, value, label: a.trend };
}

function regime(c: readonly Candle[]): ToolReading {
  const v = adx(c).at(-1);
  if (v === undefined || !Number.isFinite(v)) return { key: "regime", vote: 0, value: 0, label: "none" };
  return { key: "regime", vote: 0, value: v, label: v < REGIME_RANGE_BELOW ? "range" : v > REGIME_TREND_ABOVE ? "trend" : "none" };
}

function btc(x: ToolInput): ToolReading {
  const c = !x.isBtc && x.btc ? closedOnly(x.btc) : [];
  const a = c.length >= MIN ? analyzeTf(x.tf, c) : null;
  if (!a) return { key: "btc", vote: 0, value: 0, label: "none" };
  const s = scoreTf(a, null);
  return { key: "btc", vote: s.score / 100, value: s.score, label: s.direction === "LONG" ? "bull" : s.direction === "SHORT" ? "bear" : "flat" };
}

/** Taker-buy share of quote volume; NaN when any candle lacks taker volume (OKX fallback). */
const share = (c: readonly Candle[]) => {
  if (c.some((x) => x.takerBuyQuoteVol === null)) return NaN;
  const q = c.reduce((s, x) => s + x.quoteVol, 0);
  return q > 0 ? c.reduce((s, x) => s + (x.takerBuyQuoteVol as number), 0) / q : NaN;
};

function flow(c: readonly Candle[]): ToolReading {
  const now = share(c.slice(-12));
  const mean = share(c.slice(-120));
  if (c.length < MIN || !Number.isFinite(now) || !Number.isFinite(mean)) return { key: "flow", vote: 0, value: 0, label: "none" };
  const vote = clamp((now - mean) / 0.05);
  return { key: "flow", vote, value: now, label: vote > 0.2 ? "bull" : vote < -0.2 ? "bear" : "flat" };
}

const BINS = 24;
function vprofile(c: readonly Candle[]): ToolReading {
  const none: ToolReading = { key: "vprofile", vote: 0, value: 0, label: "none" };
  const w = c.slice(-120);
  const a = atr(c).at(-1);
  const last = w.at(-1);
  if (w.length < MIN || !last || a === undefined || !(a > 0)) return none;
  const lo = Math.min(...w.map((x) => x.l));
  const hi = Math.max(...w.map((x) => x.h));
  if (!(hi > lo)) return none;
  const width = (hi - lo) / BINS;
  const vol = new Array<number>(BINS).fill(0);
  for (const x of w) {
    const tp = (x.h + x.l + x.c) / 3;
    const k = Math.min(BINS - 1, Math.floor((tp - lo) / width));
    vol[k] = (vol[k] as number) + x.quoteVol;
  }
  const mean = vol.reduce((s, v) => s + v, 0) / BINS;
  let best: { d: number; center: number } | null = null;
  vol.forEach((v, i) => {
    if (v < 1.5 * mean) return;
    const center = lo + (i + 0.5) * width;
    const d = last.c - center;
    if (Math.abs(d) <= 0.5 * a && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, center };
  });
  const b = best as { d: number; center: number } | null;
  if (!b) return none;
  return b.d >= 0 ? { key: "vprofile", vote: 0.5, value: b.center, label: "bull" } : { key: "vprofile", vote: -0.5, value: b.center, label: "bear" };
}

const SPAN = 3;
function pivots(c: readonly Candle[], from: number, high: boolean): number[] {
  const out: number[] = [];
  for (let i = Math.max(from, SPAN); i < c.length - SPAN; i++) {
    const v = high ? (c[i] as Candle).h : (c[i] as Candle).l;
    let ok = true;
    for (let j = i - SPAN; j <= i + SPAN && ok; j++) {
      if (j === i) continue;
      const y = high ? (c[j] as Candle).h : (c[j] as Candle).l;
      if (high ? y >= v : y <= v) ok = false;
    }
    if (ok) out.push(i);
  }
  return out;
}

function divergence(c: readonly Candle[]): ToolReading {
  const none: ToolReading = { key: "divergence", vote: 0, value: 0, label: "none" };
  if (c.length < MIN) return none;
  const r = rsi(c.map((x) => x.c));
  const from = c.length - 60;
  const recent = c.length - 1 - 15;
  const pick = (high: boolean): { at: number; vote: number } | null => {
    const p = pivots(c, from, high);
    const i2 = p.at(-1);
    const i1 = p.at(-2);
    if (i1 === undefined || i2 === undefined || i2 < recent) return null;
    const a = c[i1] as Candle;
    const b = c[i2] as Candle;
    const r1 = r[i1] as number;
    const r2 = r[i2] as number;
    if (!Number.isFinite(r1) || !Number.isFinite(r2)) return null;
    if (high && b.h > a.h && r2 < r1) return { at: i2, vote: -1 };
    if (!high && b.l < a.l && r2 > r1) return { at: i2, vote: 1 };
    return null;
  };
  const bear = pick(true);
  const bull = pick(false);
  const hit = bear && bull ? (bear.at >= bull.at ? bear : bull) : (bear ?? bull);
  if (!hit) return none;
  return { key: "divergence", vote: hit.vote, value: r[hit.at] as number, label: hit.vote > 0 ? "bull" : "bear" };
}

/** All six tools for one evaluation point, in TOOL_KEYS order. */
export function readTools(x: ToolInput): ToolReading[] {
  const c = closedOnly(x.candles);
  return [htf(x), regime(c), btc(x), flow(c), vprofile(c), divergence(c)];
}
