import { describe, expect, it } from "vitest";
import { defaultState } from "../src/storage.js";
import { normalizeTrade } from "../src/polymarket.js";
import { dedupKeys, filterTrade, isProcessed, markProcessed, pruneProcessed } from "../src/wallet-tracker.js";
import { market, NOW_SEC, rawTrade, testConfig, trade, W } from "./fixtures/mocks.js";

const cfg = testConfig();
const tracked = new Set([W.a, W.b]);

describe("trade filters", () => {
  it("filters by minimum USD amount", () => {
    const state = defaultState();
    const small = trade({ wallet: W.a, size: 3000, price: 0.5, ts: NOW_SEC }); // $1,500
    const big = trade({ wallet: W.a, size: 5000, price: 0.5, ts: NOW_SEC }); // $2,500
    expect(filterTrade(small, { tracked, state, nowSec: NOW_SEC }, cfg)).toBe("below_min_usd");
    expect(filterTrade(big, { tracked, state, nowSec: NOW_SEC }, cfg)).toBeNull();
  });

  it("filters by entry price range 0.05–0.95", () => {
    const state = defaultState();
    const cheap = trade({ wallet: W.a, size: 100000, price: 0.03, ts: NOW_SEC });
    const sure = trade({ wallet: W.a, size: 10000, price: 0.97, ts: NOW_SEC });
    const edge = trade({ wallet: W.a, size: 50000, price: 0.05, ts: NOW_SEC });
    expect(filterTrade(cheap, { tracked, state, nowSec: NOW_SEC }, cfg)).toBe("price_out_of_range");
    expect(filterTrade(sure, { tracked, state, nowSec: NOW_SEC }, cfg)).toBe("price_out_of_range");
    expect(filterTrade(edge, { tracked, state, nowSec: NOW_SEC }, cfg)).toBeNull();
  });

  it("rejects untracked wallets, sells, stale trades and closed markets", () => {
    const state = defaultState();
    expect(filterTrade(trade({ wallet: W.noob, size: 10000, price: 0.5, ts: NOW_SEC }), { tracked, state, nowSec: NOW_SEC }, cfg)).toBe("untracked_wallet");
    expect(filterTrade(trade({ wallet: W.a, side: "SELL", size: 10000, price: 0.5, ts: NOW_SEC }), { tracked, state, nowSec: NOW_SEC }, cfg)).toBe("not_buy");
    expect(filterTrade(trade({ wallet: W.a, size: 10000, price: 0.5, ts: NOW_SEC - 5 * 3600 }), { tracked, state, nowSec: NOW_SEC }, cfg)).toBe("too_old");
    const t = trade({ wallet: W.a, size: 10000, price: 0.5, ts: NOW_SEC });
    expect(filterTrade(t, { tracked, state, nowSec: NOW_SEC, market: market({ closed: true }) }, cfg)).toBe("market_closed");
    expect(filterTrade(t, { tracked, state, nowSec: NOW_SEC, market: null }, cfg)).toBe("missing_context");
  });
});

describe("deduplication", () => {
  it("deduplicates by transactionHash across sources and runs", () => {
    const state = defaultState();
    const fromFeed = normalizeTrade(rawTrade({ wallet: W.a, size: 10000, price: 0.5, ts: NOW_SEC, tx: "0xAAA" }), "trades")!;
    const fromActivity = normalizeTrade({ ...rawTrade({ wallet: W.a, size: 10000, price: 0.5, ts: NOW_SEC, tx: "0xaaa" }), type: "TRADE", usdc_size: 5000 }, "activity")!;
    expect(fromFeed.key).toBe(fromActivity.key);
    markProcessed(state, fromFeed, NOW_SEC);
    expect(isProcessed(state, fromActivity)).toBe(true);
    expect(filterTrade(fromActivity, { tracked, state, nowSec: NOW_SEC }, cfg)).toBe("duplicate");
  });

  it("deduplicates by trade id", () => {
    const state = defaultState();
    const a = normalizeTrade({ ...rawTrade({ wallet: W.a, size: 10000, price: 0.5, ts: NOW_SEC, tx: "0x1" }), id: "trade-42" }, "trades")!;
    expect(dedupKeys(a)).toContain("id:trade-42");
    markProcessed(state, a, NOW_SEC);
    // Same trade id, without transaction hash in another payload.
    const b = normalizeTrade({ ...rawTrade({ wallet: W.a, size: 10000, price: 0.5, ts: NOW_SEC }), id: "trade-42", transaction_hash: null }, "trades")!;
    expect(b.key).toBe("id:trade-42");
    expect(isProcessed(state, b)).toBe(true);
  });

  it("different transactions are not duplicates even with equal size and time", () => {
    const state = defaultState();
    const a = trade({ wallet: W.a, size: 10000, price: 0.5, ts: NOW_SEC, tx: "0x01" });
    const b = trade({ wallet: W.a, size: 10000, price: 0.5, ts: NOW_SEC, tx: "0x02" });
    markProcessed(state, a, NOW_SEC);
    expect(isProcessed(state, b)).toBe(false);
  });

  it("prunes old processed keys", () => {
    const state = defaultState();
    state.processedTrades = { old: NOW_SEC - 10 * 86400, fresh: NOW_SEC };
    pruneProcessed(state, 7, NOW_SEC);
    expect(Object.keys(state.processedTrades)).toEqual(["fresh"]);
  });
});

describe("hedge detection", () => {
  it("flags a wallet that bought both outcomes of one market", async () => {
    const { isHedged } = await import("../src/wallet-tracker.js");
    const { TOKEN_NO } = await import("./fixtures/mocks.js");
    const yesBuy = trade({ wallet: W.a, size: 10000, price: 0.3, ts: NOW_SEC, tx: "0x1" });
    const noBuy = trade({ wallet: W.a, size: 4000, price: 0.7, ts: NOW_SEC - 60, tx: "0x2", asset: TOKEN_NO, outcome: "No", outcomeIndex: 1 });
    const otherWallet = trade({ wallet: W.b, size: 9000, price: 0.7, ts: NOW_SEC - 60, tx: "0x3", asset: TOKEN_NO, outcome: "No", outcomeIndex: 1 });
    expect(isHedged(yesBuy, [yesBuy, noBuy], 86400)).toBe(true);
    expect(isHedged(yesBuy, [yesBuy, otherWallet], 86400)).toBe(false);
    const tinyHedge = trade({ wallet: W.a, size: 100, price: 0.7, ts: NOW_SEC - 60, tx: "0x4", asset: TOKEN_NO, outcome: "No", outcomeIndex: 1 });
    expect(isHedged(yesBuy, [yesBuy, tinyHedge], 86400)).toBe(false);
  });
});
