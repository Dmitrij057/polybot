import { createHash } from "node:crypto";
import type { CryptoConfig, FactorId } from "./config.js";
import { AGAINST_LINE, FACTOR_NAMES, UNAVAILABLE_LINE, explainFactor, summaryLine } from "./explain.js";
import { TIMEFRAMES, type Evaluation } from "./indicators.js";
import type { CandidateRejection, CryptoSignal, Direction, FactorContribution, SignalCandidate, SignalOutcome, SignalStrength } from "./types.js";

/* ------------------------------------------------------------------ */
/* Scoring: evaluation → candidate                                     */
/* ------------------------------------------------------------------ */

export function strengthTier(score: number, cfg: CryptoConfig): SignalStrength {
  if (score >= cfg.CRYPTO_STRONG_SCORE) return "STRONG";
  if (score >= cfg.CRYPTO_MODERATE_SCORE) return "MODERATE";
  return "WEAK";
}

/**
 * Transparent scoring: every triggered factor contributes weight × strength
 * points (strength 0.5 at its threshold, 1 at full). Points of factors that
 * agree with the direction (or are neutral, like volume) add up; points of
 * factors pointing the other way are subtracted at half weight. Max = 100.
 * A signal needs ≥ CRYPTO_MIN_FACTORS triggered factors, at least one that is
 * not the price move itself, a clear direction and a minimum score.
 */
export function buildCandidate(ev: Evaluation, cfg: CryptoConfig): SignalCandidate | CandidateRejection {
  const triggered = ev.factors.filter((f) => f.triggered);
  const reject = (reason: CandidateRejection["reason"]): CandidateRejection => ({ asset: ev.asset, timeframe: ev.timeframe, reason, triggered: triggered.map((f) => f.id) });
  if (ev.price === null || ev.windowEnd === null) return reject(ev.stale ? "stale" : "no_data");
  if (ev.stale) return reject("stale");
  if (triggered.length < cfg.CRYPTO_MIN_FACTORS) return reject("not_enough_factors");
  if (triggered.every((f) => f.id === "PRICE_MOVE")) return reject("price_only");

  const w = (id: FactorId) => cfg.CRYPTO_FACTOR_WEIGHTS[id] ?? 0;
  const pts = (f: (typeof triggered)[number]) => w(f.id) * f.strength;
  let bull = 0;
  let bear = 0;
  let neutral = 0;
  for (const f of triggered) {
    if (f.direction > 0) bull += pts(f);
    else if (f.direction < 0) bear += pts(f);
    else neutral += pts(f);
  }
  if (bull === 0 && bear === 0) return reject("no_direction");
  const dir = bull >= bear ? 1 : -1;
  const winner = Math.max(bull, bear);
  const loser = Math.min(bull, bear);
  if (winner / (bull + bear) < cfg.CRYPTO_MIN_AGREEMENT) return reject("conflict");
  const supporting = triggered.filter((f) => f.direction === dir || f.direction === 0);
  if (supporting.length < cfg.CRYPTO_MIN_FACTORS || supporting.every((f) => f.id === "PRICE_MOVE")) return reject("not_enough_factors");

  const totalWeight = Object.values(cfg.CRYPTO_FACTOR_WEIGHTS).reduce((s, v) => s + v, 0) || 1;
  const raw = winner + neutral - 0.5 * loser;
  const score = Math.max(0, Math.min(100, Math.round((raw / totalWeight) * 100)));
  if (score < cfg.CRYPTO_MIN_SIGNAL_SCORE) return reject("low_score");

  const factors: FactorContribution[] = triggered.map((f) => {
    const role = f.direction === 0 ? "neutral" : f.direction === dir ? "support" : "against";
    const points = (role === "against" ? -0.5 : 1) * (pts(f) / totalWeight) * 100;
    return {
      id: f.id,
      direction: f.direction,
      strength: round(f.strength, 3),
      points: round(points, 1),
      role,
      value: f.value,
      threshold: f.threshold,
      metrics: f.metrics,
      note: f.note,
      source: f.source,
      explanation: explainFactor(f, ev.timeframe),
    };
  });
  const unavailable = ev.factors.filter((f) => !f.available).map((f) => f.id);
  const sources = [...new Set(ev.factors.filter((f) => f.available && f.source).map((f) => f.source as string))];
  return {
    asset: ev.asset,
    timeframe: ev.timeframe,
    direction: dir > 0 ? "BULLISH" : "BEARISH",
    score,
    strength: strengthTier(score, cfg),
    price: ev.price,
    priceSource: ev.priceSource ?? "unknown",
    windowEnd: ev.windowEnd,
    windowSigma: ev.windowSigma,
    factors: factors.sort((a, b) => b.points - a.points),
    unavailableFactors: unavailable,
    sources,
  };
}

