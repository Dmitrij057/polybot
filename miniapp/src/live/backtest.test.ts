import { describe, expect, it } from "vitest";
import { bucketStats, buildStats, sampleMarket, type Sample } from "./backtest";
import { COINS } from "./coins";
import type { ModelFile, TfSignal } from "./signal";
import type { Candle } from "./types";

const H = 3_600_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 6);

const candles = (n: number, seed = 0): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const c = 100 + 10 * Math.sin(i / (9 + seed)) + i * 0.05;
    return { t: T0 + i * H, o: c - 0.2, h: c + 0.5, l: c - 0.5, c, quoteVol: 1000, takerBuyQuoteVol: 500, closed: true };
  });
const market = (n: number) => new Map(COINS.map((c, i) => [c.id, candles(n, i)]));

const sig = (score: number): TfSignal => ({ tf: "1h", score, direction: score >= 25 ? "LONG" : score <= -25 ? "SHORT" : "NEUTRAL", strength: Math.abs(score), reasons: [] });
const sample = (t: number, score: number, r: number): Sample => ({ t, signal: sig(score), r });

describe("sampleMarket", () => {
  it("evaluates every coin at the same closed candle and measures the forward return", () => {
    const m = market(400);
    const s = sampleMarket("1h", m, 24, 0, Infinity);
    const btc = s.filter((x) => x.coin === "BTC");
    const c = m.get("BTC") as Candle[];
    const i = c.findIndex((x) => x.t === btc[0]?.t);
    expect(i).toBeGreaterThanOrEqual(119);
    expect(btc[0]?.r).toBeCloseTo((c[i + 24]?.c as number) / (c[i]?.c as number) - 1, 12);
    expect((btc[1]?.t as number) - (btc[0]?.t as number)).toBe(24 * H);
    expect(s.filter((x) => x.t === btc[0]?.t)).toHaveLength(COINS.length);
  });
  it("respects the time range", () => {
    const s = sampleMarket("1h", market(400), 24, T0 + 200 * H, T0 + 300 * H);
    expect(s.length).toBeGreaterThan(0);
    expect(s.every((x) => x.t >= T0 + 200 * H && x.t < T0 + 300 * H)).toBe(true);
  });
  it("never looks past the evaluated candle", () => {
    const a = market(400);
    const b = new Map([...a].map(([id, c]) => [id, c.map((x, i) => (i > 200 ? { ...x, c: x.c * 3 } : x))]));
    const upTo = T0 + 176 * H; // horizon ends before the changed candles
    expect(sampleMarket("1h", b, 24, 0, upTo)).toEqual(sampleMarket("1h", a, 24, 0, upTo));
  });
  it("skips a coin whose window or horizon spans a gap", () => {
    const m = market(400);
    m.set("SOL", (m.get("SOL") as Candle[]).filter((_, i) => i !== 130));
    const s = sampleMarket("1h", m, 24, T0 + 119 * H, T0 + 245 * H);
    expect(s.some((x) => x.coin === "SOL")).toBe(false);
    expect(s.some((x) => x.coin === "BTC")).toBe(true);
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
  it("coins that move together do not count as independent evidence", () => {
    // 20 coins × 40 moments, 60 % wins. Together: 40 observations → none. Independent coins: 800 → edge.
    const together: Sample[] = [];
    const apart: Sample[] = [];
    for (let k = 0; k < 40; k++)
      for (let c = 0; c < 20; c++) {
        together.push(sample(T0 + k * DAY, 60, k < 24 ? 0.01 : -0.01));
        apart.push(sample(T0 + k * DAY, 60, (c + k) % 5 < 3 ? 0.01 : -0.01));
      }
    const base = together.map((x, i) => ({ ...x, r: i % 2 ? 0.01 : -0.01 }));
    expect(bucketStats(together, base, "LONG", now)).toMatchObject({ n: 800, nEff: 40, verdict: "none" });
    expect(bucketStats(apart, base, "LONG", now).verdict).toBe("edge");
  });
  it("recent counts only the last 90 days", () => {
    const longs = Array.from({ length: 100 }, (_, i) => sample(T0 + i * 4 * DAY, 60, 0.01));
    expect(bucketStats(longs, all, "LONG", now).recent.n).toBe(longs.filter((s) => s.t >= now - 90 * DAY).length);
  });
});

describe("buildStats", () => {
  const model: ModelFile = { id: "m1", versions: { "1h": [{ from: T0 + 200 * H, bias: 0.1, w: { run: 0, btcStretch: 0, calm: 0, shake: 0, ethBtc: 0 } }] } };
  const file = buildStats({ "1h": sampleMarket("1h", market(400), 24, 0, Infinity) }, T0 + 400 * H, model, { WIF: "HTTP 500" });
  it("scores each moment only with weights known by then", () => {
    const n = file.pooled["1h"]?.LONG?.n ?? 0;
    const all = sampleMarket("1h", market(400), 24, 0, Infinity);
    expect(n).toBe(all.filter((x) => x.t + H >= T0 + 200 * H).length);
    expect(n).toBeLessThan(all.length);
  });
  it("names the model it measured, the horizon and the failed coins", () => {
    expect(file).toMatchObject({ model: "m1", horizons: { "1h": "24h" }, errors: { WIF: "HTTP 500" } });
    expect(file.coins.BTC?.["1h"]?.LONG?.n).toBeGreaterThan(0);
  });
});
