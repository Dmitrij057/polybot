import { clamp, median } from "../utils/math.js";
import type { CryptoConfig, FactorId } from "./config.js";
import type { AssetMarketData, Candle, CandleInterval, FactorResult, FundingPoint, OiPoint, Timeframe, Vote } from "./types.js";

/* ------------------------------------------------------------------ */
/* Basic statistics                                                    */
/* ------------------------------------------------------------------ */

export function stdev(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  const m = values.reduce((s, v) => s + v, 0) / values.length;
  const v = values.reduce((s, x) => s + (x - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(v);
}

/** Median absolute deviation (raw, not scaled). */
export function mad(values: readonly number[]): number | null {
  const m = median(values);
  if (m === null) return null;
  return median(values.map((v) => Math.abs(v - m)));
}

export function zScore(value: number, sample: readonly number[]): number | null {
  const sd = stdev(sample);
  if (sd === null || sd === 0) return null;
  const m = sample.reduce((s, v) => s + v, 0) / sample.length;
  return (value - m) / sd;
}

/* ------------------------------------------------------------------ */
/* Timeframes and candle windows                                       */
/* ------------------------------------------------------------------ */

export interface TimeframeSpec {
  tf: Timeframe;
  ms: number;
  interval: CandleInterval;
  intervalMs: number;
  /** Candles per evaluation window. */
  window: number;
}

export const TIMEFRAMES: Record<Timeframe, TimeframeSpec> = {
  "1h": { tf: "1h", ms: 3_600_000, interval: "5m", intervalMs: 300_000, window: 12 },
  "4h": { tf: "4h", ms: 4 * 3_600_000, interval: "1h", intervalMs: 3_600_000, window: 4 },
};

/** Drops the still-forming candle: only candles whose close time has passed are used. */
export function closedCandles(candles: readonly Candle[], nowMs: number): Candle[] {
  return candles.filter((c) => c.closeTime < nowMs);
}

export function isStale(candles: readonly Candle[], intervalMs: number, nowMs: number, staleMult: number): boolean {
  const last = candles[candles.length - 1];
  return !last || nowMs - last.closeTime > staleMult * intervalMs;
}

export interface WindowStat {
  ret: number; // fraction
  volume: number;
  takerBuyShare: number | null;
  endTime: number;
}

/** Splits closed candles into non-overlapping windows counted from the end (latest window last). */
export function windows(candles: readonly Candle[], size: number): WindowStat[] {
  const out: WindowStat[] = [];
  for (let end = candles.length; end - size >= 0; end -= size) {
    const chunk = candles.slice(end - size, end);
    const first = chunk[0] as Candle;
    const last = chunk[chunk.length - 1] as Candle;
    const volume = chunk.reduce((s, c) => s + c.volume, 0);
    const hasTaker = chunk.every((c) => c.takerBuyVolume !== null);
    const taker = hasTaker ? chunk.reduce((s, c) => s + (c.takerBuyVolume ?? 0), 0) : null;
    out.push({
      ret: first.open > 0 ? last.close / first.open - 1 : 0,
      volume,
      takerBuyShare: taker !== null && volume > 0 ? taker / volume : null,
      endTime: last.closeTime,
    });
  }
  return out.reverse();
}

/* ------------------------------------------------------------------ */
/* Factors                                                             */
/* ------------------------------------------------------------------ */

const MIN_HISTORY_WINDOWS = 20;

function base(id: FactorId, threshold: number, source: string | null): FactorResult {
  return { id, available: false, triggered: false, direction: 0, strength: 0, value: null, threshold, metrics: {}, note: null, source };
}

/** 0.5 at the threshold, 1 at capMult × threshold, linear in between. */
export function strengthOf(magnitude: number, threshold: number, capMult: number): number {
  if (!(threshold > 0) || magnitude < threshold) return 0;
  return 0.5 + 0.5 * clamp((magnitude - threshold) / (threshold * (capMult - 1)));
}

const sign = (v: number): Vote => (v > 0 ? 1 : v < 0 ? -1 : 0);

export interface WindowContext {
  current: WindowStat;
  history: WindowStat[];
  source: string;
  /** σ of historical window returns. */
  sigma: number | null;
}

export function windowContext(candles: readonly Candle[], spec: TimeframeSpec, source: string): WindowContext | null {
  const ws = windows(candles, spec.window);
  const current = ws[ws.length - 1];
  if (!current) return null;
  const history = ws.slice(0, -1);
  return { current, history, source, sigma: stdev(history.map((w) => w.ret)) };
}

export function priceMoveFactor(ctx: WindowContext | null, cfg: CryptoConfig): FactorResult {
  const f = base("PRICE_MOVE", cfg.CRYPTO_PRICE_Z, ctx?.source ?? null);
  if (!ctx || ctx.history.length < MIN_HISTORY_WINDOWS || !ctx.sigma) return { ...f, note: "no_data" };
  const z = ctx.current.ret / ctx.sigma;
  const strength = strengthOf(Math.abs(z), cfg.CRYPTO_PRICE_Z, cfg.CRYPTO_FACTOR_CAP_MULT);
  return {
    ...f,
    available: true,
    triggered: strength > 0,
    direction: strength > 0 ? sign(ctx.current.ret) : 0,
    strength,
    value: z,
    metrics: { returnPct: ctx.current.ret, sigmaPct: ctx.sigma, z, samples: ctx.history.length },
  };
}

export function volumeSpikeFactor(ctx: WindowContext | null, cfg: CryptoConfig): FactorResult {
  const f = base("VOLUME_SPIKE", cfg.CRYPTO_VOLUME_RATIO, ctx?.source ?? null);
  if (!ctx || ctx.history.length < MIN_HISTORY_WINDOWS) return { ...f, note: "no_data" };
  const vols = ctx.history.map((w) => w.volume).filter((v) => v > 0);
  const med = median(vols);
  if (!med) return { ...f, note: "no_data" };
  const ratio = ctx.current.volume / med;
  // Robust z on log volume: tells how unusual the ratio is for this asset.
  const logs = vols.map((v) => Math.log(v));
  const logMed = median(logs) ?? 0;
  const logMad = mad(logs);
  const robustZ = logMad && logMad > 0 && ctx.current.volume > 0 ? (Math.log(ctx.current.volume) - logMed) / (1.4826 * logMad) : null;
  const strength = strengthOf(ratio, cfg.CRYPTO_VOLUME_RATIO, cfg.CRYPTO_FACTOR_CAP_MULT);
  // Volume has no direction of its own: it amplifies the directional factors.
  return { ...f, available: true, triggered: strength > 0, direction: 0, strength, value: ratio, metrics: { ratio, volume: ctx.current.volume, medianVolume: med, robustZ, samples: vols.length } };
}

export function takerImbalanceFactor(ctx: WindowContext | null, cfg: CryptoConfig): FactorResult {
  const f = base("TAKER_IMBALANCE", cfg.CRYPTO_TAKER_IMBALANCE, ctx?.source ?? null);
  const share = ctx?.current.takerBuyShare ?? null;
  if (!ctx || share === null) return { ...f, note: "no_data" };
  const dev = share - 0.5;
  const strength = strengthOf(Math.abs(dev), cfg.CRYPTO_TAKER_IMBALANCE, cfg.CRYPTO_FACTOR_CAP_MULT);
  const hist = ctx.history.map((w) => w.takerBuyShare).filter((v): v is number => v !== null);
  return {
    ...f,
    available: true,
    triggered: strength > 0,
    direction: strength > 0 ? sign(dev) : 0,
    strength,
    value: share,
    metrics: { takerBuyShare: share, deviation: dev, z: hist.length >= MIN_HISTORY_WINDOWS ? zScore(share, hist) : null },
  };
}

/** OI at (or just before) `ts`; null when no point is close enough. */
export function oiAt(points: readonly OiPoint[], ts: number, toleranceMs: number): OiPoint | null {
  let best: OiPoint | null = null;
  for (const p of points) {
    if (p.ts <= ts + toleranceMs && Math.abs(p.ts - ts) <= toleranceMs && (!best || Math.abs(p.ts - ts) < Math.abs(best.ts - ts))) best = p;
  }
  return best;
}

export function oiChange(points: readonly OiPoint[], periodMs: number, nowMs: number, toleranceMs: number): { change: number; from: OiPoint; to: OiPoint } | null {
  const sorted = [...points].sort((a, b) => a.ts - b.ts);
  const to = sorted[sorted.length - 1];
  if (!to || nowMs - to.ts > toleranceMs * 2) return null;
  const from = oiAt(sorted, to.ts - periodMs, toleranceMs);
  if (!from || from.oi <= 0 || from === to) return null;
  return { change: to.oi / from.oi - 1, from, to };
}

/**
 * Open-interest change with the classic price/OI reading:
 * price ↑ + OI ↑ → new longs (bullish); price ↓ + OI ↑ → new shorts (bearish);
 * OI ↓ → positions closing: follows the price but at half strength.
 */
export function oiChangeFactor(points: Sourcedish<OiPoint[]> | null, spec: TimeframeSpec, windowReturn: number | null, priceSigma: number | null, nowMs: number, cfg: CryptoConfig): FactorResult {
  const thr = spec.tf === "1h" ? cfg.CRYPTO_OI_CHANGE_1H : cfg.CRYPTO_OI_CHANGE_4H;
  const f = base("OI_CHANGE", thr, points?.source ?? null);
  if (!points) return { ...f, note: "no_data" };
  // Scheduled GitHub Actions runs drift by several minutes: accept the snapshot closest to one period back within ±¼ period.
  const tol = Math.max(5 * 60_000, spec.ms / 4);
  const ch = oiChange(points.value, spec.ms, nowMs, tol);
  if (!ch) return { ...f, note: "no_data" };
  let strength = strengthOf(Math.abs(ch.change), thr, cfg.CRYPTO_FACTOR_CAP_MULT);
  // A price move under a quarter of a typical window move gives no reading of who is in control.
  const minMove = priceSigma ? priceSigma * 0.25 : 0.001;
  const priceDir: Vote = windowReturn !== null && Math.abs(windowReturn) >= minMove ? sign(windowReturn) : 0;
  let direction: Vote = 0;
  let note: string | null = null;
  if (strength > 0) {
    if (ch.change > 0) {
      direction = priceDir;
      note = priceDir === 1 ? "new_longs" : priceDir === -1 ? "new_shorts" : "flat_price";
    } else {
      direction = priceDir;
      strength *= 0.5;
      note = priceDir === 1 ? "short_covering" : priceDir === -1 ? "long_liquidation" : "deleveraging";
    }
  }
  return {
    ...f,
    available: true,
    triggered: strength > 0,
    direction,
    strength,
    value: ch.change,
    note,
    metrics: { changePct: ch.change, oiNow: ch.to.oi, oiBefore: ch.from.oi, fromTs: ch.from.ts, toTs: ch.to.ts },
  };
}

/**
 * Extreme funding is read contrarian: very positive → longs are crowded and pay
 * (bearish pressure); very negative → shorts are crowded (squeeze risk, bullish).
 */
export function fundingFactor(current: Sourcedish<number | null> | null, history: readonly FundingPoint[] | null, cfg: CryptoConfig): FactorResult {
  const f = base("FUNDING_EXTREME", cfg.CRYPTO_FUNDING_HIGH, current?.source ?? null);
  const rate = current?.value ?? null;
  if (rate === null) return { ...f, note: "no_data" };
  const hist = (history ?? []).map((p) => p.rate8h);
  const z = hist.length >= 30 ? zScore(rate, hist) : null;
  let strength = 0;
  let threshold = cfg.CRYPTO_FUNDING_HIGH;
  if (rate >= cfg.CRYPTO_FUNDING_HIGH) strength = strengthOf(rate, cfg.CRYPTO_FUNDING_HIGH, cfg.CRYPTO_FACTOR_CAP_MULT);
  else if (rate <= cfg.CRYPTO_FUNDING_LOW) {
    threshold = cfg.CRYPTO_FUNDING_LOW;
    strength = strengthOf(-rate, -cfg.CRYPTO_FUNDING_LOW, cfg.CRYPTO_FACTOR_CAP_MULT);
  } else if (z !== null && Math.abs(rate) >= cfg.CRYPTO_FUNDING_Z_MIN_ABS) {
    // Unusual for this asset even if below the absolute thresholds.
    strength = strengthOf(Math.abs(z), cfg.CRYPTO_FUNDING_Z, cfg.CRYPTO_FACTOR_CAP_MULT) * 0.8;
  }
  return {
    ...f,
    threshold,
    available: true,
    triggered: strength > 0,
    direction: strength > 0 ? (rate > 0 ? -1 : 1) : 0,
    strength,
    value: rate,
    note: strength > 0 ? (rate > 0 ? "crowded_longs" : "crowded_shorts") : null,
    metrics: { rate8h: rate, z, samples: hist.length, avg: hist.length ? hist.reduce((s, v) => s + v, 0) / hist.length : null },
  };
}

interface Sourcedish<T> {
  value: T;
  source: string;
}

/* ------------------------------------------------------------------ */
/* Evaluation of one asset × timeframe                                 */
/* ------------------------------------------------------------------ */

export interface Evaluation {
  asset: string;
  timeframe: Timeframe;
  stale: boolean;
  price: number | null;
  priceSource: string | null;
  windowEnd: number | null;
  windowReturn: number | null;
  windowSigma: number | null;
  factors: FactorResult[];
}

export function evaluateAsset(data: AssetMarketData, tf: Timeframe, nowMs: number, cfg: CryptoConfig): Evaluation {
  const spec = TIMEFRAMES[tf];
  const src = data.candles[spec.interval] ?? null;
  const candles = src ? closedCandles(src.value, nowMs) : [];
  const stale = !src || isStale(candles, spec.intervalMs, nowMs, cfg.CRYPTO_STALE_MULT);
  const ctx = !stale && src ? windowContext(candles, spec, src.source) : null;
  const deriv = data.derivatives;
  const last = candles[candles.length - 1];
  const price = deriv?.value.markPrice ?? last?.close ?? null;
  const fundingCurrent = deriv ? { value: deriv.value.fundingRate8h, source: deriv.source } : null;
  const fundingHist = data.fundingHistory && deriv && data.fundingHistory.source === deriv.source ? data.fundingHistory.value : null;
  const factors = [
    priceMoveFactor(ctx, cfg),
    volumeSpikeFactor(ctx, cfg),
    oiChangeFactor(data.oiHistory, spec, ctx?.current.ret ?? null, ctx?.sigma ?? null, nowMs, cfg),
    fundingFactor(fundingCurrent, fundingHist, cfg),
    takerImbalanceFactor(ctx, cfg),
  ];
  if (stale) for (const f of factors) if (f.id !== "FUNDING_EXTREME" && f.id !== "OI_CHANGE") f.note = src ? "stale" : "no_data";
  return {
    asset: data.asset,
    timeframe: tf,
    stale,
    price,
    priceSource: deriv?.value.markPrice != null ? deriv.source : (src?.source ?? null),
    windowEnd: ctx?.current.endTime ?? null,
    windowReturn: ctx?.current.ret ?? null,
    windowSigma: ctx?.sigma ?? null,
    factors,
  };
}