export const isCandidate = (c: SignalCandidate | CandidateRejection): c is SignalCandidate => "score" in c;

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/* ------------------------------------------------------------------ */
/* Lifecycle: dedup, confirmation, expiry, invalidation, outcomes       */
/* ------------------------------------------------------------------ */

export const signalKey = (asset: string, tf: string, dir: Direction): string => `${asset}:${tf}:${dir}`;

export function signalId(key: string, windowEnd: number): string {
  return `cs_${createHash("sha1").update(`${key}:${windowEnd}`).digest("hex").slice(0, 16)}`;
}

const HORIZONS: Array<{ horizon: SignalOutcome["horizon"]; ms: number }> = [
  { horizon: "1h", ms: 3_600_000 },
  { horizon: "4h", ms: 4 * 3_600_000 },
  { horizon: "24h", ms: 24 * 3_600_000 },
];

export function createSignal(c: SignalCandidate, nowMs: number, cfg: CryptoConfig): CryptoSignal {
  const tfMs = TIMEFRAMES[c.timeframe].ms;
  const key = signalKey(c.asset, c.timeframe, c.direction);
  const distance = Math.max(cfg.CRYPTO_INVALIDATION_MIN_PCT, (c.windowSigma ?? 0) * cfg.CRYPTO_INVALIDATION_SIGMA);
  const invalidationPrice = c.direction === "BULLISH" ? c.price * (1 - distance) : c.price * (1 + distance);
  const supporting = c.factors.filter((f) => f.role !== "against").length;
  const against = c.factors.filter((f) => f.role === "against").map((f) => FACTOR_NAMES[f.id]);
  const explanation = [summaryLine(c.asset, c.direction, c.timeframe, supporting, c.score), ...c.factors.map((f) => f.explanation)];
  if (against.length) explanation.push(AGAINST_LINE(against));
  if (c.unavailableFactors.length) explanation.push(UNAVAILABLE_LINE(c.unavailableFactors.map((id) => FACTOR_NAMES[id])));
  return {
    id: signalId(key, c.windowEnd),
    key,
    asset: c.asset,
    direction: c.direction,
    timeframe: c.timeframe,
    detectedAt: nowMs,
    detectedPrice: c.price,
    priceSource: c.priceSource,
    windowEnd: c.windowEnd,
    factors: c.factors,
    unavailableFactors: c.unavailableFactors,
    score: c.score,
    strength: c.strength,
    explanation,
    status: "ACTIVE",
    statusReason: null,
    validUntil: nowMs + cfg.CRYPTO_SIGNAL_VALIDITY_MULT * tfMs,
    endedAt: null,
    lastConfirmedAt: nowMs,
    confirmations: 1,
    invalidationPrice,
    outcomes: HORIZONS.map((h) => ({ horizon: h.horizon, price: null, measuredAt: null, changePct: null, missed: false })),
    sources: c.sources,
  };
}

export interface ReconcileResult {
  signals: CryptoSignal[];
  created: CryptoSignal[];
  confirmed: string[];
  ended: string[];
  suppressed: Array<{ key: string; reason: "cooldown" | "same_window" }>;
}

/**
 * Pure state transition for one run. Guarantees: at most one ACTIVE signal per
 * asset/timeframe/direction; the same candle window never creates two signals;
 * an ended signal mutes its key for the cooldown; an opposite signal on the
 * same asset/timeframe invalidates the active one.
 */
