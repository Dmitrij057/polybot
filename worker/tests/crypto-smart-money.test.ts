import { describe, expect, it } from "vitest";
import { computeConsensus, updateConsensusSeen } from "../src/crypto/consensus.js";
import { computeTraderStats, detectPatterns, diffPositions, maxDrawdown, monthlyPnl, positionOpenedAt, qualify } from "../src/crypto/smart-money.js";
import { parseWatchlist } from "../src/crypto/storage.js";
import type { Portfolio, SeriesPoint, TraderStats } from "../src/crypto/types.js";
import { ADDR, C_NOW, account, cryptoConfig, fill, walletRecord } from "./fixtures/crypto.js";

const cfg = cryptoConfig();
const DAY = 86_400_000;
const HOUR = 3_600_000;

function stats(over: Partial<TraderStats> = {}): TraderStats {
  return {
    computedAt: C_NOW,
    lookbackDays: 180,
    fillsAnalyzed: 400,
    fillsTruncated: false,
    fillCoverageDays: 180,
    closedTrades: 120,
    wins: 70,
    losses: 50,
    winRate: 70 / 120,
    realizedPnl: 250_000,
    grossProfit: 600_000,
    grossLoss: 350_000,
    profitFactor: 600 / 350,
    fees: 5000,
    firstFillAt: C_NOW - 170 * DAY,
    lastFillAt: C_NOW - HOUR,
    activeDays: 90,
    coins: ["BTC", "ETH"],
    historyDays: 400,
    allTimePnl: 900_000,
    maxDrawdown: 0.2,
    months: [
      { month: "2026-07", pnl: 10 },
      { month: "2026-08", pnl: -5 },
      { month: "2026-09", pnl: 20 },
      { month: "2026-10", pnl: 30 },
    ],
    positiveMonths: 3,
    accountValue: 2_000_000,
    ...over,
  };
}

describe("trader statistics", () => {
  it("one closing order split into several fills is one trade; fees are deducted", () => {
    const fills = [
      fill({ time: C_NOW - 10 * DAY, dir: "Open Long", oid: 1, fee: 2 }),
      fill({ time: C_NOW - 9 * DAY, dir: "Close Long", side: "A", startPosition: 0.1, closedPnl: 300, oid: 2, fee: 1, tid: 21 }),
      fill({ time: C_NOW - 9 * DAY + 1, dir: "Close Long", side: "A", startPosition: 0.05, closedPnl: 200, oid: 2, fee: 1, tid: 22 }),
      fill({ time: C_NOW - 5 * DAY, dir: "Open Short", side: "A", oid: 3, fee: 2 }),
      fill({ time: C_NOW - 4 * DAY, dir: "Close Short", side: "B", startPosition: -0.1, closedPnl: -100, oid: 4, fee: 2 }),
    ];
    const s = computeTraderStats(fills, false, null, null, C_NOW, 180);
    expect(s.closedTrades).toBe(2);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.winRate).toBe(0.5);
    expect(s.realizedPnl).toBe(400 - 8);
    expect(s.grossProfit).toBe(498);
    expect(s.grossLoss).toBe(102);
    expect(s.profitFactor).toBeCloseTo(498 / 102, 6);
    expect(s.historyDays).toBe(10);
  });

  it("drawdown is measured on the PnL curve relative to capital at the peak", () => {
    const pnl: SeriesPoint[] = [[1, 0], [2, 50_000], [3, 20_000], [4, 80_000]];
    const av: SeriesPoint[] = [[1, 100_000], [2, 150_000], [3, 120_000], [4, 180_000]];
    expect(maxDrawdown(pnl, av)).toBeCloseTo(30_000 / 150_000, 6);
    expect(maxDrawdown([[1, 0]], av)).toBeNull();
  });

  it("monthly PnL needs the previous month as base", () => {
    const pnl: SeriesPoint[] = [
      [Date.UTC(2026, 6, 31), 100],
      [Date.UTC(2026, 7, 15), 150],
      [Date.UTC(2026, 7, 31), 180],
      [Date.UTC(2026, 8, 30), 120],
    ];
    expect(monthlyPnl(pnl)).toEqual([
      { month: "2026-08", pnl: 80 },
      { month: "2026-09", pnl: -60 },
    ]);
  });

  it("uses the portfolio history for history length, drawdown and months", () => {
    const start = Date.UTC(2026, 0, 1);
    const portfolio: Portfolio = {
      allTime: {
        accountValue: [[start, 100_000], [start + 200 * DAY, 300_000]],
        pnl: Array.from({ length: 12 }, (_, i) => [start + i * 30 * DAY, i * 10_000] as SeriesPoint),
        volume: 1,
      },
    };
    const s = computeTraderStats([], false, portfolio, null, C_NOW, 180);
    expect(s.historyDays).toBe(Math.floor((C_NOW - start) / DAY));
    expect(s.months.length).toBeGreaterThanOrEqual(9);
    expect(s.maxDrawdown).toBe(0);
    expect(s.accountValue).toBe(300_000);
  });
});

