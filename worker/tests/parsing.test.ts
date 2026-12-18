import { describe, expect, it } from "vitest";
import { mergeFills, normalizeMarket, normalizeTrade, summarizeBook, tradeKey } from "../src/polymarket.js";
import { normalizeAddress, sameAddress } from "../src/utils/address.js";
import { parseJsonArrayField, parseNumberArray, parseStringArray } from "../src/utils/json.js";
import { classifyMarket } from "../src/utils/category.js";
import { NOW_SEC, rawMarket, rawTrade, TOKEN_NO, TOKEN_YES, W } from "./fixtures/mocks.js";

describe("Gamma JSON-in-string fields", () => {
  it("parses JSON encoded strings", () => {
    expect(parseStringArray('["Yes", "No"]')).toEqual(["Yes", "No"]);
    expect(parseNumberArray('["0.64", "0.36"]')).toEqual([0.64, 0.36]);
    expect(parseStringArray('["123", "456"]')).toEqual(["123", "456"]);
  });

  it("accepts ready arrays and null", () => {
    expect(parseStringArray(["Yes", "No"])).toEqual(["Yes", "No"]);
    expect(parseNumberArray([0.1, "0.9"])).toEqual([0.1, 0.9]);
    expect(parseJsonArrayField(null)).toBeNull();
    expect(parseJsonArrayField(undefined)).toBeNull();
    expect(parseJsonArrayField("")).toBeNull();
  });

  it("normalizes a full Gamma market", () => {
    const m = normalizeMarket(rawMarket());
    expect(m).not.toBeNull();
    expect(m?.outcomes).toEqual(["Yes", "No"]);
    expect(m?.outcomePrices).toEqual([0.64, 0.36]);
    expect(m?.clobTokenIds).toEqual([TOKEN_YES, TOKEN_NO]);
    expect(m?.category).toBe("Crypto");
    expect(m?.eventSlug).toBe("bitcoin-150k");
  });
});

describe("corrupted JSON handling", () => {
  it("never throws on malformed values", () => {
    expect(parseJsonArrayField('["Yes", "No"')).toBeNull();
    expect(parseJsonArrayField("{not json}")).toBeNull();
    expect(parseJsonArrayField('{"a":1}')).toBeNull();
    expect(parseJsonArrayField(42)).toBeNull();
    expect(parseNumberArray('["abc", "0.3"]')).toBeNull();
    expect(parseStringArray("['Yes', 'No']")).toEqual(["Yes", "No"]);
  });

  it("keeps a market usable when array fields are broken", () => {
    const m = normalizeMarket(rawMarket({ outcomePrices: "[0.5, ", clobTokenIds: null, outcomes: "garbage" }));
    expect(m).not.toBeNull();
    expect(m?.outcomePrices).toBeNull();
    expect(m?.clobTokenIds).toEqual([]);
    expect(m?.outcomes).toEqual([]);
  });

  it("rejects a market without conditionId", () => {
    expect(normalizeMarket(rawMarket({ conditionId: null }))).toBeNull();
  });
});

describe("address normalization", () => {
  it("lowercases, trims and validates", () => {
    expect(normalizeAddress("  0xAbCdEf0123456789aBcDeF0123456789ABCDEF01 ")).toBe("0xabcdef0123456789abcdef0123456789abcdef01");
    expect(normalizeAddress("abcdef0123456789abcdef0123456789abcdef01")).toBe("0xabcdef0123456789abcdef0123456789abcdef01");
    expect(normalizeAddress("0x123")).toBeNull();
    expect(normalizeAddress(null)).toBeNull();
    expect(sameAddress(W.a.toUpperCase().replace("0X", "0x"), W.a)).toBe(true);
  });

  it("uses the proxy wallet of a trade, normalized", () => {
    const t = normalizeTrade({ ...rawTrade({ wallet: W.a, size: 100, price: 0.5, ts: NOW_SEC }), proxy_wallet: W.a.toUpperCase().replace("0X", "0x") }, "trades");
    expect(t?.wallet).toBe(W.a);
  });
});

