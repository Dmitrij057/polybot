import { describe, expect, it } from "vitest";
import { COINS } from "./coins";
import { tape } from "./tape";
import type { Candle } from "./types";

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1);
const candles = (seed: number, n = 200): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const c = 100 + 10 * Math.sin(i / (9 + seed)) + i * 0.05;
    return { t: T0 + i * H, o: c, h: c, l: c, c, quoteVol: 1, takerBuyQuoteVol: null, closed: true };
  });
const series = new Map(COINS.map((c, i) => [c.id, candles(i)]));

describe("tape", () => {
  const p = tape("1h", series);
  it("reads the market from the candles closed by that moment", () => {
    expect(p.readings(T0 + 119 * H).size).toBe(0); // 119 closed candles: the window is not full
    expect(p.readings(T0 + 120 * H).size).toBe(COINS.length);
    expect(p.readings(T0 + 121 * H - 1)).toEqual(p.readings(T0 + 120 * H));
    expect(p.readings(T0 + 121 * H)).not.toEqual(p.readings(T0 + 120 * H));
  });
  it("later candles change nothing", () => {
    const cut = tape("1h", new Map([...series].map(([id, c]) => [id, c.slice(0, 150)])));
    expect(cut.readings(T0 + 150 * H)).toEqual(p.readings(T0 + 150 * H));
  });
  it("price at a moment is the close of the candle that ended then", () => {
    expect(p.closeAt("ETH", T0 + 10 * H)).toBe(series.get("ETH")?.[9]?.c);
    expect(p.closeAt("ETH", T0)).toBeUndefined();
    expect(p.closeAt("NOPE", T0 + 10 * H)).toBeUndefined();
  });
  it("across a hole in the candles, the last price before it", () => {
    const holed = tape("1h", new Map([["ETH", candles(1).filter((_, i) => i < 50 || i > 60)]]));
    expect(holed.closeBy("ETH", T0 + 55 * H)).toBe(series.get("ETH")?.[49]?.c);
    expect(holed.closeBy("ETH", T0 + 50 * H)).toBe(series.get("ETH")?.[49]?.c);
    expect(holed.closeBy("ETH", T0)).toBeUndefined();
  });
});