describe("qualification", () => {
  it("SMART_MONEY only when sample and performance gates all pass", () => {
    expect(qualify(stats(), cfg).status).toBe("SMART_MONEY");
  });

  it("insufficient history beats good results (no label without a track record)", () => {
    const q = qualify(stats({ closedTrades: 5, realizedPnl: 5_000_000 }), cfg);
    expect(q.status).toBe("INSUFFICIENT_HISTORY");
    expect(q.checks.find((c) => c.code === "closedTrades")).toMatchObject({ ok: false, value: 5, threshold: 30 });
    expect(qualify(stats({ historyDays: 20 }), cfg).status).toBe("INSUFFICIENT_HISTORY");
    // Very active trader: the API served only one day of fills → no verdict on one day of trading.
    expect(qualify(stats({ fillsTruncated: true, fillCoverageDays: 1 }), cfg).status).toBe("INSUFFICIENT_HISTORY");
    expect(qualify(stats({ months: [] , positiveMonths: 0 }), cfg).status).toBe("INSUFFICIENT_HISTORY");
  });

  it("NOT_QUALIFIED for losing, unstable or too risky traders", () => {
    expect(qualify(stats({ realizedPnl: -10_000 }), cfg).status).toBe("NOT_QUALIFIED");
    expect(qualify(stats({ maxDrawdown: 0.8 }), cfg).status).toBe("NOT_QUALIFIED");
    expect(qualify(stats({ profitFactor: 1.05 }), cfg).status).toBe("NOT_QUALIFIED");
    expect(qualify(stats({ positiveMonths: 1 }), cfg).status).toBe("NOT_QUALIFIED");
    expect(qualify(stats({ maxDrawdown: null }), cfg).status).toBe("NOT_QUALIFIED");
  });

  it("account size does not change the verdict or the score", () => {
    const small = qualify(stats({ accountValue: 10_000 }), cfg);
    const whale = qualify(stats({ accountValue: 500_000_000 }), cfg);
    expect(whale.status).toBe(small.status);
    expect(whale.score).toBe(small.score);
  });

  it("no stats → NO_DATA", () => {
    expect(qualify(null, cfg).status).toBe("NO_DATA");
  });
});

