import { describe, expect, it } from "vitest";
import {
  closedCandles,
  evaluateAsset,
  fundingFactor,
  isStale,
  oiChange,
  oiChangeFactor,
  priceMoveFactor,
  stdev,
  strengthOf,
  takerImbalanceFactor,
  TIMEFRAMES,
  volumeSpikeFactor,
  windowContext,
  windows,
  zScore,
} from "../src/crypto/indicators.js";
import type { AssetMarketData } from "../src/crypto/types.js";
import { C_NOW, candleSeries, cryptoConfig } from "./fixtures/crypto.js";

const cfg = cryptoConfig();
const H1 = TIMEFRAMES["1h"];

describe("basic statistics", () => {
  it("computes sample stdev and z-score", () => {
    expect(stdev([1, 2, 3, 4])).toBeCloseTo(1.2910, 3);
    expect(stdev([5])).toBeNull();
    expect(zScore(10, [1, 2, 3, 4])).toBeCloseTo((10 - 2.5) / 1.291, 2);
    expect(zScore(1, [2, 2, 2])).toBeNull(); // zero variance
  });

  it("strength is 0 below the threshold, 0.5 at it and 1 at cap", () => {
    expect(strengthOf(1.9, 2, 2.5)).toBe(0);
    expect(strengthOf(2, 2, 2.5)).toBe(0.5);
    expect(strengthOf(5, 2, 2.5)).toBe(1);
    expect(strengthOf(50, 2, 2.5)).toBe(1);
    expect(strengthOf(3.5, 2, 2.5)).toBeCloseTo(0.75);
  });
});

describe("candle windows", () => {
  it("drops the still-forming candle and detects stale data", () => {
    const series = candleSeries({ count: 50, intervalMs: 300_000, forming: true });
    expect(series).toHaveLength(51);
    const closed = closedCandles(series, C_NOW);
    expect(closed).toHaveLength(50);
    expect(isStale(closed, 300_000, C_NOW, 2.5)).toBe(false);
    expect(isStale(closed, 300_000, C_NOW + 60 * 60_000, 2.5)).toBe(true);
    expect(isStale([], 300_000, C_NOW, 2.5)).toBe(true);
  });

  it("splits into non-overlapping windows counted from the end", () => {
    const series = candleSeries({ count: 30, intervalMs: 300_000 });
    const ws = windows(series, 12);
    expect(ws).toHaveLength(2); // 30 → two full windows of 12, oldest 6 dropped
    expect(ws[1]?.endTime).toBe(series[29]?.closeTime);
    const last12 = series.slice(-12);
    expect(ws[1]?.ret).toBeCloseTo((last12[11]?.close ?? 0) / (last12[0]?.open ?? 1) - 1, 10);
  });
});

