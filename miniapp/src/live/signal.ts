import type { TfAnalysis } from "./indicators";
import type { ToolKey, ToolReading } from "./tools";
import type { Derivatives, Tf } from "./types";

export type Direction = "LONG" | "SHORT" | "NEUTRAL";
export type Grade = "weak" | "moderate" | "strong";
export type ReasonKey = "trend" | "rsi" | "macd" | "volume" | "bands" | "funding" | "oi" | Exclude<ToolKey, "regime">;

export interface Reason {
  key: ReasonKey;
  /** −1 … 1: bearish … bullish. */
  vote: number;
  weight: number;
  /** The indicator value behind the vote (for the explanation text). */
  value: number;
}

export interface TfSignal {
  tf: Tf;
  /** −100 … 100. */
  score: number;
  direction: Direction;
  strength: number;
  grade: Grade;
  reasons: Reason[];
}

export const NEUTRAL_BELOW = 25;
export const STRONG_ABOVE = 50;
export const FUNDING_HIGH = 0.0005;
export const FUNDING_LOW = -0.0003;
const OI_MOVE_PCT = 3;

const clamp = (v: number, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, v));
const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);

function classify(score: number): Pick<TfSignal, "direction" | "strength" | "grade"> {
  const a = Math.abs(score);
  return {
    direction: a < NEUTRAL_BELOW ? "NEUTRAL" : score > 0 ? "LONG" : "SHORT",
    strength: a,
    grade: a > STRONG_ABOVE ? "strong" : a >= NEUTRAL_BELOW ? "moderate" : "weak",
  };
}

export interface ToolsArg {
  readings: readonly ToolReading[];
  accepted: readonly ToolKey[];
}

const TOOL_WEIGHT = 10;
const REGIME_SCALE: Record<"range" | "trend", Partial<Record<ReasonKey, number>>> = {
  range: { trend: 0.5, macd: 0.5, rsi: 1.5, bands: 1.5 },
  trend: { trend: 1.5, macd: 1.5, rsi: 0.5, bands: 0.5 },
};

/** Rule-based, explainable score of one timeframe: weighted votes of trend, momentum, volume, bands, derivatives and accepted tools. */
export function scoreTf(a: TfAnalysis, d: Derivatives | null, tools?: ToolsArg): TfSignal {
  const reasons: Reason[] = [];
  const add = (key: ReasonKey, weight: number, vote: number, value: number) => reasons.push({ key, weight, vote: clamp(vote), value });

  add("trend", 30, a.trend === "up" ? 1 : a.trend === "down" ? -1 : sign(a.last - a.ema50) * 0.5, a.ema50 > 0 ? ((a.last - a.ema50) / a.ema50) * 100 : 0);
  add("rsi", 12.5, a.rsi >= 70 ? -0.5 : a.rsi <= 30 ? 0.5 : (a.rsi - 50) / 20, a.rsi);
  add("macd", 12.5, sign(a.macdHist) * (Math.abs(a.macdHist) > Math.abs(a.macdHistPrev) ? 1 : 0.5), a.macdHist);
  if (a.volRatio !== null) add("volume", 15, a.volRatio > 1 ? a.lastBodySign * Math.min(1, (a.volRatio - 1) / 1.5) : 0, a.volRatio);
  add("bands", 10, a.bbPos >= 0.95 ? -0.5 : a.bbPos <= 0.05 ? 0.5 : 0, a.bbPos);
  if (d?.funding8h !== null && d?.funding8h !== undefined) add("funding", 10, d.funding8h >= FUNDING_HIGH ? -1 : d.funding8h <= FUNDING_LOW ? 1 : 0, d.funding8h);
  if (d?.oiChange24hPct !== null && d?.oiChange24hPct !== undefined && a.change24hPct !== null) {
    const o = d.oiChange24hPct;
    add("oi", 10, o > OI_MOVE_PCT ? 0.5 * sign(a.change24hPct) : o < -OI_MOVE_PCT ? -0.25 * sign(a.change24hPct) : 0, o);
  }

  if (tools) {
    for (const t of tools.readings) {
      if (!tools.accepted.includes(t.key)) continue;
      if (t.key === "regime") {
        const scale = t.label === "range" || t.label === "trend" ? REGIME_SCALE[t.label] : null;
        if (scale) for (const r of reasons) r.vote = clamp(r.vote * (scale[r.key] ?? 1));
      } else {
        add(t.key, TOOL_WEIGHT, t.vote, t.value);
      }
    }
  }

  const wsum = reasons.reduce((s, r) => s + r.weight, 0);
  const score = Math.round((100 * reasons.reduce((s, r) => s + r.weight * r.vote, 0)) / wsum) || 0;
  return { tf: a.tf, score, ...classify(score), reasons };
}

/** Up to three reasons with the largest weighted vote that agree with the signal's direction (any side when neutral). */
export function topReasons(s: TfSignal): Reason[] {
  const want = s.direction === "LONG" ? 1 : s.direction === "SHORT" ? -1 : 0;
  return s.reasons
    .filter((r) => r.vote !== 0 && (want === 0 || sign(r.vote) === want))
    .sort((x, y) => Math.abs(y.weight * y.vote) - Math.abs(x.weight * x.vote))
    .slice(0, 3);
}

const HEADLINE_WEIGHTS: Partial<Record<Tf, number>> = { "15m": 0.2, "1h": 0.35, "4h": 0.45 };

/** One verdict across 15m/1h/4h, with the three reasons (from 1h, else 4h, else 15m) that support it most. */
export function headline(signals: Partial<Record<Tf, TfSignal>>): TfSignal & { topReasons: Reason[] } {
  let num = 0;
  let den = 0;
  for (const [tf, w] of Object.entries(HEADLINE_WEIGHTS) as Array<[Tf, number]>) {
    const s = signals[tf];
    if (!s) continue;
    num += w * s.score;
    den += w;
  }
  const score = den > 0 ? Math.round(num / den) || 0 : 0;
  const cls = classify(score);
  const base = signals["1h"] ?? signals["4h"] ?? signals["15m"];
  const merged: TfSignal = { tf: base?.tf ?? "1h", score, ...cls, reasons: base?.reasons ?? [] };
  return { ...merged, topReasons: topReasons(merged) };
}
