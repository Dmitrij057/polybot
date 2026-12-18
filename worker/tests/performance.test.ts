import { describe, expect, it } from "vitest";
import { awaitingResolution, computeChange, createPerformanceRecord, groupStats, resolutionPrice, summarizePerformance, updatePerformance } from "../src/performance.js";
import type { PerformanceRecord, Signal } from "../src/types.js";
import { book, COND, market, MockProvider, NOW_SEC, TOKEN_NO, TOKEN_YES, W } from "./fixtures/mocks.js";

function signal(overrides: Partial<Signal> = {}): Signal {
  return {
    id: "sig_1",
    kind: "TRADE",
    createdAt: NOW_SEC,
    tradeKey: "k",
    txHash: "0x1",
    wallet: W.a,
    walletName: null,
    walletCategory: "ELITE",
    walletScore: 90,
    walletStats: { realizedPnl: 1, winRate: 0.7, closedMarkets: 100, roi: 0.2, leaderboardPnl: 1 },
    market: { conditionId: COND, marketId: "1", question: "Q", slug: "q", eventSlug: "e", category: "Crypto", endDate: null, url: "https://polymarket.com/event/e" },
    outcome: "No",
    outcomeIndex: 1,
    tokenId: TOKEN_NO,
    side: "BUY",
    entryPrice: 0.36,
    sizeShares: 10000,
    usd: 3600,
    tradeTimestamp: NOW_SEC - 60,
    context: { midpoint: 0.37, bestBid: 0.36, bestAsk: 0.38, spread: 0.02, liquidityUsd: 1000 },
    score: 82,
    tier: "VERY_STRONG",
    components: {},
    consensus: null,
    relatedTradeKeys: [],
    notified: true,
    ...overrides,
  };
}

describe("performance tracking", () => {
  it("snapshots the NO token and its own price at signal time", () => {
    const rec = createPerformanceRecord(signal());
    expect(rec.tokenId).toBe(TOKEN_NO);
    expect(rec.referencePrice).toBe(0.37);
    expect(rec.walletEntryPrice).toBe(0.36);
    expect(rec.status).toBe("OPEN");
  });

  it("computes percentage point change and relative return", () => {
    expect(computeChange(0.4, 0.5, "BUY")).toEqual({ changePp: 10, returnPct: 25 });
    expect(computeChange(0.4, 0.3, "BUY")).toEqual({ changePp: -10, returnPct: -25 });
    expect(computeChange(0.4, 0.3, "SELL").changePp).toBe(10);
  });

  it("fills 1h/6h/24h observations from the outcome token midpoint", async () => {
    const provider = new MockProvider();
    provider.mids.set(TOKEN_NO, 0.45);
    provider.mids.set(TOKEN_YES, 0.55); // must NOT be used for a NO signal
    const rec = createPerformanceRecord(signal({ createdAt: NOW_SEC - 7 * 3600 }));
    await updatePerformance([rec], { provider, getMarket: () => market() }, NOW_SEC);
    expect(rec.observations.h1?.price).toBe(0.45);
    expect(rec.observations.h6?.changePp).toBe(8);
    expect(rec.observations.h24).toBeUndefined();
  });

  it("uses the resolution value of the correct outcome when the market closes", async () => {
    const closed = market({ closed: true, outcomePrices: '["0", "1"]' });
    expect(resolutionPrice(closed, { tokenId: TOKEN_NO, outcomeIndex: 1 })).toBe(1);
    expect(resolutionPrice(closed, { tokenId: TOKEN_YES, outcomeIndex: 0 })).toBe(0);
    const rec = createPerformanceRecord(signal({ createdAt: NOW_SEC - 2 * 3600 }));
    await updatePerformance([rec], { provider: new MockProvider(), getMarket: () => closed }, NOW_SEC);
    expect(rec.status).toBe("RESOLVED");
    expect(rec.observations.close?.source).toBe("resolution");
    expect(rec.observations.close?.changePp).toBe(63);
    expect(rec.observations.h24?.price).toBe(1);
  });

  it("marks missing liquidity / unavailable prices explicitly", async () => {
    const provider = new MockProvider();
    provider.books.set(TOKEN_NO, book({ tokenId: TOKEN_NO, midpoint: null, bestBid: null, bestAsk: null, lastTradePrice: 0.4 }));
    const r1 = createPerformanceRecord(signal({ createdAt: NOW_SEC - 3700 }));
    const r2 = createPerformanceRecord(signal({ id: "sig_2", tokenId: "missing", createdAt: NOW_SEC - 3700 }));
    await updatePerformance([r1, r2], { provider, getMarket: () => market() }, NOW_SEC);
    expect(r1.observations.h1?.status).toBe("NO_LIQUIDITY");
    expect(r1.observations.h1?.changePp).toBeNull();
    expect(r2.observations.h1?.status).toBe("UNAVAILABLE");
  });

  it("reports statistics only with sufficient samples", () => {
    const recs: PerformanceRecord[] = Array.from({ length: 12 }, (_, i) => {
      const r = createPerformanceRecord(signal({ id: `s${i}`, tier: i % 2 ? "STRONG" : "VERY_STRONG" }));
      r.observations.h1 = { status: "OK", observedAt: NOW_SEC, price: 0.4, changePp: i - 3, returnPct: i, source: "midpoint" };
      return r;
    });
    const g = groupStats(recs, "h1", 10);
    expect(g.sufficient).toBe(true);
    expect(g.count).toBe(12);
    expect(g.medianChangePp).toBe(2.5);
    expect(g.positiveShare).toBeCloseTo(8 / 12, 3);
    const summary = summarizePerformance(recs, 10);
    expect(summary.byTier.STRONG?.h1.sufficient).toBe(false);
    expect(summary.byTier.STRONG?.h1.avgChangePp).toBeNull();
  });
});