describe("position changes", () => {
  it("first snapshot is a baseline (no fake 'open' events)", () => {
    expect(diffPositions(ADDR.a, null, account(1e6, [{ coin: "BTC", size: 1, px: 100_000 }]), C_NOW, 0.1)).toEqual([]);
  });

  it("detects open, increase, reduce, close and flip", () => {
    const prev = account(1e6, [
      { coin: "BTC", size: 1, px: 100_000 },
      { coin: "ETH", size: 10, px: 4000 },
      { coin: "SOL", size: -100, px: 200 },
      { coin: "DOGE", size: 1000, px: 0.2 },
    ]);
    const curr = account(1e6, [
      { coin: "BTC", size: 1.5, px: 100_000 },
      { coin: "ETH", size: 5, px: 4000 },
      { coin: "SOL", size: 50, px: 200 },
      { coin: "HYPE", size: 10, px: 40 },
      { coin: "DOGE", size: 1020, px: 0.2 }, // +2%: below the change threshold
    ]);
    const ev = diffPositions(ADDR.a, prev, curr, C_NOW, 0.1);
    const byCoin = Object.fromEntries(ev.map((e) => [e.coin, e]));
    expect(byCoin.BTC).toMatchObject({ type: "INCREASE", side: "LONG", notionalUsd: 50_000 });
    expect(byCoin.ETH).toMatchObject({ type: "REDUCE", side: "LONG" });
    expect(byCoin.SOL).toMatchObject({ type: "FLIP", side: "LONG" });
    expect(byCoin.HYPE).toMatchObject({ type: "OPEN", side: "LONG" });
    expect(byCoin.DOGE).toBeUndefined();
    const closed = diffPositions(ADDR.a, curr, account(1e6, []), C_NOW, 0.1);
    expect(closed.find((e) => e.coin === "SOL")).toMatchObject({ type: "CLOSE", side: "LONG" });
  });

  it("finds when the current position was opened", () => {
    const fills = [
      fill({ time: 100, dir: "Open Long", startPosition: 0, sz: 1 }),
      fill({ time: 200, dir: "Close Long", side: "A", startPosition: 1, sz: 1 }),
      fill({ time: 300, dir: "Open Short", side: "A", startPosition: 0, sz: 2 }),
      fill({ time: 400, dir: "Open Short", side: "A", startPosition: -2, sz: 1 }),
    ];
    expect(positionOpenedAt(fills, "BTC", -3)).toBe(300);
    expect(positionOpenedAt(fills, "BTC", 0)).toBeNull();
    expect(positionOpenedAt(fills, "ETH", 1)).toBeNull(); // opened before the fetched history
  });

  it("detects repeated same-direction orders", () => {
    const fills = [1, 2, 3].map((i) => fill({ time: C_NOW - i * HOUR, oid: i, dir: "Open Long" }));
    fills.push(fill({ time: C_NOW - 2 * HOUR, oid: 9, dir: "Open Short", coin: "ETH" }));
    fills.push(fill({ time: C_NOW - 200 * HOUR, oid: 10, dir: "Open Long" })); // outside the window
    const p = detectPatterns(fills, C_NOW, 72, 3);
    expect(p).toEqual([{ coin: "BTC", kind: "ACCUMULATING_LONG", orders: 3, notionalUsd: 30_000, firstAt: C_NOW - 3 * HOUR, lastAt: C_NOW - HOUR }]);
  });
});

describe("watchlist", () => {
  it("accepts only valid addresses, normalises case and keeps labels/groups", () => {
    const r = parseWatchlist({ wallets: [{ address: ADDR.a.toUpperCase().replace("0X", "0x"), label: "Fund A", group: "Fund" }, "0x123", { foo: 1 }, ADDR.b] });
    expect(r.wallets).toEqual([
      { address: ADDR.a, label: "Fund A", group: "fund", note: null },
      { address: ADDR.b, label: null, group: null, note: null },
    ]);
    expect(r.invalid).toHaveLength(2);
  });
});

