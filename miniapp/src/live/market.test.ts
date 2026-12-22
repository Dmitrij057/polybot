import { describe, expect, it } from "vitest";
import { COINS } from "./coins";
import { isStale, loadFrame, signalsOf, withFrame, type MarketFrame } from "./market";
import type { Candle } from "./types";

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1);
const candles = (seed: number, n = 121): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const c = 100 * Math.exp(0.01 * Math.sin(i * (1 + seed / 7)) + 0.0005 * seed * i);
    return { t: T0 + i * H, o: c, h: c, l: c, c, quoteVol: 1, takerBuyQuoteVol: null, closed: i < n - 1 };
  });

describe("loadFrame", () => {
  it("collects the closed candles of every coin at the same moment", async () => {
    const f = await loadFrame("1h", async (c) => candles(COINS.indexOf(c)));
    expect(f?.t).toBe(T0 + 119 * H);
    expect(f?.factors.size).toBe(COINS.length);
  });
  it("one failed coin only loses that coin", async () => {
    const f = await loadFrame("1h", async (c) => {
      if (c.id === "WIF") throw new Error("HTTP 500");
      return candles(COINS.indexOf(c));
    });
    expect(f?.factors.has("WIF")).toBe(false);
    expect(f?.factors.size).toBe(COINS.length - 1);
  });
  it("null when the market cannot be read", async () => {
    expect(await loadFrame("1h", async () => Promise.reject(new Error("offline")))).toBeNull();
  });
});

describe("isStale", () => {
  const full = new Map(COINS.map((c) => [c.id, []]));
  const f: MarketFrame = { tf: "1h", t: T0, loadedAt: T0 + H, factors: full };
  it("a frame missing a coin is retried in a minute instead of waiting for the next candle", () => {
    const partial = { ...f, factors: new Map([...full].slice(1)) };
    expect(isStale(partial, "1h", T0 + H + 59_999)).toBe(false);
    expect(isStale(partial, "1h", T0 + H + 60_000)).toBe(true);
  });
  it("only after the next candle has closed", () => {
    expect(isStale(undefined, "1h", T0)).toBe(true);
    expect(isStale(f, "1h", T0 + 2 * H - 1)).toBe(false);
    expect(isStale(f, "1h", T0 + 2 * H)).toBe(true);
  });
});

describe("signalsOf", () => {
  const frame = async (tf: "15m" | "1h" | "4h") => (await loadFrame(tf, async (c) => candles(COINS.indexOf(c)))) as MarketFrame;
  it("scores every coin, 1 hour and 4 hours as one signal", async () => {
    const s = signalsOf({ "15m": await frame("15m"), "1h": await frame("1h"), "4h": await frame("4h") });
    expect(s["15m"]?.size).toBe(COINS.length);
    expect(s["1h"]?.size).toBe(COINS.length);
    expect(s["1h"]?.get("BTC")?.reasons).toHaveLength(5);
    expect(s["1h"]?.get("SOL")?.score).toBe(s["4h"]?.get("SOL")?.score);
  });
  it("no day signal until both timeframes have loaded", async () => {
    const s = signalsOf({ "1h": await frame("1h") });
    expect(s["1h"]).toBeUndefined();
    expect(s["4h"]).toBeUndefined();
  });
});

describe("withFrame", () => {
  const old = { tf: "1h", t: T0, factors: new Map() } as MarketFrame;
  const next = { ...old, t: T0 + H };
  it("puts the new frame in place", () => {
    expect(withFrame({ "1h": old }, "1h", next, T0 + 2 * H)).toEqual({ "1h": next });
  });
  it("keeps the last frame through a short outage and drops it after a whole missed candle", () => {
    expect(withFrame({ "1h": old }, "1h", null, T0 + 3 * H - 1)).toEqual({ "1h": old });
    expect(withFrame({ "1h": old }, "1h", null, T0 + 3 * H)).toEqual({});
  });
});