export function reconcileSignals(
  existing: readonly CryptoSignal[],
  candidates: readonly SignalCandidate[],
  prices: Readonly<Record<string, number | null>>,
  nowMs: number,
  cfg: CryptoConfig,
): ReconcileResult {
  const signals = existing.map((s) => ({ ...s, outcomes: s.outcomes.map((o) => ({ ...o })) }));
  const created: CryptoSignal[] = [];
  const confirmed: string[] = [];
  const ended: string[] = [];
  const suppressed: ReconcileResult["suppressed"] = [];
  const end = (s: CryptoSignal, status: "EXPIRED" | "INVALIDATED", reason: string, at: number) => {
    s.status = status;
    s.statusReason = reason;
    s.endedAt = at;
    ended.push(s.id);
  };

  // 1. Expiry and price invalidation of active signals.
  for (const s of signals) {
    if (s.status !== "ACTIVE") continue;
    const price = prices[s.asset] ?? null;
    if (price !== null && (s.direction === "BULLISH" ? price <= s.invalidationPrice : price >= s.invalidationPrice)) end(s, "INVALIDATED", "price_against", nowMs);
    else if (nowMs > s.validUntil) end(s, "EXPIRED", "time", s.validUntil);
  }

  // 2. Candidates.
  for (const c of candidates) {
    const tfMs = TIMEFRAMES[c.timeframe].ms;
    const key = signalKey(c.asset, c.timeframe, c.direction);
    const active = signals.find((s) => s.status === "ACTIVE" && s.key === key);
    if (active) {
      active.lastConfirmedAt = nowMs;
      active.confirmations += 1;
      active.validUntil = Math.min(active.detectedAt + cfg.CRYPTO_SIGNAL_MAX_LIFETIME_MULT * tfMs, nowMs + cfg.CRYPTO_SIGNAL_VALIDITY_MULT * tfMs);
      confirmed.push(active.id);
      continue;
    }
    const sameKey = signals.filter((s) => s.key === key);
    if (sameKey.some((s) => s.windowEnd === c.windowEnd)) {
      suppressed.push({ key, reason: "same_window" });
      continue;
    }
    const lastEnd = Math.max(0, ...sameKey.map((s) => s.endedAt ?? 0));
    if (lastEnd > 0 && nowMs - lastEnd < cfg.CRYPTO_SIGNAL_COOLDOWN_MULT * tfMs) {
      suppressed.push({ key, reason: "cooldown" });
      continue;
    }
    const opposite = signals.find((s) => s.status === "ACTIVE" && s.asset === c.asset && s.timeframe === c.timeframe && s.direction !== c.direction);
    if (opposite) end(opposite, "INVALIDATED", "opposite_signal", nowMs);
    const sig = createSignal(c, nowMs, cfg);
    signals.push(sig);
    created.push(sig);
  }

  // 3. Outcomes: price after 1h/4h/24h, measured by the first run after the horizon.
  for (const s of signals) {
    const price = prices[s.asset] ?? null;
    for (const o of s.outcomes) {
      if (o.measuredAt !== null || o.missed) continue;
      const h = HORIZONS.find((x) => x.horizon === o.horizon);
      if (!h) continue;
      const due = s.detectedAt + h.ms;
      if (nowMs < due) continue;
      const tolerance = Math.max(30 * 60_000, h.ms * 0.25);
      if (nowMs > due + tolerance || price === null) {
        if (nowMs > due + tolerance) o.missed = true;
        continue;
      }
      const raw = price / s.detectedPrice - 1;
      o.price = price;
      o.measuredAt = nowMs;
      o.changePct = s.direction === "BULLISH" ? raw : -raw;
    }
  }

  const trimmed = signals
    .sort((a, b) => b.detectedAt - a.detectedAt)
    .filter((s, i) => s.status === "ACTIVE" || i < cfg.CRYPTO_MAX_SIGNALS);
  return { signals: trimmed, created, confirmed, ended, suppressed };
}
