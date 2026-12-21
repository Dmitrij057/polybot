import { describe, expect, it } from "vitest";
import { liveRu as L } from "../i18n/live-ru";
import type { Bucket, StatsFile } from "./backtest";
import type { TfSignal } from "./signal";
import { statFor, verdictsByTf } from "./stats";

const b = (n: number, verdict: Bucket["verdict"] = "edge"): Bucket => ({ n, nEff: n, hit: 0.58, base: 0.52, edge: 0.06, avgMovePct: 2.1, verdict, recent: { n: 5, hit: 0.6, base: 0.5 } });
const file = (coinN: number, accepted: string[] = []): StatsFile => ({
  generatedAt: "2026-12-21T00:00:00Z",
  acceptedTools: { "1h": accepted as never },
  horizons: { "15m": "4h", "1h": "24h", "4h": "3d", "1d": "7d" },
  pooled: { "1h": { LONG: { strong: b(1240) } } },
  coins: { BTC: { "1h": { LONG: { strong: b(coinN, "none") } } } },
  errors: {},
});
const sig = (score: number): TfSignal => ({ tf: "1h", score, direction: score >= 25 ? "LONG" : score <= -25 ? "SHORT" : "NEUTRAL", strength: Math.abs(score), grade: Math.abs(score) > 50 ? "strong" : "moderate", reasons: [] });

describe("statFor", () => {
  it("uses the coin bucket when it has ≥ 30 samples", () => {
    expect(statFor(file(40), "BTC", "1h", sig(60), [])).toMatchObject({ scope: "coin", horizon: "24h", bucket: { n: 40 } });
  });
  it("falls back to the pool", () => {
    expect(statFor(file(10), "BTC", "1h", sig(60), [])).toMatchObject({ scope: "pool", bucket: { n: 1240 } });
    expect(statFor(file(10), "ETH", "1h", sig(60), [])?.scope).toBe("pool");
  });
  it("null for neutral, a missing file or a different accepted-tool set", () => {
    expect(statFor(file(40), "BTC", "1h", sig(0), [])).toBeNull();
    expect(statFor(null, "BTC", "1h", sig(60), [])).toBeNull();
    expect(statFor(file(40, ["htf"]), "BTC", "1h", sig(60), [])).toBeNull();
    expect(statFor(file(40), "BTC", "4h", sig(60), [])).toBeNull();
  });
  it("null when the shown signal points elsewhere than the technical one", () => {
    expect(statFor(file(40), "BTC", "1h", sig(60), [], sig(10))).toBeNull();
    expect(statFor(file(40), "BTC", "1h", sig(60), [], sig(30))?.scope).toBe("coin");
    expect(verdictsByTf(file(40), "BTC", { "1h": sig(60) }, {}, { "1h": sig(0) })).toEqual({});
  });
  it("verdictsByTf collects per-tf verdicts", () => {
    expect(verdictsByTf(file(40), "BTC", { "1h": sig(60) }, {})).toEqual({ "1h": "none" });
  });
});

describe("stat copy", () => {
  it("edge", () => {
    const s = L.stat.edge(b(1240), "LONG", "24h", "coin");
    expect(s).toMatch(/^Исторически: верно в 58 % из 1\s240 случаев \(рынок сам — 52 %\), в среднем \+2,1 % за 24 ч$/);
    expect(L.stat.edge(b(1240), "LONG", "24h", "pool")).toContain("по всем монетам");
  });
  it("none and few", () => {
    expect(L.stat.none(b(1240, "none"), "LONG", "24h", "coin")).toContain("не лучше рынка");
    expect(L.stat.few).toBe("Мало истории для оценки");
    expect(L.stat.none(b(54, "none"), "SHORT", "7d", "coin")).toMatch(/54 случая$/);
    expect(L.stat.none(b(21, "none"), "SHORT", "7d", "coin")).toMatch(/21 случай$/);
  });
});

describe("malformed files", () => {
  it("a bucket without numbers is ignored, broken report rows are skipped", async () => {
    const { toolEffect } = await import("./stats");
    const f = file(40);
    (f.coins.BTC!["1h"]!.LONG as Record<string, unknown>).strong = { verdict: "edge" };
    (f.pooled["1h"]!.LONG as Record<string, unknown>).strong = null;
    expect(statFor(f, "BTC", "1h", sig(60), [])).toBeNull();
    expect(toolEffect({ generatedAt: "", results: [null, { tool: "htf", tf: "1h" }] as never }, "htf", "1h")).toBeNull();
  });
});
