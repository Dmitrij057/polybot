import { describe, expect, it } from "vitest";
import { bucketStats, buildStats, sampleMarket, sampleSetup, type Sample } from "./backtest";
import { COINS } from "./coins";
import type { ModelFile, TfSignal } from "./signal";
import { tape } from "./tape";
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

const sig = (score: number): TfSignal => ({ tf: "1h", score, direction: score >= 25 ? "LONG" : score <= -25 ? "SHORT" : "NEUTRAL", strength: Math.abs(score), reasons: [], other: null });
const sample = (t: number, score: number, r: number): Sample => ({ coin: "BTC", t, signal: sig(score), r });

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
  it("cases whose horizons overlap count once and as one group", () => {
    // 40 separate days, five overlapping cases in each, 60 % of the days won.
    const xs = Array.from({ length: 200 }, (_, i) => sample(T0 + Math.floor(i / 5) * 2 * DAY + (i % 5) * 5 * H, 60, Math.floor(i / 5) % 5 < 3 ? 0.01 : -0.01));
    const base = xs.map((x, i) => ({ ...x, r: i % 2 ? 0.01 : -0.01 }));
    expect(bucketStats(xs, base, "LONG", now).verdict).toBe("edge"); // as if independent
    expect(bucketStats(xs, base, "LONG", now, { horizonMs: DAY, stepMs: 5 * H })).toMatchObject({ n: 42, nEff: 40, hit: 0.6, verdict: "none" });
  });
  it("recent counts only the last 90 days", () => {
    const longs = Array.from({ length: 100 }, (_, i) => sample(T0 + i * 4 * DAY, 60, 0.01));
    expect(bucketStats(longs, all, "LONG", now).recent.n).toBe(longs.filter((s) => s.t >= now - 90 * DAY).length);
  });
});

const flat = { run: 0, btcStretch: 0, calm: 0, shake: 0, ethBtc: 0 };
const every = (ms: number, n: number) => new Map(COINS.map((c, k) => [c.id, candles(n, k).map((x, i) => ({ ...x, t: T0 + i * ms }))]));

describe("sampleSetup", () => {
  const model: ModelFile = { id: "m1", versions: { "1h": [{ from: T0 + 600 * H, bias: 0.1, w: flat }], "4h": [{ from: 0, bias: 0.1, w: flat }] } };
  const h1 = every(H, 1000);
  const tapes = { "1h": tape("1h", h1), "4h": tape("4h", every(4 * H, 250)) };
  const s = sampleSetup("day", tapes, model, 0, T0 + 1000 * H);
  it("starts when both timeframes have a full window and weights known by then", () => {
    expect(s[0]?.t).toBeGreaterThanOrEqual(T0 + 600 * H);
    expect(s[0]?.t).toBeLessThan(T0 + 605 * H);
    expect(s[0]?.signal).toMatchObject({ score: 50, direction: "LONG" });
  });
  it("looks at every fifth candle, so every hour of the day gets its turn", () => {
    const ts = s.filter((x) => x.coin === "BTC").map((x) => x.t);
    ts.slice(1).forEach((t, i) => expect(t - (ts[i] as number)).toBe(5 * H));
    expect(new Set(ts.map((t) => (t / H) % 24)).size).toBe(24);
  });
  it("measures the move over the day after the candle closed", () => {
    const c = h1.get("SOL") as Candle[];
    const x = s.find((y) => y.coin === "SOL") as Sample;
    const i = c.findIndex((y) => y.t + H === x.t);
    expect(x.r).toBeCloseTo((c[i + 24]?.c as number) / (c[i]?.c as number) - 1, 12);
  });
  it("leaves out moments whose day has not passed yet", () => {
    expect(s.every((x) => x.t + 24 * H <= T0 + 1000 * H)).toBe(true);
  });
});

describe("buildStats", () => {
  const xs = ["BTC", "ETH"].flatMap((coin) => Array.from({ length: 40 }, (_, i) => ({ ...sample(T0 + i * DAY, i % 2 ? 60 : 0, i % 4 ? 0.01 : -0.01), coin })));
  const file = buildStats({ day: xs }, T0 + 400 * DAY, "m1", { WIF: "HTTP 500" });
  it("pools the coins and keeps each one's own record", () => {
    expect(file.pooled.day?.LONG?.n).toBe(Math.round((40 * 5) / 24));
    expect(file.coins.BTC?.day?.LONG?.n).toBe(Math.round((20 * 5) / 24));
  });
  it("names the model it measured, the horizons and the failed coins", () => {
    expect(file).toMatchObject({ model: "m1", horizons: { "15m": "4h", day: "24h" }, errors: { WIF: "HTTP 500" } });
  });
});
