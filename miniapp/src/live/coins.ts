export interface Coin {
  id: string;
  binance: string;
  okxSwap: string;
  okxSpot: string;
  /** Hyperliquid perp name. */
  hl: string;
  /** Hyperliquid quotes some memecoins per 1000 units (kPEPE): divide its prices by this. */
  hlScale: number;
}

const IDS = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "TRX", "SUI", "DOT", "LTC", "BCH", "NEAR", "APT", "ARB", "OP", "PEPE", "WIF"] as const;
const HL_THOUSANDS = new Set(["PEPE"]);

/** Coins of the live terminal. All verified on binance.vision spot, OKX USDT swap and Hyperliquid (2026-12-21). */
export const COINS: readonly Coin[] = IDS.map((id) => ({
  id,
  binance: `${id}USDT`,
  okxSwap: `${id}-USDT-SWAP`,
  okxSpot: `${id}-USDT`,
  hl: HL_THOUSANDS.has(id) ? `k${id}` : id,
  hlScale: HL_THOUSANDS.has(id) ? 1000 : 1,
}));

const BY_ID = new Map(COINS.map((c) => [c.id, c]));
export const coinById = (id: string): Coin | undefined => BY_ID.get(id);
