import { describe, expect, it } from "vitest";
import { adx } from "./indicators";
import { readTools, toWeekly, TOOL_KEYS, type ToolInput, type ToolReading } from "./tools";
import type { Candle } from "./types";

const H = 3_600_000;
const DAY = 86_400_000;
const MONDAY = Date.UTC(2026, 0, 5); // 2026-01-05 is a Monday

/** Candles from a close series: body from previous close, wick ±0.1, volume 1000, taker share 0.5. */
function series(closes: number[], step = H, start = MONDAY, share = 0.5): Candle[] {
  return closes.map((c, i) => {
    const o = i === 0 ? c : (closes[i - 1] as number);
    return { t: start + i * step, o, h: Math.max(o, c) + 0.1, l: Math.min(o, c) - 0.1, c, quoteVol: 1000, takerBuyQuoteVol: 1000 * share, closed: true };
  });
}
const ramp = (n: number, from = 100, step = 1) => Array.from({ length: n }, (_, i) => from + i * step);
const zigzag = (n: number, base = 100, amp = 0.5) => Array.from({ length: n }, (_, i) => base + (i % 2 ? amp : 0));
const wave = (n: number, base = 100, amp = 2) => Array.from({ length: n }, (_, i) => base + amp * Math.sin((i * Math.PI) / 4));
const input = (p: Partial<ToolInput>): ToolInput => ({ tf: "1h", candles: series(zigzag(120)), higher: null, btc: null, isBtc: false, ...p });
const get = (r: ToolReading[], k: ToolReading["key"]) => r.find((x) => x.key === k) as ToolReading;

describe("adx", () => {
  it("is high on a steady trend and low on a zigzag", () => {
    expect(adx(series(ramp(100))).at(-1)).toBeGreaterThan(25);
    expect(adx(series(wave(100))).at(-1)).toBeLessThan(20);
  });
});

describe("toWeekly", () => {
  it("buckets daily candles into Monday weeks", () => {
    const w = toWeekly(series(ramp(14), DAY));
    expect(w).toHaveLength(2);
    expect(w[0]).toMatchObject({ t: MONDAY, o: 100, c: 106, quoteVol: 7000, closed: true });
    expect(w[0]?.h).toBeCloseTo(106.1);
    expect(w[0]?.l).toBeCloseTo(99.9);
  });
  it("an incomplete last week is not closed", () => {
    expect(toWeekly(series(ramp(10), DAY)).at(-1)?.closed).toBe(false);
  });
});

describe("readTools", () => {
  it("returns six readings in TOOL_KEYS order", () => {
    expect(readTools(input({})).map((r) => r.key)).toEqual([...TOOL_KEYS]);
  });
  it("htf: up trend on the higher tf votes +1, too little history votes 0", () => {
    expect(get(readTools(input({ higher: series(ramp(80), 4 * H) })), "htf").vote).toBe(1);
    expect(get(readTools(input({ higher: series(ramp(40), 4 * H) })), "htf").vote).toBe(0);
  });
  it("btc: no vote for BTC itself, positive on rising BTC", () => {
    expect(get(readTools(input({ btc: series(ramp(80)), isBtc: true })), "btc").vote).toBe(0);
    expect(get(readTools(input({ btc: series(ramp(80)) })), "btc").vote).toBeGreaterThan(0);
  });
  it("regime: range on a zigzag, trend on a ramp, never a direction", () => {
    const z = get(readTools(input({ candles: series(wave(120)) })), "regime");
    expect(z).toMatchObject({ label: "range", vote: 0 });
    expect(get(readTools(input({ candles: series(ramp(120)) })), "regime").label).toBe("trend");
  });
  it("flow: buyers far above their mean vote +1 (clamped)", () => {
    const c = series(zigzag(120));
    for (const x of c.slice(-12)) x.takerBuyQuoteVol = 650;
    expect(get(readTools(input({ candles: c })), "flow").vote).toBe(1);
    expect(get(readTools(input({})), "flow").vote).toBe(0);
  });
  it("vprofile: price just above a high-volume node votes +0.5", () => {
    const closes = [...ramp(60, 90, 20 / 60), ...Array.from({ length: 59 }, () => 100), 100.6];
    const c = closes.map((x, i) => ({ t: MONDAY + i * H, o: x, h: x + 1, l: x - 1, c: x, quoteVol: i >= 60 && i < 119 ? 5000 : 100, takerBuyQuoteVol: 50, closed: true }));
    expect(get(readTools(input({ candles: c })), "vprofile").vote).toBe(0.5);
  });
  it("divergence: higher high with lower RSI votes -1", () => {
    const closes: number[] = [...zigzag(40)];
    for (let i = 0; i < 10; i++) closes.push((closes.at(-1) as number) + 2);
    for (let i = 0; i < 5; i++) closes.push((closes.at(-1) as number) - 3);
    for (let i = 0; i < 20; i++) closes.push((closes.at(-1) as number) + (i % 2 ? -2 : 4));
    for (let i = 0; i < 4; i++) closes.push((closes.at(-1) as number) - 1);
    const c = series(closes).map((x) => ({ ...x, o: x.c, h: x.c + 0.1, l: x.c - 0.1 })); // wicks around the close: strict pivots
    expect(get(readTools(input({ candles: c })), "divergence").vote).toBe(-1);
    expect(get(readTools(input({})), "divergence").vote).toBe(0);
  });
});
