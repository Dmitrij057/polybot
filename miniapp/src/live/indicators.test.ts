import { describe, expect, it } from "vitest";
import { analyzeTf, bollinger, closedOnly, ema, levels, macd, rsi } from "./indicators";
import type { Candle } from "./types";

const candle = (i: number, c: number, extra: Partial<Candle> = {}): Candle => ({ t: i * 3_600_000, o: c, h: c + 1, l: c - 1, c, quoteVol: 100, takerBuyQuoteVol: null, closed: true, ...extra });
const series = (closes: number[]) => closes.map((c, i) => candle(i, c));
const range = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));

describe("ema", () => {
  it("lags a linear series by (period-1)/2", () => {
    const e = ema(range(10, (i) => i + 1), 3);
    expect(Number.isNaN(e[0])).toBe(true);
    expect(e[1]).toBeNaN();
    expect(e[9]).toBeCloseTo(9, 6);
  });
});

describe("rsi", () => {
  it("100 when only rising, 0 when only falling", () => {
    expect(rsi(range(30, (i) => 100 + i)).at(-1)).toBe(100);
    expect(rsi(range(30, (i) => 100 - i)).at(-1)).toBe(0);
  });
});

describe("macd", () => {
  it("zero histogram on a constant series", () => {
    const { hist } = macd(range(60, () => 5));
    expect(hist.at(-1)).toBeCloseTo(0, 10);
  });
});

describe("bollinger", () => {
  it("collapses on a constant series", () => {
    const b = bollinger(range(30, () => 7));
    expect(b.upper.at(-1)).toBe(7);
    expect(b.lower.at(-1)).toBe(7);
    expect(b.mid.at(-1)).toBe(7);
  });
});

describe("levels", () => {
  it("finds the swing low below and swing high above the price", () => {
    const closes = [100, 100, 100, 100, 100, 100, 100, 98, 95, 92, 90, 92, 95, 98, 100, 105, 108, 110, 108, 105, 100, 97, 96, 95, 95];
    const c = series(closes).map((x) => ({ ...x, h: x.c, l: x.c }));
    const lv = levels(c, 95);
    expect(lv.support).toBe(90);
    expect(lv.resistance).toBe(110);
  });
});

describe("analyzeTf", () => {
  it("needs 60 closed candles", () => {
    expect(analyzeTf("1h", series(range(59, (i) => 100 + i)))).toBeNull();
  });
  it("rising series → trend up", () => {
    const a = analyzeTf("1h", series(range(200, (i) => 100 + i + Math.sin(i))));
    expect(a?.trend).toBe("up");
  });
  it("ignores the still-open candle", () => {
    const c = series(range(100, (i) => 100 + i));
    c.push(candle(100, 10_000, { closed: false }));
    expect(closedOnly(c)).toHaveLength(100);
    expect(analyzeTf("1h", c)?.last).toBe(199);
  });
  it("24h change from hourly candles", () => {
    const a = analyzeTf("1h", series(range(100, (i) => 100 + i)));
    expect(a?.change24hPct).toBeCloseTo(((199 - 175) / 175) * 100, 6);
  });
});
