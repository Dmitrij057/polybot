import { describe, expect, it } from "vitest";
import { COINS, coinById } from "./coins";

describe("COINS", () => {
  it("has the 20 coins in the fixed order", () => {
    expect(COINS.map((c) => c.id)).toEqual(["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "TRX", "SUI", "DOT", "LTC", "BCH", "NEAR", "APT", "ARB", "OP", "PEPE", "WIF"]);
  });
  it("maps venue symbols", () => {
    expect(coinById("BTC")).toEqual({ id: "BTC", binance: "BTCUSDT", okxSwap: "BTC-USDT-SWAP", okxSpot: "BTC-USDT", hl: "BTC", hlScale: 1 });
    expect(coinById("PEPE")).toMatchObject({ hl: "kPEPE", hlScale: 1000 });
    expect(coinById("TON")).toBeUndefined();
  });
});
