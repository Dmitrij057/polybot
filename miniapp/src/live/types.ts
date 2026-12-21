export type Tf = "15m" | "1h" | "4h" | "1d";
export const TFS: readonly Tf[] = ["15m", "1h", "4h", "1d"];
export const TF_MS: Record<Tf, number> = { "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };

export interface Candle {
  /** Open time, ms. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  quoteVol: number;
  takerBuyQuoteVol: number | null;
  closed: boolean;
}

export interface Ticker {
  coin: string;
  price: number;
  change24hPct: number;
  quoteVol24h: number;
}

export type SourceId = "binance" | "okx" | "hyperliquid";

export interface Sourced<T> {
  value: T;
  source: SourceId;
  fetchedAt: number;
}

export interface Derivatives {
  /** OKX funding normalised to 8 hours (fraction). */
  funding8h: number | null;
  nextFundingTime: number | null;
  /** Hyperliquid funding normalised to 8 hours (fraction). */
  hlFunding8h: number | null;
  oiUsd: number | null;
  oiChange24hPct: number | null;
  /** OKX long/short account ratio (from the worker's file, hours old at most 12). */
  longShortRatio: number | null;
  longShortAt: number | null;
  fetchedAt: number;
  errors: string[];
}
