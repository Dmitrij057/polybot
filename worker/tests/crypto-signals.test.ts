import { describe, expect, it } from "vitest";
import type { Evaluation } from "../src/crypto/indicators.js";
import { buildCandidate, createSignal, isCandidate, reconcileSignals, signalKey } from "../src/crypto/market-signals.js";
import type { FactorId } from "../src/crypto/config.js";
import type { FactorResult, SignalCandidate, Vote } from "../src/crypto/types.js";
import { C_NOW, cryptoConfig } from "./fixtures/crypto.js";

const cfg = cryptoConfig();
const HOUR = 3_600_000;

function factor(id: FactorId, triggered: boolean, direction: Vote = 0, strength = 0.75): FactorResult {
  return { id, available: true, triggered, direction: triggered ? direction : 0, strength: triggered ? strength : 0, value: 1, threshold: 1, metrics: { returnPct: 0.02, z: 3, sigmaPct: 0.005, samples: 80, ratio: 3, changePct: 0.03, rate8h: 0.001, takerBuyShare: 0.6 }, note: null, source: "test" };
}

function evaluation(factors: FactorResult[], over: Partial<Evaluation> = {}): Evaluation {
  const all: FactorId[] = ["PRICE_MOVE", "VOLUME_SPIKE", "OI_CHANGE", "FUNDING_EXTREME", "TAKER_IMBALANCE"];
  const full = all.map((id) => factors.find((f) => f.id === id) ?? factor(id, false));
  return { asset: "BTC", timeframe: "1h", stale: false, price: 100_000, priceSource: "test", windowEnd: C_NOW - 120_001, windowReturn: 0.02, windowSigma: 0.005, factors: full, ...over };
}

describe("buildCandidate", () => {
  it("never creates a signal from a price move alone", () => {
    const r = buildCandidate(evaluation([factor("PRICE_MOVE", true, 1, 1)]), cfg);
    expect(isCandidate(r)).toBe(false);
    expect(r).toMatchObject({ reason: "not_enough_factors" });
  });

  it("price move + abnormal volume → bullish signal with transparent points", () => {
    const r = buildCandidate(evaluation([factor("PRICE_MOVE", true, 1, 1), factor("VOLUME_SPIKE", true, 0, 1)]), cfg);
    expect(isCandidate(r)).toBe(true);
    const c = r as SignalCandidate;
    expect(c.direction).toBe("BULLISH");
    expect(c.score).toBe(45); // (20×1 + 25×1) / 100
    expect(c.factors.map((f) => f.role).sort()).toEqual(["neutral", "support"]);
    expect(c.factors.reduce((s, f) => s + f.points, 0)).toBeCloseTo(45, 5);
    expect(c.factors.every((f) => f.explanation.length > 10)).toBe(true);
  });

  it("bearish when OI grows with falling price and funding is not against", () => {
    const r = buildCandidate(evaluation([factor("PRICE_MOVE", true, -1), factor("OI_CHANGE", true, -1), factor("TAKER_IMBALANCE", true, -1)]), cfg);
    expect(r).toMatchObject({ direction: "BEARISH" });
  });

  it("subtracts opposing factors at half weight", () => {
    const r = buildCandidate(
      evaluation([factor("PRICE_MOVE", true, 1, 1), factor("VOLUME_SPIKE", true, 0, 1), factor("OI_CHANGE", true, 1, 1), factor("FUNDING_EXTREME", true, -1, 0.5)]),
      cfg,
    ) as SignalCandidate;
    // bull 20+25=45, neutral 25, bear 15×0.5=7.5 → 45+25−3.75 = 66.25 → 66
    expect(r.score).toBe(66);
    expect(r.strength).toBe("STRONG");
    expect(r.factors.find((f) => f.id === "FUNDING_EXTREME")?.role).toBe("against");
  });

  it("rejects conflicting factors", () => {
    const r = buildCandidate(evaluation([factor("PRICE_MOVE", true, 1, 1), factor("OI_CHANGE", true, -1, 1), factor("TAKER_IMBALANCE", true, -1, 0.5)]), cfg);
    expect(r).toMatchObject({ reason: "conflict" });
  });

  it("rejects stale data and missing price", () => {
    const fs = [factor("PRICE_MOVE", true, 1), factor("VOLUME_SPIKE", true, 0)];
    expect(buildCandidate(evaluation(fs, { stale: true }), cfg)).toMatchObject({ reason: "stale" });
    expect(buildCandidate(evaluation(fs, { price: null }), cfg)).toMatchObject({ reason: "no_data" });
  });

  it("rejects neutral-only factors and low scores; thresholds are configurable", () => {
    expect(buildCandidate(evaluation([factor("VOLUME_SPIKE", true, 0), factor("OI_CHANGE", true, 0)]), cfg)).toMatchObject({ reason: "no_direction" });
    const weak = evaluation([factor("PRICE_MOVE", true, 1, 0.5), factor("TAKER_IMBALANCE", true, 1, 0.5)]); // 10 + 7.5
    expect(buildCandidate(weak, cfg)).toMatchObject({ reason: "low_score" });
    expect(isCandidate(buildCandidate(weak, cryptoConfig({ CRYPTO_MIN_SIGNAL_SCORE: 10 })))).toBe(true);
    expect(buildCandidate(evaluation([factor("PRICE_MOVE", true, 1), factor("VOLUME_SPIKE", true, 0)]), cryptoConfig({ CRYPTO_MIN_FACTORS: 3 }))).toMatchObject({ reason: "not_enough_factors" });
  });

  it("lists unavailable factors (they lower the attainable score)", () => {
    const ev = evaluation([factor("PRICE_MOVE", true, 1, 1), factor("VOLUME_SPIKE", true, 0, 1)]);
    const oi = ev.factors.find((f) => f.id === "OI_CHANGE") as FactorResult;
    oi.available = false;
    const c = buildCandidate(ev, cfg) as SignalCandidate;
    expect(c.unavailableFactors).toEqual(["OI_CHANGE"]);
    const s = createSignal(c, C_NOW, cfg);
    expect(s.explanation.some((l) => l.includes("Нет актуальных данных"))).toBe(true);
  });
});

