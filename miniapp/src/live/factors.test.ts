import { describe, expect, it } from "vitest";
import { FACTOR_KEYS, marketFactors, type FactorKey } from "./factors";
import type { Candle } from "./types";

const H = 3_600_000;
const T0 = Date.UTC(2026, 0, 5);

/** Closes from hourly log-returns; candle ranges are irrelevant to the factors. */
function series(returns: readonly number[], start = 100): Candle[] {
  let c = start;
  return [0, ...returns].map((r, i) => {
    c *= Math.exp(r);
    return { t: T0 + i * H, o: c, h: c, l: c, c, quoteVol: 1, takerBuyQuoteVol: null, closed: true };
  });
}
/** ±vol zigzag (no drift) with an optional different tail. */
const zigzag = (vol: number, tail: readonly number[] = []) => [...Array.from({ length: 119 - tail.length }, (_, i) => (i % 2 ? vol : -vol)), ...tail];
const IDS = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "TRX"];
const market = (over: Record<string, readonly number[]> = {}) => new Map(IDS.map((id, i) => [id, series(over[id] ?? zigzag(0.004 + i * 0.001))]));
const x = (m: ReturnType<typeof marketFactors>, coin: string, key: FactorKey) => m.get(coin)?.find((r) => r.key === key)?.x as number;

describe("marketFactors", () => {
  it("returns every factor for every coin, all within −1…1", () => {
    const m = marketFactors(market({ SOL: zigzag(0.004, Array(24).fill(0.05)) }));
    expect(m.size).toBe(IDS.length);
    for (const rs of m.values()) {
      expect(rs.map((r) => r.key)).toEqual([...FACTOR_KEYS]);
      expect(rs.every((r) => Math.abs(r.x) <= 1)).toBe(true);
    }
  });
  it("run: a coin that climbed all window is overheated, a falling one is the opposite", () => {
    const m = marketFactors(market({ SOL: zigzag(0.01).map((r) => r + 0.003), XRP: zigzag(0.01).map((r) => r - 0.003) }));
    expect(x(m, "SOL", "run")).toBeGreaterThan(0.5);
    expect(x(m, "XRP", "run")).toBeLessThan(-0.5);
    expect(m.get("SOL")?.find((r) => r.key === "run")?.value).toBeCloseTo((Math.exp(-0.01 + 119 * 0.003) - 1) * 100, 6);
  });
  it("btcStretch is BTC's distance from its 20-candle mean and is the same for every coin", () => {
    const m = marketFactors(market({ BTC: zigzag(0.004, [0.03, 0.03]) }));
    expect(x(m, "BTC", "btcStretch")).toBeGreaterThan(0.8);
    expect(x(m, "WIF", "btcStretch")).toBeUndefined();
    expect(x(m, "TRX", "btcStretch")).toBe(x(m, "BTC", "btcStretch"));
  });
  it("calm ranks coins by volatility: calmest first", () => {
    const m = marketFactors(market());
    expect(x(m, "BTC", "calm")).toBeCloseTo(0.8, 10); // rank 1 of 10
    expect(x(m, "TRX", "calm")).toBeCloseTo(-1, 10); // rank 10 of 10
    expect(m.get("BTC")?.find((r) => r.key === "calm")?.value).toBe(1);
  });
  it("shake is positive when the last 24 candles are wilder than usual across the market", () => {
    const wild = Object.fromEntries(IDS.map((id) => [id, zigzag(0.004, Array.from({ length: 24 }, (_, i) => (i % 2 ? 0.02 : -0.02)))]));
    const quiet = Object.fromEntries(IDS.map((id) => [id, zigzag(0.02, Array.from({ length: 24 }, (_, i) => (i % 2 ? 0.004 : -0.004)))]));
    expect(x(marketFactors(market(wild)), "SOL", "shake")).toBeGreaterThan(0.5);
    expect(x(marketFactors(market(quiet)), "SOL", "shake")).toBeLessThan(-0.5);
  });
  it("ethBtc is positive when ETH outran BTC over 24 candles", () => {
    expect(x(marketFactors(market({ ETH: zigzag(0.005, Array(24).fill(0.004)) })), "SOL", "ethBtc")).toBeGreaterThan(0.5);
  });
  it("ignores open candles", () => {
    const a = market();
    const b = new Map([...a].map(([id, c]) => [id, [...c, { ...(c.at(-1) as Candle), t: T0 + 120 * H, c: 500, closed: false }]]));
    expect(marketFactors(b)).toEqual(marketFactors(a));
  });
  it("drops coins whose last closed candle is older than the others'", () => {
    const m = market();
    m.set("SOL", (m.get("SOL") as Candle[]).slice(0, -1));
    const out = marketFactors(m);
    expect(out.has("SOL")).toBe(false);
    expect(out.size).toBe(IDS.length - 1);
  });
  it("is empty without BTC or ETH, or with too few coins to compare", () => {
    const noBtc = market();
    noBtc.delete("BTC");
    expect(marketFactors(noBtc).size).toBe(0);
    expect(marketFactors(new Map([...market()].slice(0, 5))).size).toBe(0);
  });
});
