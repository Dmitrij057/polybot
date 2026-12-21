import { describe, expect, it } from "vitest";
import { fetchCandles, fetchDerivatives, fetchTickers, oiChangePct, parseBinanceKlines, parseBinanceTickers, parseOkxCandles, parseOkxFunding, type FetchFn } from "./api";
import { coinById } from "./coins";

const BTC = coinById("BTC")!;
const PEPE = coinById("PEPE")!;

const BINANCE_KLINES = [
  [1797858000000, "45062.18", "45186.19", "45062.18", "45117.95", "130.61", 1797858899999, "5894614.02", 25585, "67.69", "3055153.97", "0"],
  [1797858900000, "45117.94", "45156.19", "44988.01", "45001.49", "80.92", 1797859799999, "3646366.15", 12435, "32.48", "1463584.14", "0"],
];
const OKX_CANDLES = {
  code: "0",
  msg: "",
  data: [
    ["1797858000000", "45065.3", "45187.3", "44930.1", "45020", "95.63", "4310927.42", "4310927.42", "0"],
    ["1797854400000", "45159", "45176.1", "44967", "45065", "145.65", "6564046.05", "6564046.05", "1"],
  ],
};
const OKX_FUNDING = { code: "0", msg: "", data: [{ fundingRate: "0.0000351718284464", fundingTime: "1797868800000", nextFundingTime: "1797897600000", instId: "BTC-USDT-SWAP" }] };
const OKX_FUNDING_4H = { code: "0", msg: "", data: [{ fundingRate: "0.0001", fundingTime: "1797868800000", nextFundingTime: "1797883200000" }] };
const OKX_OI = { code: "0", msg: "", data: [{ instId: "BTC-USDT-SWAP", oi: "3214560.8", oiCcy: "32145.6", oiUsd: "1447240285.01", ts: "1797859218124" }] };
const OI_HIST = Array.from({ length: 25 }, (_, i) => [String(1797858000000 - i * 3_600_000), "1", "1", String(i === 24 ? 1000 : i === 0 ? 1100 : 1050)]);
const OKX_LS = { code: "0", msg: "", data: [["1797858000000", "2.4561260426320667"]] };
const HL_CTX = [
  { universe: [{ name: "BTC" }, { name: "kPEPE" }] },
  [
    { funding: "0.0000125", markPx: "45000" },
    { funding: "-0.00005", markPx: "0.0123" },
  ],
];

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const fakeFetch =
  (routes: Array<[RegExp, () => Promise<Response>]>): FetchFn =>
  (input) => {
    const url = String(input);
    const r = routes.find(([re]) => re.test(url));
    return r ? r[1]() : json({ error: "no route" }, 404);
  };

describe("parsers", () => {
  it("binance klines: closed by closeTime", () => {
    const c = parseBinanceKlines(BINANCE_KLINES, 1797859000000);
    expect(c).toHaveLength(2);
    expect(c[0]).toEqual({ t: 1797858000000, o: 45062.18, h: 45186.19, l: 45062.18, c: 45117.95, quoteVol: 5894614.02, takerBuyQuoteVol: 3055153.97, closed: true });
    expect(c[1]?.closed).toBe(false);
  });
  it("okx candles: ascending, confirm flag", () => {
    const c = parseOkxCandles(OKX_CANDLES);
    expect(c.map((x) => x.t)).toEqual([1797854400000, 1797858000000]);
    expect(c[0]).toMatchObject({ c: 45065, closed: true, quoteVol: 6564046.05, takerBuyQuoteVol: null });
    expect(c[1]?.closed).toBe(false);
  });
  it("binance tickers keep only known coins", () => {
    const t = parseBinanceTickers([
      { symbol: "BTCUSDT", lastPrice: "45016.73", priceChangePercent: "-4.652", quoteVolume: "806719861.3" },
      { symbol: "FOOUSDT", lastPrice: "1", priceChangePercent: "0", quoteVolume: "1" },
    ]);
    expect(t).toEqual([{ coin: "BTC", price: 45016.73, change24hPct: -4.652, quoteVol24h: 806719861.3 }]);
  });
  it("okx funding normalised to 8h", () => {
    expect(parseOkxFunding(OKX_FUNDING)).toEqual({ funding8h: 0.0000351718284464, nextFundingTime: 1797897600000 });
    expect(parseOkxFunding(OKX_FUNDING_4H)?.funding8h).toBeCloseTo(0.0002, 12);
  });
  it("oi change over 24h", () => {
    expect(oiChangePct(OI_HIST)).toBeCloseTo(10, 6);
    expect(oiChangePct([])).toBeNull();
  });
});

describe("fetchCandles", () => {
  it("falls back to OKX when Binance answers 451", async () => {
    const f = fakeFetch([
      [/binance/, () => json({ msg: "restricted" }, 451)],
      [/okx\.com.*candles/, () => json(OKX_CANDLES)],
    ]);
    const r = await fetchCandles(BTC, "1h", f);
    expect(r.source).toBe("okx");
    expect(r.value).toHaveLength(2);
  });
  it("uses Binance first", async () => {
    const r = await fetchCandles(BTC, "15m", fakeFetch([[/binance/, () => json(BINANCE_KLINES)]]));
    expect(r.source).toBe("binance");
  });
  it("rejects naming both venues when both fail", async () => {
    await expect(fetchCandles(BTC, "1h", fakeFetch([]))).rejects.toThrow(/binance.*okx/s);
  });
});

describe("fetchTickers", () => {
  it("falls back to OKX spot tickers", async () => {
    const f = fakeFetch([
      [/binance/, () => json({}, 500)],
      [/okx\.com.*tickers/, () => json({ code: "0", data: [{ instId: "BTC-USDT", last: "45020", open24h: "47239.1", volCcy24h: "331214997.9" }] })],
    ]);
    const r = await fetchTickers(f);
    expect(r.source).toBe("okx");
    expect(r.value[0]?.coin).toBe("BTC");
    expect(r.value[0]?.change24hPct).toBeCloseTo(((45020 - 47239.1) / 47239.1) * 100, 6);
  });
});

describe("fetchDerivatives", () => {
  const ok: Array<[RegExp, () => Promise<Response>]> = [
    [/funding-rate/, () => json(OKX_FUNDING)],
    [/public\/open-interest/, () => json(OKX_OI)],
    [/open-interest-history/, () => json({ code: "0", data: OI_HIST })],
    [/long-short/, () => json(OKX_LS)],
    [/hyperliquid/, () => json(HL_CTX)],
  ];
  it("collects every part", async () => {
    const d = await fetchDerivatives(BTC, fakeFetch(ok));
    expect(d).toMatchObject({ funding8h: 0.0000351718284464, oiUsd: 1447240285.01, longShortRatio: 2.4561260426320667, errors: [] });
    expect(d.oiChange24hPct).toBeCloseTo(10, 6);
    expect(d.hlFunding8h).toBeCloseTo(0.0001, 12);
  });
  it("keeps other fields when funding fails", async () => {
    const d = await fetchDerivatives(BTC, fakeFetch([[/funding-rate/, () => json({}, 500)], ...ok.slice(1)]));
    expect(d.funding8h).toBeNull();
    expect(d.nextFundingTime).toBeNull();
    expect(d.errors).toHaveLength(1);
    expect(d.oiUsd).toBe(1447240285.01);
  });
  it("reads kPEPE funding for PEPE", async () => {
    const d = await fetchDerivatives(PEPE, fakeFetch(ok));
    expect(d.hlFunding8h).toBeCloseTo(-0.0004, 12);
  });
});
