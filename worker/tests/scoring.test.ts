import { describe, expect, it } from "vitest";
import { computeWalletStats, computeWinRate, scoreSignal, scoreWallet, tierFor } from "../src/scoring.js";
import { closedHistory, NOW_SEC, testConfig, W } from "./fixtures/mocks.js";

const cfg = testConfig();

function walletScoreFor(positions: ReturnType<typeof closedHistory>, lastActivityTs: number | null = NOW_SEC - 86400) {
  const s = computeWalletStats(positions, NOW_SEC, false);
  return { stats: s, score: scoreWallet({ stats: s.stats, stability: s.stability, topMarketShare: s.topMarketShare, lastActivityTs }, cfg, NOW_SEC) };
}

describe("win rate", () => {
  it("counts decided markets only", () => {
    expect(computeWinRate([{ pnl: 10 }, { pnl: -5 }, { pnl: 0 }, { pnl: 3 }])).toEqual({ wins: 2, losses: 1, winRate: 2 / 3 });
    expect(computeWinRate([]).winRate).toBeNull();
  });

  it("aggregates several positions of the same market before counting", () => {
    const s = computeWalletStats(
      [
        { wallet: W.a, conditionId: "m1", asset: "y", outcome: "Yes", avgPrice: 0.4, totalBought: 100, realizedPnl: 60, timestamp: NOW_SEC - 100, title: null },
        { wallet: W.a, conditionId: "m1", asset: "n", outcome: "No", avgPrice: 0.6, totalBought: 100, realizedPnl: -20, timestamp: NOW_SEC - 100, title: null },
        { wallet: W.a, conditionId: "m2", asset: "y", outcome: "Yes", avgPrice: 0.5, totalBought: 100, realizedPnl: -50, timestamp: NOW_SEC - 100, title: null },
      ],
      NOW_SEC,
      false,
    );
    expect(s.stats.all.closedMarkets).toBe(2);
    expect(s.stats.all.wins).toBe(1);
    expect(s.stats.all.winRate).toBe(0.5);
    expect(s.stats.all.realizedPnl).toBe(-10);
    expect(s.stats.all.costBasis).toBe(150);
  });

  it("splits statistics into 30/90/365/all periods", () => {
    const s = computeWalletStats(closedHistory(W.a, 120), NOW_SEC, false);
    expect(s.stats["30d"].closedMarkets).toBeLessThan(s.stats["90d"].closedMarkets);
    expect(s.stats["90d"].closedMarkets).toBeLessThan(s.stats["365d"].closedMarkets);
    expect(s.stats.all.closedMarkets).toBe(120);
  });
});

describe("wallet score", () => {
  it("rates a consistent, profitable, large-sample wallet highly", () => {
    const { score } = walletScoreFor(closedHistory(W.a, 150, { win: 4000, loss: 2000 }));
    expect(score.score).toBeGreaterThanOrEqual(70);
    expect(["ELITE", "EXPERT"]).toContain(score.category);
    expect(score.score).toBeLessThanOrEqual(100);
  });

  it("does not trust a single lucky trade", () => {
    const lucky = [
      ...closedHistory(W.b, 25, { winEvery: 2, win: 50, loss: 60 }),
      { wallet: W.b, conditionId: "0xjackpot", asset: "x", outcome: "Yes", avgPrice: 0.05, totalBought: 1_000_000, realizedPnl: 950_000, timestamp: NOW_SEC - 86400, title: null },
    ];
    const { score } = walletScoreFor(lucky);
    expect(score.category).toBe("UNVERIFIED");
    expect(score.reasons.join(" ")).toMatch(/concentrated/);
  });

  it("one big winning market cannot lift a mediocre wallet to Expert or Elite", () => {
    const big = (pnl: number) => [
      ...closedHistory(W.c, 40, { winEvery: 2, win: 300, loss: 250 }),
      { wallet: W.c, conditionId: "0xbig", asset: "x", outcome: "Yes", avgPrice: 0.3, totalBought: 200_000, realizedPnl: pnl, timestamp: NOW_SEC - 5 * 86400, title: null },
    ];
    for (const pnl of [20_000, 60_000, 140_000]) {
      const { score, stats } = walletScoreFor(big(pnl));
      expect(stats.topMarketShare).toBeGreaterThan(0.7);
      expect(["ELITE", "EXPERT"]).not.toContain(score.category);
    }
  });

  it("uses only realized results: open positions never enter the statistics", () => {
    const s = computeWalletStats(closedHistory(W.a, 30), NOW_SEC, false);
    const withLifetime = scoreWallet({ stats: s.stats, stability: s.stability, topMarketShare: s.topMarketShare, lastActivityTs: NOW_SEC, lifetimeRealizedPnl: 12_345 }, cfg, NOW_SEC);
    expect(withLifetime.components.realizedPnl?.value).toBe(12_345);
    expect(s.stats.all.realizedPnl).toBe(closedHistory(W.a, 30).reduce((acc, p) => acc + p.realizedPnl, 0));
  });

  it("less history means lower confidence for the same quality of results", () => {
    const small = walletScoreFor(closedHistory(W.a, 12, { win: 4000, loss: 2000 })).score;
    const large = walletScoreFor(closedHistory(W.a, 150, { win: 4000, loss: 2000 })).score;
    expect(small.category).toBe("UNVERIFIED");
    expect(small.score).toBeLessThan(large.score);
  });

  it("marks wallets with too few closed markets as UNVERIFIED", () => {
    const { score } = walletScoreFor(closedHistory(W.c, 10, { win: 50_000 }));
    expect(score.category).toBe("UNVERIFIED");
  });

  it("losing wallets score lower than winning ones", () => {
    const good = walletScoreFor(closedHistory(W.a, 80, { winEvery: 3 })).score.score;
    const bad = walletScoreFor(closedHistory(W.b, 80, { winEvery: 2, win: 1000, loss: 3000 })).score.score;
    expect(good).toBeGreaterThan(bad);
  });

  it("marks unavailable metrics and lowers completeness", () => {
    const { score } = walletScoreFor(closedHistory(W.a, 60), null);
    expect(score.components.activity?.normalized).toBeNull();
    expect(score.dataCompleteness).toBeLessThan(1);
  });
});