describe("trade normalization", () => {
  it("computes USD from size × price, not shares", () => {
    const t = normalizeTrade(rawTrade({ wallet: W.a, size: 20000, price: 0.625, ts: NOW_SEC }), "trades");
    expect(t?.size).toBe(20000);
    expect(t?.usd).toBe(12500);
  });

  it("prefers usdcSize from /activity", () => {
    const t = normalizeTrade({ ...rawTrade({ wallet: W.a, size: 1000, price: 0.5, ts: NOW_SEC }), usdc_size: 499.5, type: "TRADE" }, "activity");
    expect(t?.usd).toBe(499.5);
  });

  it("skips non-trade activity and incomplete rows", () => {
    expect(normalizeTrade({ ...rawTrade({ wallet: W.a, size: 1, price: 0.5, ts: NOW_SEC }), type: "REDEEM" }, "activity")).toBeNull();
    expect(normalizeTrade({ proxyWallet: W.a, side: "BUY" }, "trades")).toBeNull();
  });

  it("reads the v2 snake_case shape and the legacy camelCase shape alike", () => {
    const v2 = normalizeTrade(rawTrade({ wallet: W.a, size: 100, price: 0.5, ts: NOW_SEC, tx: "0xabc" }), "trades");
    const v1 = normalizeTrade(
      { proxyWallet: W.a, side: "BUY", asset: TOKEN_YES, conditionId: v2?.conditionId, size: 100, price: 0.5, timestamp: NOW_SEC, outcome: "Yes", outcomeIndex: 0, transactionHash: "0xabc" },
      "trades",
    );
    expect(v2).not.toBeNull();
    expect(v1?.key).toBe(v2?.key);
    expect(v2?.asset).toBe(TOKEN_YES);
    expect(v2?.walletName).toBe("Whale");
  });

  it("treats outcome_index 999 and empty outcome labels as unknown", () => {
    const t = normalizeTrade({ ...rawTrade({ wallet: W.a, size: 100, price: 0.5, ts: NOW_SEC }), outcome: "", outcome_index: 999 }, "trades");
    expect(t?.outcomeIndex).toBeNull();
    expect(t?.outcome).toBeNull();
  });

  it("accepts millisecond timestamps", () => {
    const t = normalizeTrade(rawTrade({ wallet: W.a, size: 10, price: 0.5, ts: NOW_SEC * 1000 }), "trades");
    expect(t?.timestamp).toBe(NOW_SEC);
  });

  it("merges fills of one order and ignores repeated rows", () => {
    const tx = "0xfeed";
    const rows = [
      rawTrade({ wallet: W.a, size: 1000, price: 0.6, ts: NOW_SEC, tx }),
      rawTrade({ wallet: W.a, size: 3000, price: 0.62, ts: NOW_SEC, tx }),
      rawTrade({ wallet: W.a, size: 3000, price: 0.62, ts: NOW_SEC, tx }), // duplicate page row
    ].map((r) => normalizeTrade(r, "trades")!);
    const merged = mergeFills(rows);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.size).toBe(4000);
    expect(merged[0]?.price).toBeCloseTo(0.615, 6);
    expect(merged[0]?.usd).toBeCloseTo(600 + 1860, 6);
  });

  it("builds stable dedup keys", () => {
    expect(tradeKey({ tradeId: null, txHash: "0xAB", wallet: W.a, asset: "1", side: "BUY", timestamp: 1 })).toBe(`tx:0xab:${W.a}:1:BUY`);
    expect(tradeKey({ tradeId: "t-9", txHash: null, wallet: W.a, asset: "1", side: "BUY", timestamp: 1 })).toBe("id:t-9");
  });
});

describe("CLOB book summary", () => {
  it("computes bid/ask/spread and nearby depth", () => {
    const b = summarizeBook(
      { bids: [{ price: "0.63", size: "1000" }, { price: "0.50", size: "5000" }], asks: [{ price: "0.65", size: "2000" }], last_trade_price: "0.64" },
      TOKEN_YES,
    );
    expect(b?.bestBid).toBe(0.63);
    expect(b?.bestAsk).toBe(0.65);
    expect(b?.spread).toBeCloseTo(0.02);
    expect(b?.midpoint).toBeCloseTo(0.64);
    expect(b?.liquidityUsd).toBeCloseTo(630 + 1300);
  });

  it("handles an empty book", () => {
    const b = summarizeBook({ bids: [], asks: [] }, TOKEN_YES);
    expect(b?.midpoint).toBeNull();
    expect(b?.liquidityUsd).toBeNull();
  });
});

describe("market categories", () => {
  it("classifies by tags, then by keywords", () => {
    expect(classifyMarket(["politics"], "x")).toBe("Politics");
    expect(classifyMarket([], "Will the Fed cut interest rates in March?")).toBe("Macro / Finance");
    expect(classifyMarket([], "Lakers vs. Celtics")).toBe("Sports");
    expect(classifyMarket([], "Something unusual")).toBe("Other");
  });
});