describe("factors", () => {
  const calm = candleSeries({ count: 1000, intervalMs: 300_000 });
  const pump = candleSeries({ count: 1000, intervalMs: 300_000, tail: { count: 12, ret: 0.004, volMult: 4, takerShare: 0.7 } });

  it("price move: triggers on an unusual move relative to the asset's own volatility", () => {
    const calmF = priceMoveFactor(windowContext(calm, H1, "test"), cfg);
    expect(calmF.available).toBe(true);
    expect(calmF.triggered).toBe(false);
    const pumpF = priceMoveFactor(windowContext(pump, H1, "test"), cfg);
    expect(pumpF.triggered).toBe(true);
    expect(pumpF.direction).toBe(1);
    expect(pumpF.metrics.z).toBeGreaterThan(cfg.CRYPTO_PRICE_Z);
  });

  it("price move: not available without enough history", () => {
    const short = candleSeries({ count: 60, intervalMs: 300_000 });
    expect(priceMoveFactor(windowContext(short, H1, "t"), cfg)).toMatchObject({ available: false, note: "no_data" });
  });

  it("volume spike: ratio vs the median of past windows, no direction of its own", () => {
    const f = volumeSpikeFactor(windowContext(pump, H1, "t"), cfg);
    expect(f.triggered).toBe(true);
    expect(f.direction).toBe(0);
    expect(f.metrics.ratio).toBeGreaterThan(3);
    expect(volumeSpikeFactor(windowContext(calm, H1, "t"), cfg).triggered).toBe(false);
  });

  it("taker imbalance: uses taker-buy share; unavailable without taker data", () => {
    expect(takerImbalanceFactor(windowContext(pump, H1, "t"), cfg)).toMatchObject({ triggered: true, direction: 1 });
    const noTaker = candleSeries({ count: 1000, intervalMs: 300_000, taker: false });
    expect(takerImbalanceFactor(windowContext(noTaker, H1, "t"), cfg)).toMatchObject({ available: false });
  });

  it("OI change: finds the point one period back and reads it with price", () => {
    const pts = Array.from({ length: 25 }, (_, i) => ({ ts: C_NOW - (24 - i) * 300_000, oi: 1000 * (1 + (i >= 12 ? (i - 11) * 0.005 : 0)) }));
    const ch = oiChange(pts, 3_600_000, C_NOW, 450_000);
    expect(ch?.change).toBeCloseTo(1065 / 1005 - 1, 6); // point at exactly 1h back is used
    const up = oiChangeFactor({ value: pts, source: "t" }, H1, 0.03, 0.01, C_NOW, cfg);
    expect(up).toMatchObject({ triggered: true, direction: 1, note: "new_longs" });
    const down = oiChangeFactor({ value: pts, source: "t" }, H1, -0.03, 0.01, C_NOW, cfg);
    expect(down).toMatchObject({ triggered: true, direction: -1, note: "new_shorts" });
    const flat = oiChangeFactor({ value: pts, source: "t" }, H1, 0.0001, 0.01, C_NOW, cfg);
    expect(flat).toMatchObject({ triggered: true, direction: 0, note: "flat_price" });
  });

  it("OI change: falling OI is position closing and gets half strength", () => {
    const pts = Array.from({ length: 13 }, (_, i) => ({ ts: C_NOW - (12 - i) * 300_000, oi: 1000 * (1 - i * 0.005) }));
    const f = oiChangeFactor({ value: pts, source: "t" }, H1, 0.03, 0.01, C_NOW, cfg);
    expect(f.note).toBe("short_covering");
    expect(f.strength).toBeLessThanOrEqual(0.5);
  });

  it("OI change: unavailable when the series is stale or too short", () => {
    expect(oiChangeFactor(null, H1, 0.01, 0.01, C_NOW, cfg).available).toBe(false);
    const old = [{ ts: C_NOW - 5 * 3_600_000, oi: 1 }, { ts: C_NOW - 4 * 3_600_000, oi: 2 }];
    expect(oiChangeFactor({ value: old, source: "t" }, H1, 0.01, 0.01, C_NOW, cfg).available).toBe(false);
  });

  it("funding: extreme positive is bearish (crowded longs), extreme negative bullish", () => {
    expect(fundingFactor({ value: 0.001, source: "t" }, [], cfg)).toMatchObject({ triggered: true, direction: -1, note: "crowded_longs" });
    expect(fundingFactor({ value: -0.0006, source: "t" }, [], cfg)).toMatchObject({ triggered: true, direction: 1, note: "crowded_shorts" });
    expect(fundingFactor({ value: 0.0001, source: "t" }, [], cfg)).toMatchObject({ triggered: false, direction: 0 });
    expect(fundingFactor({ value: null, source: "t" }, [], cfg).available).toBe(false);
  });

  it("funding: unusual for the asset's own history even below absolute thresholds", () => {
    const hist = Array.from({ length: 90 }, (_, i) => ({ ts: i, rate8h: 0.0001 + (i % 2 ? 0.00001 : -0.00001) }));
    const f = fundingFactor({ value: 0.0003, source: "t" }, hist, cfg);
    expect(f.triggered).toBe(true);
    expect(f.direction).toBe(-1);
  });
});

describe("evaluateAsset", () => {
  it("marks stale candle data and keeps only funding/OI available", () => {
    const old = candleSeries({ count: 1000, intervalMs: 300_000, endMs: C_NOW - 3 * 3_600_000 });
    const data: AssetMarketData = { asset: "BTC", candles: { "5m": { value: old, source: "t", fetchedAt: C_NOW } }, derivatives: null, fundingHistory: null, oiHistory: null, errors: [] };
    const ev = evaluateAsset(data, "1h", C_NOW, cfg);
    expect(ev.stale).toBe(true);
    expect(ev.factors.find((f) => f.id === "PRICE_MOVE")?.note).toBe("stale");
    expect(ev.factors.every((f) => !f.triggered)).toBe(true);
  });
});