describe("signal score", () => {
  const base = {
    trade: { usd: 25_000, price: 0.6, side: "BUY" as const, timestamp: NOW_SEC - 300 },
    walletScore: 85,
    walletMedianPositionUsd: 8000,
    book: { midpoint: 0.61, spread: 0.01, liquidityUsd: 60_000 },
    consensus: { score: 70, level: "STRONG" as const },
  };

  it("scores a strong trade highly and assigns tiers", () => {
    const r = scoreSignal(base, cfg, NOW_SEC);
    expect(r.score).toBeGreaterThanOrEqual(65);
    expect(r.tier === "STRONG" || r.tier === "VERY_STRONG").toBe(true);
    expect(r.dataCompleteness).toBe(1);
  });

  it("penalizes wide spreads, thin books, price chasing and staleness", () => {
    const strong = scoreSignal(base, cfg, NOW_SEC).score;
    const weak = scoreSignal(
      { ...base, trade: { ...base.trade, timestamp: NOW_SEC - 5 * 3600 }, book: { midpoint: 0.72, spread: 0.09, liquidityUsd: 600 } },
      cfg,
      NOW_SEC,
    ).score;
    expect(weak).toBeLessThan(strong - 10);
  });

  it("consensus raises the score", () => {
    const withC = scoreSignal(base, cfg, NOW_SEC).score;
    const without = scoreSignal({ ...base, consensus: null }, cfg, NOW_SEC).score;
    expect(withC).toBeGreaterThan(without);
  });

  it("handles missing market context without inventing data", () => {
    const r = scoreSignal({ ...base, book: null, walletMedianPositionUsd: null }, cfg, NOW_SEC);
    expect(r.components.spread?.normalized).toBeNull();
    expect(r.components.liquidity?.normalized).toBeNull();
    expect(r.dataCompleteness).toBeLessThan(1);
  });

  it("maps scores to tiers", () => {
    expect(tierFor(49, cfg)).toBeNull();
    expect(tierFor(50, cfg)).toBe("MODERATE");
    expect(tierFor(65, cfg)).toBe("STRONG");
    expect(tierFor(80, cfg)).toBe("VERY_STRONG");
  });
});

describe("wallet score cross-checks", () => {
  it("rejects wallets whose lifetime realized PnL on the leaderboard is negative", () => {
    const s = computeWalletStats(closedHistory(W.a, 150, { win: 4000, loss: 2000 }), NOW_SEC, true);
    const score = scoreWallet({ stats: s.stats, stability: s.stability, topMarketShare: s.topMarketShare, lastActivityTs: NOW_SEC, lifetimeRealizedPnl: -12_000_000 }, cfg, NOW_SEC);
    expect(score.category).toBe("UNVERIFIED");
    expect(score.components.realizedPnl?.normalized).toBe(0);
  });

  it("measures stability on weekly buckets when history covers less than 3 months", () => {
    const recent = closedHistory(W.a, 60).map((p, i) => ({ ...p, timestamp: NOW_SEC - (i % 28) * 86400 }));
    const s = computeWalletStats(recent, NOW_SEC, true);
    expect(s.monthlyPnl.length).toBeLessThan(3);
    expect(s.stability).not.toBeNull();
  });
});