describe("consensus", () => {
  const long = (addr: string, extra: Parameters<typeof walletRecord>[1] = {}) =>
    walletRecord(addr, { account: account(1_000_000, [{ coin: "BTC", size: 2, px: 100_000 }]), openedAt: { BTC: C_NOW - 2 * HOUR }, ...extra });

  it("three independent longs → consensus with fresh participants", () => {
    const res = computeConsensus([long(ADDR.a), long(ADDR.b), long(ADDR.c)], C_NOW, cfg);
    expect(res[0]).toMatchObject({ coin: "BTC", side: "LONG", status: "CONSENSUS", agreement: 1, freshParticipants: 3, combinedNotionalUsd: 600_000 });
    expect(res[0]!.score).toBeGreaterThanOrEqual(50);
  });

  it("one owner with several addresses is one vote", () => {
    const res = computeConsensus([long(ADDR.a, { group: "same" }), long(ADDR.b, { group: "same" }), long(ADDR.c)], C_NOW, cfg);
    expect(res[0]).toMatchObject({ status: "MIXED" });
    expect(res[0]!.participants).toHaveLength(2);
    expect(res[0]!.participants.find((p) => p.entity === "same")?.wallets.sort()).toEqual([ADDR.a, ADDR.b].sort());
  });

  it("opposite positions reduce agreement; below the minimum it is not a consensus", () => {
    const short = walletRecord(ADDR.d, { account: account(1_000_000, [{ coin: "BTC", size: -2, px: 100_000 }]) });
    const res = computeConsensus([long(ADDR.a), long(ADDR.b), long(ADDR.c), short], C_NOW, cryptoConfig({ CONSENSUS_MIN_AGREEMENT: 0.8 }));
    expect(res[0]).toMatchObject({ status: "MIXED", agreement: 0.75 });
    expect(res[0]!.opposing).toHaveLength(1);
    expect(computeConsensus([long(ADDR.a), long(ADDR.b), long(ADDR.c), short], C_NOW, cfg)[0]?.status).toBe("CONSENSUS"); // default 0.7
  });

  it("hedged entities, cross-asset hedges and tiny positions do not vote", () => {
    const hedgedA = walletRecord(ADDR.a, { group: "h", account: account(1e6, [{ coin: "BTC", size: 2, px: 100_000 }]) });
    const hedgedB = walletRecord(ADDR.b, { group: "h", account: account(1e6, [{ coin: "BTC", size: -1.8, px: 100_000 }]) });
    const cross = walletRecord(ADDR.c, { account: account(1e6, [{ coin: "BTC", size: 2, px: 100_000 }, { coin: "ETH", size: -40, px: 4000 }]) });
    const tiny = walletRecord(ADDR.d, { account: account(10_000_000, [{ coin: "BTC", size: 0.01, px: 100_000 }]) });
    const res = computeConsensus([hedgedA, hedgedB, cross, tiny], C_NOW, cfg);
    const btc = res.find((r) => r.coin === "BTC");
    expect(btc).toBeUndefined();
    const reasons = computeConsensus([hedgedA, hedgedB, cross, tiny, long(ADDR.e)], C_NOW, cfg).find((r) => r.coin === "BTC")!.excluded.map((e) => e.reason).sort();
    expect(reasons).toEqual(["cross_hedge", "hedged", "small_position"]);
  });

  it("only qualified smart money votes by default", () => {
    const unq = [long(ADDR.a, { status: "INSUFFICIENT_HISTORY" }), long(ADDR.b, { status: "NOT_QUALIFIED" }), long(ADDR.c, { status: "INSUFFICIENT_HISTORY" })];
    expect(computeConsensus(unq, C_NOW, cfg)).toEqual([]);
    expect(computeConsensus(unq, C_NOW, cryptoConfig({ CONSENSUS_INCLUDE_UNQUALIFIED: true }))[0]?.status).toBe("CONSENSUS");
  });

  it("position size never multiplies votes", () => {
    const whale = walletRecord(ADDR.d, { account: account(1e9, [{ coin: "BTC", size: -5000, px: 100_000 }]) });
    const res = computeConsensus([long(ADDR.a), long(ADDR.b), long(ADDR.c), whale], C_NOW, cfg);
    expect(res[0]!.side).toBe("LONG");
    expect(res[0]!.opposing).toHaveLength(1);
  });

  it("stale positions are not fresh; first detection time is kept between runs", () => {
    const old = [ADDR.a, ADDR.b, ADDR.c].map((a) => long(a, { openedAt: { BTC: C_NOW - 10 * DAY } }));
    const r1 = computeConsensus(old, C_NOW, cfg);
    expect(r1[0]!.freshParticipants).toBe(0);
    const seen = updateConsensusSeen({}, r1, C_NOW);
    const r2 = computeConsensus(old, C_NOW + HOUR, cfg, seen);
    expect(r2[0]!.firstDetectedAt).toBe(C_NOW);
    expect(updateConsensusSeen(seen, [], C_NOW + 2 * HOUR)).toEqual({});
  });
});