function candidate(over: Partial<SignalCandidate> = {}): SignalCandidate {
  const c = buildCandidate(evaluation([factor("PRICE_MOVE", true, 1, 1), factor("VOLUME_SPIKE", true, 0, 1)]), cfg) as SignalCandidate;
  return { ...c, ...over };
}

describe("reconcileSignals: dedup and lifecycle", () => {
  it("creates once, then only confirms on later runs (no duplicates)", () => {
    const r1 = reconcileSignals([], [candidate()], { BTC: 100_000 }, C_NOW, cfg);
    expect(r1.created).toHaveLength(1);
    const s = r1.created[0]!;
    expect(s).toMatchObject({ status: "ACTIVE", key: signalKey("BTC", "1h", "BULLISH"), detectedPrice: 100_000, confirmations: 1 });
    expect(s.validUntil).toBe(C_NOW + 2 * HOUR);

    const r2 = reconcileSignals(r1.signals, [candidate({ windowEnd: C_NOW + 5 * 60_000 })], { BTC: 100_100 }, C_NOW + 5 * 60_000, cfg);
    expect(r2.created).toHaveLength(0);
    expect(r2.confirmed).toEqual([s.id]);
    expect(r2.signals.filter((x) => x.status === "ACTIVE")).toHaveLength(1);
    expect(r2.signals[0]?.confirmations).toBe(2);
    expect(r2.signals[0]?.validUntil).toBe(C_NOW + 5 * 60_000 + 2 * HOUR);
  });

  it("re-confirmation never extends a signal past its maximum lifetime", () => {
    let signals = reconcileSignals([], [candidate()], { BTC: 100_000 }, C_NOW, cfg).signals;
    for (let m = 30; m <= 230; m += 30) signals = reconcileSignals(signals, [candidate({ windowEnd: C_NOW + m * 60_000 })], { BTC: 100_000 }, C_NOW + m * 60_000, cfg).signals;
    expect(signals[0]?.validUntil).toBeLessThanOrEqual(C_NOW + 4 * HOUR);
  });

  it("expires and then mutes the same key for the cooldown", () => {
    const s = reconcileSignals([], [candidate()], { BTC: 100_000 }, C_NOW, cfg).signals;
    const t1 = C_NOW + 2 * HOUR + 60_000;
    const r = reconcileSignals(s, [candidate({ windowEnd: t1 })], { BTC: 100_000 }, t1, cfg);
    expect(r.signals[0]?.status).toBe("EXPIRED");
    expect(r.created).toHaveLength(0);
    expect(r.suppressed).toEqual([{ key: "BTC:1h:BULLISH", reason: "cooldown" }]);
    const t2 = C_NOW + 3 * HOUR + 60_000;
    expect(reconcileSignals(r.signals, [candidate({ windowEnd: t2 })], { BTC: 100_000 }, t2, cfg).created).toHaveLength(1);
  });

  it("the same candle window never creates two signals", () => {
    const s = reconcileSignals([], [candidate()], { BTC: 100_000 }, C_NOW, cfg).signals;
    s[0]!.status = "EXPIRED";
    s[0]!.endedAt = C_NOW - 10 * HOUR;
    const r = reconcileSignals(s, [candidate()], { BTC: 100_000 }, C_NOW + 60_000, cfg);
    expect(r.created).toHaveLength(0);
    expect(r.suppressed[0]?.reason).toBe("same_window");
  });

  it("invalidates when price moves against beyond the invalidation level", () => {
    const s = reconcileSignals([], [candidate()], { BTC: 100_000 }, C_NOW, cfg).signals;
    expect(s[0]!.invalidationPrice).toBeCloseTo(100_000 * (1 - 0.01), 3); // 2σ, σ = 0.5%
    const r = reconcileSignals(s, [], { BTC: 98_900 }, C_NOW + 10 * 60_000, cfg);
    expect(r.signals[0]).toMatchObject({ status: "INVALIDATED", statusReason: "price_against" });
  });

  it("an opposite signal on the same asset/timeframe invalidates the active one", () => {
    const s = reconcileSignals([], [candidate()], { BTC: 100_000 }, C_NOW, cfg).signals;
    const bear = { ...candidate(), direction: "BEARISH" as const, windowEnd: C_NOW + 5 * 60_000 };
    const r = reconcileSignals(s, [bear], { BTC: 100_000 }, C_NOW + 5 * 60_000, cfg);
    expect(r.created).toHaveLength(1);
    expect(r.signals.find((x) => x.direction === "BULLISH")).toMatchObject({ status: "INVALIDATED", statusReason: "opposite_signal" });
    expect(r.signals.filter((x) => x.status === "ACTIVE")).toHaveLength(1);
  });

  it("different timeframes and assets are independent", () => {
    const r = reconcileSignals([], [candidate(), candidate({ timeframe: "4h" }), candidate({ asset: "ETH" })], { BTC: 100_000, ETH: 4000 }, C_NOW, cfg);
    expect(r.created.map((s) => s.key).sort()).toEqual(["BTC:1h:BULLISH", "BTC:4h:BULLISH", "ETH:1h:BULLISH"]);
  });

  it("records direction-adjusted outcomes once, and marks missed horizons", () => {
    let signals = reconcileSignals([], [candidate()], { BTC: 100_000 }, C_NOW, cfg).signals;
    signals = reconcileSignals(signals, [], { BTC: 101_000 }, C_NOW + HOUR + 60_000, cfg).signals;
    const o1 = signals[0]!.outcomes.find((o) => o.horizon === "1h")!;
    expect(o1.changePct).toBeCloseTo(0.01, 6);
    expect(o1.price).toBe(101_000);
    signals = reconcileSignals(signals, [], { BTC: 50_000 }, C_NOW + HOUR + 120_000, cfg).signals;
    expect(signals[0]!.outcomes.find((o) => o.horizon === "1h")!.price).toBe(101_000); // not overwritten
    signals = reconcileSignals(signals, [], { BTC: 100_000 }, C_NOW + 31 * HOUR, cfg).signals; // 24h + 6h tolerance passed
    expect(signals[0]!.outcomes.find((o) => o.horizon === "24h")).toMatchObject({ missed: true, price: null });
  });

  it("keeps history bounded but never drops active signals", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...createSignal(candidate({ windowEnd: i }), C_NOW - (i + 10) * HOUR, cfg), status: "EXPIRED" as const, endedAt: C_NOW - i * HOUR }));
    const r = reconcileSignals(many, [candidate({ asset: "SOL" })], { SOL: 200 }, C_NOW, cryptoConfig({ CRYPTO_MAX_SIGNALS: 5 }));
    expect(r.signals).toHaveLength(5);
    expect(r.signals.some((s) => s.asset === "SOL" && s.status === "ACTIVE")).toBe(true);
  });
});
