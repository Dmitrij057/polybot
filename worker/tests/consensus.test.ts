import { describe, expect, it } from "vitest";
import { computeConsensus, type WalletQuality } from "../src/consensus.js";
import { collapseSignals } from "../src/engine.js";
import type { Signal } from "../src/types.js";
import { NOW_SEC, testConfig, TOKEN_NO, trade, W } from "./fixtures/mocks.js";

const cfg = testConfig();
const q = (score: number, category: WalletQuality["category"] = "EXPERT"): WalletQuality => ({ score, category, name: null });
const wallets = new Map<string, WalletQuality>([
  [W.a, q(90, "ELITE")],
  [W.b, q(80)],
  [W.c, q(75)],
  [W.d, q(70)],
  [W.noob, q(20, "UNVERIFIED")],
]);

const yes = (wallet: string, usd: number, minutesAgo: number, tx?: string) =>
  trade({ wallet, size: usd / 0.64, price: 0.64, ts: NOW_SEC - minutesAgo * 60, tx });
const no = (wallet: string, usd: number, minutesAgo: number) =>
  trade({ wallet, size: usd / 0.36, price: 0.36, ts: NOW_SEC - minutesAgo * 60, asset: TOKEN_NO, outcome: "No", outcomeIndex: 1 });

describe("smart money consensus", () => {
  it("detects several wallets on the same market and direction", () => {
    const trades = [yes(W.a, 12_500, 50), yes(W.b, 8_200, 30), yes(W.c, 15_000, 10)];
    const c = computeConsensus(trades[0]!, trades, wallets, cfg, NOW_SEC);
    expect(c.uniqueWallets).toBe(3);
    expect(c.combinedUsd).toBeCloseTo(35_700, 0);
    expect(c.level === "STRONG" || c.level === "EMERGING").toBe(true);
    expect(c.score).toBeGreaterThan(40);
  });

  it("counts repeated buys of one wallet as a single vote", () => {
    const trades = [yes(W.a, 5000, 50, "0x1"), yes(W.a, 5000, 40, "0x2"), yes(W.a, 5000, 30, "0x3")];
    const c = computeConsensus(trades[0]!, trades, wallets, cfg, NOW_SEC);
    expect(c.uniqueWallets).toBe(1);
    expect(c.participants[0]?.trades).toBe(3);
    expect(c.level).toBe("NONE");
    expect(c.score).toBe(0);
  });

  it("ignores unverified wallets and trades outside the window", () => {
    const trades = [yes(W.a, 10_000, 10), yes(W.noob, 50_000, 10), yes(W.b, 10_000, 60 * 30)];
    const c = computeConsensus(trades[0]!, trades, wallets, cfg, NOW_SEC);
    expect(c.uniqueWallets).toBe(1);
  });

  it("opposite positions reduce the consensus score", () => {
    const support = [yes(W.a, 10_000, 30), yes(W.b, 10_000, 20), yes(W.c, 10_000, 10)];
    const clean = computeConsensus(support[0]!, support, wallets, cfg, NOW_SEC);
    const contested = computeConsensus(support[0]!, [...support, no(W.d, 20_000, 15)], wallets, cfg, NOW_SEC);
    expect(contested.opposing.uniqueWallets).toBe(1);
    expect(contested.score).toBeLessThan(clean.score);
  });

  it("a wallet on both sides counts only on its dominant side", () => {
    const trades = [yes(W.a, 10_000, 30), yes(W.b, 2_000, 20), no(W.b, 9_000, 10)];
    const c = computeConsensus(trades[0]!, trades, wallets, cfg, NOW_SEC);
    expect(c.uniqueWallets).toBe(1);
    expect(c.opposing.uniqueWallets).toBe(1);
  });

  it("a wallet holding both YES and NO is a hedge and votes for neither side", () => {
    const trades = [yes(W.a, 10_000, 30), yes(W.b, 10_000, 20), yes(W.c, 8_000, 15), no(W.c, 6_000, 10)];
    const c = computeConsensus(trades[0]!, trades, wallets, cfg, NOW_SEC);
    expect(c.uniqueWallets).toBe(2);
    expect(c.participants.map((p) => p.wallet)).not.toContain(W.c);
    expect(c.opposing.uniqueWallets).toBe(0);
  });

  it("several wallets on opposite sides never form strong consensus", () => {
    const trades = [yes(W.a, 20_000, 30), yes(W.b, 20_000, 25), yes(W.c, 20_000, 20), no(W.d, 20_000, 15), no(W.noob, 50_000, 10)];
    const strongOpp = new Map(wallets).set(W.d, q(90, "ELITE")).set(W.e, q(85));
    const c = computeConsensus(trades[0]!, [...trades, no(W.e, 20_000, 5)], strongOpp, cfg, NOW_SEC);
    expect(c.uniqueWallets).toBe(3);
    expect(c.opposing.uniqueWallets).toBe(2);
    expect(["NONE", "EMERGING"]).toContain(c.level);
  });

  it("many buys of one wallet are one vote and no consensus", () => {
    const trades = [1, 2, 3, 4, 5].map((i) => yes(W.a, 30_000, i * 5, `0xrep${i}`));
    const c = computeConsensus(trades[0]!, trades, wallets, cfg, NOW_SEC);
    expect(c.uniqueWallets).toBe(1);
    expect(c.participants[0]?.trades).toBe(5);
    expect(c.level).toBe("NONE");
    expect(c.score).toBe(0);
  });

  it("huge volume from two wallets is not 'very strong'", () => {
    const trades = [yes(W.a, 900_000, 20), yes(W.b, 800_000, 10)];
    const c = computeConsensus(trades[0]!, trades, wallets, cfg, NOW_SEC);
    expect(c.level).not.toBe("VERY_STRONG");
    expect(c.level).not.toBe("STRONG");
  });

  it("four tight, high-quality wallets form very strong consensus", () => {
    const trades = [yes(W.a, 40_000, 25), yes(W.b, 30_000, 20), yes(W.c, 30_000, 15), yes(W.d, 30_000, 5)];
    const c = computeConsensus(trades[0]!, trades, wallets, cfg, NOW_SEC);
    expect(c.level).toBe("VERY_STRONG");
  });

  it("collapses same-market signals of one run into one consensus alert", () => {
    const mk = (id: string, score: number, groupKey: string | null): Signal =>
      ({ id, tradeKey: id, score, usd: 1000, kind: "TRADE", consensus: groupKey ? { groupKey, level: "STRONG" } : null, relatedTradeKeys: [] }) as unknown as Signal;
    const out = collapseSignals([mk("a", 70, "g1"), mk("b", 80, "g1"), mk("c", 66, "g1"), mk("d", 75, null)]);
    expect(out).toHaveLength(2);
    const merged = out.find((s) => s.kind === "CONSENSUS");
    expect(merged?.id).toBe("b");
    expect(merged?.relatedTradeKeys.sort()).toEqual(["a", "c"]);
  });
});
