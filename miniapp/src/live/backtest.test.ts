import { describe, expect, it } from "vitest";
import { bucketStats, evaluateTools, sampleSeries, type Sample } from "./backtest";
import type { TfAnalysis } from "./indicators";
import type { TfSignal } from "./signal";
import type { ToolKey, ToolReading } from "./tools";
import type { Candle } from "./types";

const H = 3_600_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 6);

function candles(n: number): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const c = 100 + 10 * Math.sin(i / 9) + i * 0.05;
    return { t: T0 + i * H, o: c - 0.2, h: c + 0.5, l: c - 0.5, c, quoteVol: 1000, takerBuyQuoteVol: 500, closed: true };
  });
}

const sig = (score: number): TfSignal => ({ tf: "1h", score, direction: score >= 25 ? "LONG" : score <= -25 ? "SHORT" : "NEUTRAL", strength: Math.abs(score), grade: Math.abs(score) > 50 ? "strong" : Math.abs(score) >= 25 ? "moderate" : "weak", reasons: [] });
const A = {} as TfAnalysis;
function sample(t: number, score: number, r: number, readings: ToolReading[] = []): Sample {
  return { t, a: A, readings, base: sig(score), signal: sig(score), r };
}

describe("sampleSeries", () => {
  it("steps by the horizon from index 119 and measures the forward return", () => {
    const c = candles(400);
    const s = sampleSeries("1h", c, null, null, false, []);
    expect(s[0]?.t).toBe(c[119]?.t);
    expect((s[1]?.t as number) - (s[0]?.t as number)).toBe(24 * H);
    expect(s[0]?.r).toBeCloseTo((c[143]?.c as number) / (c[119]?.c as number) - 1, 12);
    expect(s.length).toBe(Math.floor((400 - 1 - 119 - 24) / 24) + 1);
    expect(s[0]?.readings).toHaveLength(6);
  });
  it("cuts higher-tf candles at the evaluation time", () => {
    const c = candles(400);
    const higher = Array.from({ length: 200 }, (_, i) => ({ ...(c[0] as Candle), t: T0 + i * 4 * H, c: 100 + i }));
    const s = sampleSeries("1h", c, higher, null, false, []);
    // At index 119 the evaluation time is T0+120h: higher candles closing by then are t ≤ T0+116h → 30 candles (< 60) → no opinion.
    expect(s[0]?.readings[0]?.label).toBe("none");
  });
});

describe("bucketStats", () => {
  const now = T0 + 400 * DAY;
  const all = Array.from({ length: 200 }, (_, i) => sample(T0 + i * DAY, 0, i % 2 ? 0.01 : -0.01));
  it("hit, base, edge, z → edge verdict", () => {
    const longs = Array.from({ length: 100 }, (_, i) => sample(T0 + i * DAY, 60, i < 60 ? 0.02 : -0.01));
    const b = bucketStats(longs, all, "LONG", now);
    expect(b).toMatchObject({ n: 100, hit: 0.6, base: 0.5, verdict: "edge" });
    expect(b.edge).toBeCloseTo(0.1, 12);
    expect(b.avgMovePct).toBeCloseTo((60 * 2 - 40) / 100, 10);
  });
  it("too few → few; no edge → none", () => {
    expect(bucketStats(Array.from({ length: 25 }, () => sample(T0, 60, 0.01)), all, "LONG", now).verdict).toBe("few");
    const flat = Array.from({ length: 100 }, (_, i) => sample(T0 + i * DAY, 60, i < 51 ? 0.01 : -0.01));
    expect(bucketStats(flat, all, "LONG", now).verdict).toBe("none");
  });
  it("SHORT hits on falling prices", () => {
    const shorts = Array.from({ length: 40 }, (_, i) => sample(T0 + i * DAY, -60, -0.01));
    expect(bucketStats(shorts, all, "SHORT", now).hit).toBe(1);
  });
  it("recent counts only the last 90 days", () => {
    const longs = Array.from({ length: 100 }, (_, i) => sample(T0 + i * 4 * DAY, 60, 0.01));
    expect(bucketStats(longs, all, "LONG", now).recent.n).toBe(longs.filter((s) => s.t >= now - 90 * DAY).length);
  });
});

describe("evaluateTools", () => {
  const rd = (key: ToolKey, vote: number): ToolReading => ({ key, vote, value: 0, label: vote > 0 ? "bull" : "bear" });
  it("accepts a tool whose agreement predicts wins, rejects noise", () => {
    const samples: Sample[] = [];
    for (let i = 0; i < 1600; i++) {
      const agree = i % 2 === 0;
      const win = agree ? i % 20 < 14 : (i - 1) % 20 < 9; // 70 % vs 45 %
      samples.push(sample(T0 + i * H, 60, win ? 0.01 : -0.01, [rd("flow", agree ? 1 : -1), rd("htf", Math.floor(i / 20) % 2 ? 1 : -1)]));
    }
    const res = evaluateTools({ X: { "1h": samples } }).results;
    expect(res.find((r) => r.tool === "flow" && r.tf === "1h")?.accepted).toBe(true);
    expect(res.find((r) => r.tool === "htf" && r.tf === "1h")?.accepted).toBe(false);
  });
});

describe("review fixes", () => {
  const now = T0 + 400 * DAY;
  it("pooled buckets count co-timed coins once for significance", () => {
    // 20 coins × 40 shared timestamps, 60 % wins: n = 800 would pass, 40 clusters must not.
    const xs: Sample[] = [];
    for (let k = 0; k < 40; k++) for (let c = 0; c < 20; c++) xs.push(sample(T0 + k * DAY, 60, k < 24 ? 0.01 : -0.01));
    const all = xs.map((x) => ({ ...x }));
    const b = bucketStats(xs, all.map((x, i) => ({ ...x, r: i % 2 ? 0.01 : -0.01 })), "LONG", now);
    expect(b.n).toBe(800);
    expect(b.nEff).toBe(40);
    expect(b.verdict).toBe("none");
  });
  it("skips a sample whose horizon spans a gap in the candles", () => {
    const c = candles(400).filter((_, i) => i !== 130); // gap inside the first horizon
    const s = sampleSeries("1h", c, null, null, false, []);
    expect(s[0]?.t).not.toBe(c[119]?.t);
  });
});