describe("performance horizons under delayed runs", () => {
  it("measures each horizon once and never overwrites it", async () => {
    const provider = new MockProvider();
    provider.mids.set(TOKEN_NO, 0.45);
    const rec = createPerformanceRecord(signal({ createdAt: NOW_SEC - 3700 }));
    await updatePerformance([rec], { provider, getMarket: () => market() }, NOW_SEC);
    expect(rec.observations.h1?.status).toBe("OK");
    expect(rec.observations.h1?.changePp).toBe(8); // NO token: 0.37 → 0.45
    provider.mids.set(TOKEN_NO, 0.9);
    await updatePerformance([rec], { provider, getMarket: () => market() }, NOW_SEC + 600);
    expect(rec.observations.h1?.price).toBe(0.45);
    expect(rec.observations.h6).toBeUndefined();
  });

  it("a YES signal is measured on the YES token", async () => {
    const provider = new MockProvider();
    provider.mids.set(TOKEN_YES, 0.7);
    provider.mids.set(TOKEN_NO, 0.3);
    const rec = createPerformanceRecord(signal({ tokenId: TOKEN_YES, outcome: "Yes", outcomeIndex: 0, context: { midpoint: 0.64, bestBid: 0.63, bestAsk: 0.65, spread: 0.02, liquidityUsd: 1000 }, createdAt: NOW_SEC - 3700 }));
    await updatePerformance([rec], { provider, getMarket: () => market() }, NOW_SEC);
    expect(rec.observations.h1?.changePp).toBe(6);
  });

  it("records a horizon missed by a long outage as unavailable, not as a later price", async () => {
    const provider = new MockProvider();
    provider.mids.set(TOKEN_NO, 0.6);
    const rec = createPerformanceRecord(signal({ createdAt: NOW_SEC - 30 * 3600 }));
    await updatePerformance([rec], { provider, getMarket: () => market() }, NOW_SEC);
    expect(rec.observations.h1?.status).toBe("UNAVAILABLE");
    expect(rec.observations.h6?.status).toBe("UNAVAILABLE");
    expect(rec.observations.h24?.status).toBe("OK"); // 6 h late, within the 12 h tolerance
    expect(groupStats([rec], "h1", 1).count).toBe(0);
  });

  it("does not back-fill long-passed horizons with the resolution price", async () => {
    const closed = market({ closed: true, outcomePrices: '["0", "1"]' });
    const rec = createPerformanceRecord(signal({ createdAt: NOW_SEC - 10 * 3600 }));
    await updatePerformance([rec], { provider: new MockProvider(), getMarket: () => closed }, NOW_SEC);
    expect(rec.status).toBe("RESOLVED");
    expect(rec.observations.h1?.status).toBe("UNAVAILABLE");
    expect(rec.observations.h6?.status).toBe("UNAVAILABLE"); // 4 h late > 3 h tolerance
    expect(rec.observations.h24?.price).toBe(1); // still ahead: the final value is locked
    expect(rec.observations.close?.changePp).toBe(63);
  });

  it("keeps waiting for final prices of a closed market that is not resolved yet", async () => {
    const pending = market({ closed: true, outcomePrices: '["0.5", "0.5"]' });
    expect(awaitingResolution(pending)).toBe(true);
    expect(awaitingResolution(market({ closed: true, outcomePrices: '["0", "1"]' }))).toBe(false);
    const rec = createPerformanceRecord(signal({ createdAt: NOW_SEC - 120 }));
    await updatePerformance([rec], { provider: new MockProvider(), getMarket: () => pending }, NOW_SEC);
    expect(rec.status).toBe("OPEN");
    expect(rec.observations.close).toBeUndefined();
  });
});
