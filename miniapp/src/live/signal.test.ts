import { describe, expect, it } from "vitest";
import type { TfAnalysis } from "./indicators";
import { headline, scoreTf, type TfSignal } from "./signal";
import type { Derivatives } from "./types";

const bull: TfAnalysis = { tf: "1h", last: 110, trend: "up", ema20: 105, ema50: 100, rsi: 60, macdHist: 2, macdHistPrev: 1, atrPct: 1, bbPos: 0.5, volRatio: 2, lastBodySign: 1, support: 100, resistance: 120, change24hPct: 3 };
const bear: TfAnalysis = { ...bull, last: 90, trend: "down", ema20: 95, ema50: 100, rsi: 40, macdHist: -2, macdHistPrev: -1, volRatio: 2, lastBodySign: -1, change24hPct: -3 };
const deriv = (p: Partial<Derivatives>): Derivatives => ({ funding8h: null, nextFundingTime: null, hlFunding8h: null, oiUsd: null, oiChange24hPct: null, longShortRatio: null, longShortAt: null, fetchedAt: 0, errors: [], ...p });

describe("scoreTf", () => {
  it("bullish setup → strong LONG", () => {
    const s = scoreTf(bull, null);
    expect(s.direction).toBe("LONG");
    expect(s.score).toBeGreaterThan(50);
    expect(s.grade).toBe("strong");
  });
  it("crowded longs (high funding) lower the score", () => {
    expect(scoreTf(bull, deriv({ funding8h: 0.001 })).score).toBeLessThan(scoreTf(bull, null).score);
  });
  it("rising OI with rising price confirms", () => {
    expect(scoreTf({ ...bull, trend: "flat", rsi: 50, macdHist: 0, volRatio: null }, deriv({ oiChange24hPct: 5, funding8h: 0 })).score).toBeGreaterThan(0);
  });
  it("bearish mirror → SHORT", () => {
    const s = scoreTf(bear, null);
    expect(s.direction).toBe("SHORT");
    expect(s.score).toBeLessThan(-50);
  });
  it("no votes → NEUTRAL 0", () => {
    const flat: TfAnalysis = { ...bull, last: 100, trend: "flat", ema50: 100, rsi: 50, macdHist: 0, macdHistPrev: 0, volRatio: 1, bbPos: 0.5 };
    const s = scoreTf(flat, null);
    expect(s.score).toBe(0);
    expect(s.direction).toBe("NEUTRAL");
    expect(s.grade).toBe("weak");
  });
});

const sig = (tf: TfSignal["tf"], score: number): TfSignal => ({ tf, score, direction: score >= 25 ? "LONG" : score <= -25 ? "SHORT" : "NEUTRAL", strength: Math.abs(score), grade: "weak", reasons: [] });

describe("headline", () => {
  it("weights 15m 0.2, 1h 0.35, 4h 0.45", () => {
    const h = headline({ "15m": sig("15m", 80), "1h": sig("1h", 0), "4h": sig("4h", -40) });
    expect(h.score).toBe(-2);
    expect(h.direction).toBe("NEUTRAL");
  });
  it("renormalises when a timeframe is missing", () => {
    expect(headline({ "1h": sig("1h", 60), "4h": sig("4h", 60) }).score).toBe(60);
  });
  it("top reasons agree with the direction", () => {
    const h = headline({ "1h": scoreTf(bull, deriv({ funding8h: 0.001 })) });
    expect(h.direction).toBe("LONG");
    expect(h.topReasons.length).toBeLessThanOrEqual(3);
    expect(h.topReasons.every((r) => r.vote > 0)).toBe(true);
  });
});

describe("topReasons", () => {
  it("picks up to 3 reasons of the given timeframe that support its direction", async () => {
    const { topReasons } = await import("./signal");
    const s = scoreTf({ ...bear, tf: "4h" }, deriv({ funding8h: -0.001 }));
    expect(s.direction).toBe("SHORT");
    const r = topReasons(s);
    expect(r.length).toBeLessThanOrEqual(3);
    expect(r.every((x) => x.vote < 0)).toBe(true);
    expect(r[0]?.key).toBe("trend");
  });
  it("neutral signal lists the strongest non-zero reasons either way", async () => {
    const { topReasons } = await import("./signal");
    const mixed: TfSignal = { tf: "1d", score: 0, direction: "NEUTRAL", strength: 0, grade: "weak", reasons: [
      { key: "trend", weight: 30, vote: 0.5, value: 1 },
      { key: "rsi", weight: 12.5, vote: -1, value: 75 },
      { key: "bands", weight: 10, vote: 0, value: 0.5 },
    ] };
    expect(topReasons(mixed).map((x) => x.key)).toEqual(["trend", "rsi"]);
  });
});

describe("scoreTf with tools", () => {
  const r = (key: "htf" | "regime", vote: number, label: "up" | "range" | "trend" = "up") => ({ key, vote, value: 0, label });
  it("no accepted tools → same score as before", () => {
    expect(scoreTf(bull, null, { readings: [r("htf", -1)], accepted: [] }).score).toBe(scoreTf(bull, null).score);
  });
  it("accepted htf adds a weight-10 reason", () => {
    const flat: TfAnalysis = { ...bull, trend: "flat", last: 101, rsi: 50, macdHist: 0, volRatio: 1, bbPos: 0.5 };
    const s = scoreTf(flat, null, { readings: [r("htf", 1)], accepted: ["htf"] });
    expect(s.reasons.find((x) => x.key === "htf")).toMatchObject({ weight: 10, vote: 1 });
    expect(s.score).toBeGreaterThan(scoreTf(flat, null).score);
  });
  it("accepted regime range halves the trend vote and boosts bands", () => {
    const s = scoreTf({ ...bull, bbPos: 0.97 }, null, { readings: [r("regime", 0, "range")], accepted: ["regime"] });
    expect(s.reasons.find((x) => x.key === "trend")?.vote).toBe(0.5);
    expect(s.reasons.find((x) => x.key === "bands")?.vote).toBe(-0.75);
    expect(s.reasons.map((x) => x.key as string)).not.toContain("regime");
  });
});
