import { toNumber } from "../../utils/json.js";
import type { HttpClient } from "../../utils/http.js";
import type { Candle, CandleInterval, DerivativesSnapshot, FundingPoint, OiPoint } from "../types.js";
import type { CandleSource, DerivativesSource } from "./source.js";

/**
 * Binance public market data (no API key). Endpoints:
 *   USDⓈ-M futures: /fapi/v1/klines, /fapi/v1/premiumIndex, /fapi/v1/fundingRate,
 *                   /fapi/v1/openInterest, /futures/data/openInterestHist
 *   Spot:           /api/v3/klines (api.binance.com or the data-api.binance.vision mirror)
 * Binance answers HTTP 451 from restricted locations (incl. US cloud IPs); the
 * caller falls back to the next source in that case.
 */

export const symbolOf = (asset: string): string => `${asset.toUpperCase()}USDT`;

export function parseBinanceKlines(raw: unknown): Candle[] {
  if (!Array.isArray(raw)) throw new Error("klines: unexpected response shape");
  const out: Candle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 7) continue;
    const openTime = toNumber(row[0]);
    const open = toNumber(row[1]);
    const high = toNumber(row[2]);
    const low = toNumber(row[3]);
    const close = toNumber(row[4]);
    const volume = toNumber(row[5]);
    const closeTime = toNumber(row[6]);
    if (openTime === null || open === null || high === null || low === null || close === null || volume === null || closeTime === null) continue;
    if (close <= 0) continue;
    out.push({ openTime, closeTime, open, high, low, close, volume, quoteVolume: toNumber(row[7]), takerBuyVolume: toNumber(row[9]), trades: toNumber(row[8]) });
  }
  return out.sort((a, b) => a.openTime - b.openTime);
}

export class BinanceKlineSource implements CandleSource {
  constructor(
    readonly id: string,
    private readonly http: HttpClient,
    private readonly baseUrl: string,
    private readonly path: string,
    private readonly maxLimit: number,
  ) {}

  async candles(asset: string, interval: CandleInterval, limit: number): Promise<Candle[]> {
    const raw = await this.http.request(this.baseUrl, { path: this.path, query: { symbol: symbolOf(asset), interval, limit: Math.min(limit, this.maxLimit) } });
    return parseBinanceKlines(raw);
  }
}

export const binanceFuturesKlines = (http: HttpClient, url: string) => new BinanceKlineSource("binance-futures", http, url, "/fapi/v1/klines", 1500);
export const binanceSpotKlines = (http: HttpClient, url: string) => new BinanceKlineSource("binance-spot", http, url, "/api/v3/klines", 1000);
export const binanceVisionKlines = (http: HttpClient, url: string) => new BinanceKlineSource("binance-vision", http, url, "/api/v3/klines", 1000);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Infers the funding interval (hours) from consecutive funding timestamps; defaults to 8. */
export function inferFundingIntervalHours(times: readonly number[]): number {
  const diffs: number[] = [];
  for (let i = 1; i < times.length; i++) {
    const d = (times[i] as number) - (times[i - 1] as number);
    if (d > 0) diffs.push(d);
  }
  if (diffs.length === 0) return 8;
  diffs.sort((a, b) => a - b);
  const med = diffs[Math.floor(diffs.length / 2)] as number;
  const h = Math.round(med / 3_600_000);
  return h >= 1 && h <= 8 ? h : 8;
}

export class BinanceFuturesDerivatives implements DerivativesSource {
  readonly id = "binance-futures";
  /** Funding interval per symbol learned from history (BTC/ETH/SOL: 8h). */
  private readonly intervals = new Map<string, number>();

  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
  ) {}

  async snapshot(asset: string): Promise<DerivativesSnapshot> {
    const symbol = symbolOf(asset);
    const [premium, oi] = await Promise.all([
      this.http.request(this.baseUrl, { path: "/fapi/v1/premiumIndex", query: { symbol } }),
      this.http.request(this.baseUrl, { path: "/fapi/v1/openInterest", query: { symbol } }),
    ]);
    if (!isObj(premium) || !isObj(oi)) throw new Error("premiumIndex/openInterest: unexpected response shape");
    const interval = this.intervals.get(symbol) ?? 8;
    const rate = toNumber(premium.lastFundingRate);
    return {
      ts: toNumber(premium.time) ?? Date.now(),
      markPrice: toNumber(premium.markPrice),
      indexPrice: toNumber(premium.indexPrice),
      fundingRate8h: rate === null ? null : (rate * 8) / interval,
      fundingIntervalHours: interval,
      nextFundingTime: toNumber(premium.nextFundingTime),
      openInterest: toNumber(oi.openInterest),
    };
  }

  async fundingHistory(asset: string, sinceMs: number): Promise<FundingPoint[]> {
    const symbol = symbolOf(asset);
    const raw = await this.http.request(this.baseUrl, { path: "/fapi/v1/fundingRate", query: { symbol, startTime: sinceMs, limit: 1000 } });
    if (!Array.isArray(raw)) throw new Error("fundingRate: unexpected response shape");
    const rows = raw
      .filter(isObj)
      .map((r) => ({ ts: toNumber(r.fundingTime), rate: toNumber(r.fundingRate) }))
      .filter((r): r is { ts: number; rate: number } => r.ts !== null && r.rate !== null)
      .sort((a, b) => a.ts - b.ts);
    const interval = inferFundingIntervalHours(rows.map((r) => r.ts));
    this.intervals.set(symbol, interval);
    return rows.map((r) => ({ ts: r.ts, rate8h: (r.rate * 8) / interval }));
  }

  async openInterestHistory(asset: string, limit: number): Promise<OiPoint[]> {
    const raw = await this.http.request(this.baseUrl, {
      path: "/futures/data/openInterestHist",
      query: { symbol: symbolOf(asset), period: "5m", limit: Math.min(500, limit) },
    });
    if (!Array.isArray(raw)) throw new Error("openInterestHist: unexpected response shape");
    return raw
      .filter(isObj)
      .map((r) => ({ ts: toNumber(r.timestamp), oi: toNumber(r.sumOpenInterest) }))
      .filter((r): r is OiPoint => r.ts !== null && r.oi !== null && r.oi > 0)
      .sort((a, b) => a.ts - b.ts);
  }
}
