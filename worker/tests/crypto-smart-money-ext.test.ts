import { describe, expect, it } from "vitest";
import { parseFundingPayments, parseLedger, positionAt, qualityAt, smartMoneySeries, tradingPerformance, walletRole, type SmartWallet } from "../src/crypto/forecast/ext/smartmoney.js";
import type { AccountSnapshot, PerpFill } from "../src/crypto/types.js";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);
const W = "0xabc0000000000000000000000000000000000001";

function fill(p: Partial<PerpFill> & { time: number }): PerpFill {
  return { coin: "BTC", px: 100, sz: 1, side: "B", dir: "Open Long", startPosition: 0, closedPnl: 0, fee: 0.1, oid: p.time, tid: p.time, ...p };
}

/** Alternating open/close round trips; every close earns `pnl`. */
function roundTrips(n: number, pnl: (k: number) => number, start = T0, gap = DAY / 2): PerpFill[] {
  const out: PerpFill[] = [];
  for (let k = 0; k < n; k++) {
    const t = start + k * gap;
    out.push(fill({ time: t, side: "B", startPosition: 0, dir: "Open Long" }));
    out.push(fill({ time: t + gap / 2, side: "A", startPosition: 1, dir: "Close Long", closedPnl: pnl(k) }));
  }
  return out;
}

describe("ledger and funding parsing", () => {
  it("separates deposits, withdrawals and transfers from the wallet's side", () => {
    const raw = [
      { time: 1, delta: { type: "deposit", usdc: "1000" } },
      { time: 2, delta: { type: "withdraw", usdc: "200", fee: "1" } },
      { time: 3, delta: { type: "internalTransfer", usdc: "50", user: "0xother", destination: W } },
      { time: 4, delta: { type: "internalTransfer", usdc: "30", user: W, destination: "0xother" } },
      { time: 5, delta: { type: "accountClassTransfer", usdc: "500", toPerp: true } },
    ];
    expect(parseLedger(raw, W).map((f) => [f.kind, f.usd])).toEqual([
      ["deposit", 1000],
      ["withdraw", -200],
      ["transfer_in", 50],
      ["transfer_out", -30],
    ]);
    expect(parseFundingPayments([{ time: 9, delta: { type: "funding", coin: "BTC", usdc: "-2.5" } }])).toEqual([{ time: 9, coin: "BTC", usd: -2.5 }]);
  });
});

describe("trading performance", () => {
  it("excludes deposits from profit and includes fees, funding and unrealised PnL", () => {
    const fills = roundTrips(10, () => 10);
    const account = { time: 0, accountValue: 5000, positions: [{ coin: "ETH", size: 1, entryPx: 1, positionValue: 1, unrealizedPnl: 7, returnOnEquity: null, leverage: null }] } as unknown as AccountSnapshot;
    const p = tradingPerformance(fills, [{ time: T0 + 1, coin: "BTC", usd: -3 }], [{ time: T0, kind: "deposit", usd: 4000 }], account, T0 + 30 * DAY);
    expect(p.realizedPnl).toBeCloseTo(100);
    expect(p.fees).toBeCloseTo(2);
    expect(p.funding).toBeCloseTo(-3);
    expect(p.netTradingPnl).toBeCloseTo(100 - 2 - 3 + 7);
    expect(p.deposits).toBe(4000);
    expect(p.tradingDrawdown).not.toBeNull();
    expect(p.tradingDrawdown ?? 1).toBeLessThan(0.01);
  });
});

describe("wallet role", () => {
  it("flags a market maker only on strong evidence", () => {
    const mm: Array<PerpFill & { crossed: boolean }> = [];
    for (let k = 0; k < 2000; k++) mm.push({ ...fill({ time: T0 + k * 60_000, side: k % 2 ? "A" : "B", startPosition: k % 2 ? 1 : 0 }), crossed: false });
    expect(walletRole(mm).role).toBe("market_maker");
    const trader = roundTrips(40, () => 5).map((f) => ({ ...f, crossed: true }));
    expect(walletRole(trader).role).toBe("trader");
  });
});

describe("point-in-time qualification", () => {
  const good = roundTrips(400, (k) => (k % 3 === 0 ? -5 : 10));
  it("uses only fills before the moment", () => {
    expect(qualityAt(good, [], T0 + 30 * DAY)).toBe(0); // history too short then
    expect(qualityAt(good, [], T0 + 150 * DAY)).toBeGreaterThan(0);
    const bad = roundTrips(400, (k) => (k % 3 === 0 ? 10 : -6));
    expect(qualityAt(bad, [], T0 + 150 * DAY)).toBe(0);
  });

  it("reconstructs positions from fills", () => {
    const f = [fill({ time: 10, side: "B", startPosition: 2 }), fill({ time: 20, side: "A", startPosition: 3, sz: 3 })];
    expect(positionAt(f, "BTC", 5)).toBe(2);
    expect(positionAt(f, "BTC", 15)).toBe(3);
    expect(positionAt(f, "BTC", 25)).toBe(0);
  });
});

describe("smart money series", () => {
  // Each group holds a long position most of the time (opens, keeps a day, closes).
  const group = (k: number): SmartWallet => ({ address: `0x${k}`, group: `g${k}`, fills: roundTrips(400, (j) => (j % 3 === 0 ? -5 : 10), T0, DAY / 2), funding: [], role: "trader" });

  it("is missing when fewer than the minimum independent groups qualify", () => {
    const wallets = [group(1), group(2), { ...group(3), address: "0x3b", group: "g1" }];
    const s = smartMoneySeries(wallets, "BTC", T0 + 150 * DAY, T0 + 152 * DAY, 3);
    expect(s["sm.net"].points).toHaveLength(0); // two independent groups only (g1 has two wallets)
  });

  it("produces bounded direction and agreement with enough groups and ignores market makers", () => {
    const wallets = [1, 2, 3, 4, 5].map(group);
    const s = smartMoneySeries([...wallets, { ...group(6), role: "market_maker" }], "BTC", T0 + 150 * DAY, T0 + 152 * DAY, 5);
    expect(s["sm.net"].points.length).toBeGreaterThan(0);
    for (const p of s["sm.net"].points) expect(Math.abs(p.v)).toBeLessThanOrEqual(1);
    for (const p of s["sm.agree"].points) expect(p.v).toBeGreaterThanOrEqual(0.5);
    expect(smartMoneySeries(wallets.slice(0, 4), "BTC", T0 + 150 * DAY, T0 + 152 * DAY, 5)["sm.net"].points).toHaveLength(0);
  });
});
