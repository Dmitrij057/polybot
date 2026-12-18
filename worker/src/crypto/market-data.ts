import type { HttpClient } from "../utils/http.js";
import type { CryptoConfig } from "./config.js";
import { TIMEFRAMES } from "./indicators.js";
import { binanceFuturesKlines, binanceSpotKlines, binanceVisionKlines, BinanceFuturesDerivatives } from "./sources/binance.js";
import { HyperliquidCandles, HyperliquidClient, HyperliquidDerivatives } from "./sources/hyperliquid.js";
import { firstAvailable, type CandleSource, type DerivativesSource, type SourceHealth } from "./sources/source.js";
import type { AssetMarketData, CandleInterval, CryptoState, OiPoint, Sourced } from "./types.js";

export interface MarketSources {
  candles: CandleSource[];
  derivatives: DerivativesSource[];
}

/** Builds the source chains in the configured priority order (unknown ids are ignored). */
export function buildMarketSources(http: HttpClient, cfg: CryptoConfig, now: () => number = Date.now): MarketSources {
  const hl = new HyperliquidClient(http, cfg.HYPERLIQUID_API_URL);
  const candleFactories: Record<string, () => CandleSource> = {
    "binance-futures": () => binanceFuturesKlines(http, cfg.BINANCE_FUTURES_URL),
    "binance-spot": () => binanceSpotKlines(http, cfg.BINANCE_SPOT_URL),
    "binance-vision": () => binanceVisionKlines(http, cfg.BINANCE_VISION_URL),
    hyperliquid: () => new HyperliquidCandles(hl, now),
  };
  const derivFactories: Record<string, () => DerivativesSource> = {
    "binance-futures": () => new BinanceFuturesDerivatives(http, cfg.BINANCE_FUTURES_URL),
    hyperliquid: () => new HyperliquidDerivatives(hl, now),
  };
  return {
    candles: cfg.CRYPTO_CANDLE_SOURCES.map((id) => candleFactories[id]?.()).filter((s): s is CandleSource => !!s),
    derivatives: cfg.CRYPTO_DERIVATIVES_SOURCES.map((id) => derivFactories[id]?.()).filter((s): s is DerivativesSource => !!s),
  };
}

const CANDLE_LIMIT: Record<CandleInterval, number> = { "5m": 1000, "1h": 1000 };
const OI_SNAPSHOT_RETENTION_MS = 26 * 3_600_000;

/**
 * Collects everything needed for one asset. Each piece comes from the first
 * source that answers; the derivatives piece (funding, OI) keeps all its parts
 * from the SAME venue so numbers are never mixed between exchanges.
 */
export async function fetchAssetData(asset: string, sources: MarketSources, health: SourceHealth, state: CryptoState, nowMs: number, cfg: CryptoConfig): Promise<AssetMarketData> {
  const errors: string[] = [];
  const data: AssetMarketData = { asset, candles: {}, derivatives: null, fundingHistory: null, oiHistory: null, errors };
  const intervals = [...new Set(cfg.CRYPTO_TIMEFRAMES.map((tf) => TIMEFRAMES[tf as keyof typeof TIMEFRAMES].interval))];
  if (!intervals.includes("1h")) intervals.push("1h"); // 24h overview needs hourly candles

  // Both intervals from the same venue when possible.
  for (const interval of intervals) {
    const got = await firstAvailable(sources.candles, health, (s) => s.candles(asset, interval, CANDLE_LIMIT[interval]).then(nonEmpty), errors, `${asset} ${interval} candles`);
    if (got) data.candles[interval] = { value: got.value, source: got.source, fetchedAt: nowMs };
  }

  const snap = await firstAvailable(sources.derivatives, health, (s) => s.snapshot(asset), errors, `${asset} derivatives`);
  if (snap) {
    data.derivatives = { value: snap.value, source: snap.source, fetchedAt: nowMs };
    const src = sources.derivatives.find((s) => s.id === snap.source) as DerivativesSource;
    try {
      data.fundingHistory = { value: await src.fundingHistory(asset, nowMs - 30 * 86_400_000), source: src.id, fetchedAt: nowMs };
    } catch (err) {
      errors.push(`${asset} funding history via ${src.id}: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`);
    }
    let oiHist: OiPoint[] | null = null;
    try {
      oiHist = await src.openInterestHistory(asset, 300);
    } catch (err) {
      errors.push(`${asset} OI history via ${src.id}: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`);
    }
    const snaps = recordOiSnapshot(state, asset, snap.source, snap.value.openInterest, nowMs);
    if (oiHist && oiHist.length > 0) {
      // Append the live value so the latest point is current, not up to 5 minutes old.
      const live = snap.value.openInterest;
      const series = live !== null && nowMs - (oiHist[oiHist.length - 1]?.ts ?? 0) > 60_000 ? [...oiHist, { ts: nowMs, oi: live }] : oiHist;
      data.oiHistory = { value: series, source: src.id, fetchedAt: nowMs };
    } else if (snaps.length >= 2) {
      data.oiHistory = { value: snaps, source: `${src.id}:snapshots`, fetchedAt: nowMs };
    }
  }
  return data;
}

function nonEmpty<T>(arr: T[]): T[] {
  if (arr.length === 0) throw new Error("empty response");
  return arr;
}

/** Stores the live OI reading; returns this venue's snapshot series (other venues are never mixed in). */
export function recordOiSnapshot(state: CryptoState, asset: string, source: string, oi: number | null, nowMs: number): OiPoint[] {
  const list = (state.oiSnapshots[asset] ?? []).filter((p) => nowMs - p.ts <= OI_SNAPSHOT_RETENTION_MS);
  if (oi !== null && oi > 0) list.push({ ts: nowMs, oi, source });
  state.oiSnapshots[asset] = list;
  return list.filter((p) => p.source === source).map((p) => ({ ts: p.ts, oi: p.oi }));
}

export type { Sourced };
