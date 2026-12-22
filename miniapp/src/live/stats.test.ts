import { describe, expect, it } from "vitest";
import { liveRu as L } from "../i18n/live-ru";
import type { Bucket, StatsFile } from "./backtest";
import type { TfSignal } from "./signal";
import { statFor, verdictsByTf } from "./stats";

const b = (n: number, over: Partial<Bucket> = {}): Bucket => ({ n, nEff: n, hit: 0.56, base: 0.5, edge: 0.06, avgMovePct: 0.21, verdict: "edge", recent: { n: 5, hit: 0.6, base: 0.5 }, ...over });
const file = (coin: Bucket, pool: Bucket = b(1240)): StatsFile => ({
  generatedAt: "2026-12-22T00:00:00Z",
  model: "m1",
  horizons: { "15m": "4h", day: "24h" },
  pooled: { day: { LONG: pool } },
  coins: { BTC: { day: { LONG: coin, SHORT: b(60, { hit: 0.5 }) } } },
  errors: {},
});
const sig = (score: number): TfSignal => ({ tf: "1h", score, direction: score >= 25 ? "LONG" : score <= -25 ? "SHORT" : "NEUTRAL", strength: Math.abs(score), reasons: [], other: null });

describe("statFor", () => {
  it("judges by all coins and adds the coin's own record", () => {
    const s = statFor(file(b(60, { hit: 0.6 })), "BTC", "1h", sig(60), "m1");
    expect(s).toMatchObject({ verdict: "edge", horizon: "24h", dir: "LONG", bucket: { n: 1240 } });
    expect(s?.coin?.n).toBe(120);
    expect(s?.coin?.hit).toBeCloseTo(0.55, 10);
  });
  it("1 hour and 4 hours share the record of the day signal", () => {
    expect(statFor(file(b(60)), "BTC", "4h", { ...sig(60), tf: "4h" }, "m1")?.bucket.n).toBe(1240);
  });
  it("no edge when the coin's own record contradicts the pool", () => {
    expect(statFor(file(b(200, { hit: 0.47 })), "BTC", "1h", sig(60), "m1")?.verdict).toBe("none");
    expect(statFor(file(b(20, { hit: 0.2 })), "BTC", "1h", sig(60), "m1")?.verdict).toBe("edge"); // 80 cases: too few to overrule
  });
  it("a coin without a record still gets the pooled statistic", () => {
    expect(statFor(file(b(60)), "ETH", "1h", sig(60), "m1")).toMatchObject({ verdict: "edge", coin: null });
  });
  it("null for neutral, a missing file, another timeframe or statistics of another model", () => {
    expect(statFor(file(b(60)), "BTC", "1h", sig(0), "m1")).toBeNull();
    expect(statFor(null, "BTC", "1h", sig(60), "m1")).toBeNull();
    expect(statFor(file(b(60)), "BTC", "15m", { ...sig(60), tf: "15m" }, "m1")).toBeNull();
    expect(statFor(file(b(60)), "BTC", "1h", sig(60), "m2")).toBeNull();
  });
  it("a bucket without numbers is ignored", () => {
    const f = file(b(60));
    (f.pooled.day as Record<string, unknown>).LONG = { verdict: "edge" };
    expect(statFor(f, "BTC", "1h", sig(60), "m1")).toBeNull();
  });
  it("verdictsByTf collects per-tf verdicts", () => {
    expect(verdictsByTf(file(b(200, { hit: 0.47 })), "BTC", { "1h": sig(60), "4h": { ...sig(0), tf: "4h" } }, "m1")).toEqual({ "1h": "none" });
  });
});

describe("stat copy", () => {
  const line = (over: Partial<Bucket>, coin: { n: number; hit: number; base: number } | null = null) => ({ bucket: b(1240, over), verdict: "edge" as const, horizon: "24h", dir: "LONG" as const, coin });
  it("edge", () => {
    expect(L.stat.edge(line({}), "BTC")).toMatch(/^На истории такой сигнал верен в 56,0 % случаев, рынок сам — 50,0 %\. Срок 24 ч, 1\s240 случаев по всем монетам\.$/);
    expect(L.stat.edge(line({}, { n: 412, hit: 0.553, base: 0.5 }), "BTC")).toContain("По BTC: 55,3 % против 50,0 %.");
  });
  it("none", () => {
    expect(L.stat.none(line({ hit: 0.5 }), "BTC")).toContain("не лучше рынка");
  });
  it("warns when the average move does not cover the fee", () => {
    expect(L.stat.fee(0.03, "4h")).toBe("Средний ход +0,03 % за 4 ч меньше комиссии (около 0,15 %): входить по каждому сигналу подряд невыгодно.");
    expect(L.stat.fee(0.3, "24h")).toBeNull();
  });
});
