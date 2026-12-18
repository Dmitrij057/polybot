import { describe, expect, it } from "vitest";
import { bookStats, cvdFromBars, monthSnapshots, type ContextSnapshot, parseFredCsv, parseHlContexts, parseOkxLiquidations, parseRss, snapshot, emptyContext, tradeStats, correlation } from "../src/crypto/forecast/context.js";
import { forecastAsset, type LiveBars } from "../src/crypto/forecast/engine.js";
import { ENGINE_VERSION, type ModelsFile } from "../src/crypto/forecast/model-file.js";
import { HORIZON_IDS } from "../src/crypto/forecast/horizons.js";
import { rng } from "../src/crypto/forecast/metrics.js";
import { TF_MS, type Bar } from "../src/crypto/forecast/series.js";
import { keyLevels, marketStructure, volumeProfile } from "../src/crypto/forecast/structure.js";
import { closeAt, emptyForecasts, recordForecasts, resolvePending, seriesKey } from "../src/crypto/forecast/validation.js";
import { featureIdsForSpec } from "../src/crypto/forecast/dataset.js";
import { horizonSpec } from "../src/crypto/forecast/horizons.js";
import { EXT_VERSION } from "../src/crypto/forecast/ext/layers.js";
import { forecastLimitations } from "../src/crypto/forecast/publish.js";
import { makeSeries } from "../src/crypto/forecast/ext/pit.js";

const NOW = Date.UTC(2026, 11, 18, 12, 1, 0);

function walk(tf: number, n: number, endClose: number, seed: number): Bar[] {
  const rand = rng(seed);
  let c = 100;
  const start = endClose - n * tf;
  return Array.from({ length: n }, (_, i) => {
    const o = c;
    c = o * Math.exp((rand() - 0.5) * 0.01);
    const v = 10 + rand() * 5;
    return { t: start + i * tf, o, h: Math.max(o, c), l: Math.min(o, c), c, v, tb: v * rand() };
  });
}

/** Bars ending exactly at the last closed boundary before NOW (+ one open bar). */
function liveBars(seed: number): LiveBars {
  const end = (tf: number) => Math.floor(NOW / tf) * tf + tf; // includes the still-open bar
  return { "5m": walk(TF_MS["5m"], 1000, end(TF_MS["5m"]), seed), "1h": walk(TF_MS["1h"], 1000, end(TF_MS["1h"]), seed + 1), "1d": walk(TF_MS["1d"], 1000, end(TF_MS["1d"]), seed + 2) };
}

function models(decision: "model" | "baseline"): ModelsFile {
  const m: ModelsFile["models"] = {};
  for (const asset of ["BTC", "ETH"]) {
    for (const h of HORIZON_IDS) {
      const ids = featureIdsForSpec(horizonSpec(h), asset !== "BTC");
      const zero = () => new Array<number>(ids.length + 1).fill(0);
      const w0 = zero();
      const w2 = zero();
      w2[1] = 0.5; // ret_1 favours "up"
      m[`${asset}:${h}`] = {
        asset,
        horizon: h,
        featureIds: ids,
        decision,
        decisionReason: "test",
        model: { scaler: { mean: ids.map(() => 0), std: ids.map(() => 1) }, w: [w0, w2], lambda: 0.01 },
        climatology: [0.3, 0.4, 0.3],
        zq: [-1.2, 0, 1.2],
        train: { from: 0, to: 0, n: 1000 },
        oos: null,
      };
    }
  }
  return { version: 1, engineVersion: ENGINE_VERSION, trainedAt: "2026-12-01T00:00:00Z", source: "test", flatK: 0.43, rangeQ: [0.1, 0.5, 0.9], alpha: 0.05, models: m };
}

describe("live engine", () => {
  it("produces one forecast per horizon from closed bars only", () => {
    const fcs = forecastAsset({ asset: "BTC", bars: liveBars(1), models: models("model"), now: NOW });
    expect(fcs.map((f) => f.horizon)).toEqual([...HORIZON_IDS]);
    for (const f of fcs) {
      expect(f.status).toBe("ok");
      expect(f.origin).toBeLessThanOrEqual(NOW);
      expect(f.p?.reduce((s, x) => s + x, 0)).toBeCloseTo(1);
      expect(f.range && f.range.lo < f.price && f.price < f.range.hi).toBe(true);
    }
    const f5 = fcs[0];
    expect(f5?.origin).toBe(Date.UTC(2026, 11, 18, 12, 0));
    expect(f5?.onTime).toBe(true); // 1 minute after the close of a 5m bar
    expect(fcs[3]?.origin).toBe(Date.UTC(2026, 11, 18, 12, 0)); // 4h bar closed at 12:00
    expect(fcs[3]?.onTime).toBe(true);
    expect(fcs[4]?.origin).toBe(Date.UTC(2026, 11, 18)); // daily bar closed 12h ago
    expect(fcs[4]?.onTime).toBe(false); // later than 25% of the 24h horizon
    expect(fcs[4]?.nextIssueAt).toBe(Date.UTC(2026, 11, 19));
  });

  it("multi-source model: used only with every layer input available, otherwise the base forecast", () => {
    const file = models("model");
    const entry = file.models["BTC:1h"]!;
    const ids = [...entry.featureIds, "m_us10y_7"];
    const w0 = new Array<number>(ids.length + 1).fill(0);
    const w2 = new Array<number>(ids.length + 1).fill(0);
    w2[ids.length] = 2; // strong "up" weight on the macro feature
    entry.ext = {
      extVersion: EXT_VERSION,
      layers: ["macro"],
      featureIds: ids,
      model: { scaler: { mean: ids.map(() => 0), std: ids.map(() => 1) }, w: [w0, w2], lambda: 0.01 },
      trainN: 1000,
      trainedAt: "2026-12-10T00:00:00Z",
      decisionReason: "test",
      test: { n: 1, gainVsProduction: 0.01, pValue: 0.01, holmPass: true, brierGain: 0.001, gainVsBase: 0.01, directionalAccuracy: null, baseDirectionalAccuracy: null },
    };
    const bars = liveBars(7);
    const day = 86_400_000;
    // Observed two days ago, available one day ago (before the forecast origin).
    const y7 = makeSeries("fred.y7", "test", [{ t: NOW - 2 * day, a: NOW - day, v: 1.5 }]);
    const withData = forecastAsset({ asset: "BTC", bars, models: file, now: NOW, ext: { series: { BTC: { "fred.y7": y7 } }, errors: {} } })[2]!;
    expect(withData.horizon).toBe("1h");
    expect(withData.analysis?.engine).toBe("multi_source");
    expect(withData.analysis?.layers).toEqual(["macro"]);
    expect(withData.p![2]).toBeGreaterThan(withData.analysis!.pCore![2]);
    expect(withData.factors?.some((f) => f.id === "m_us10y_7" && f.group === "macro")).toBe(true);
    expect(withData.modelTrainedAt).toBe("2026-12-10T00:00:00Z");

    // A value published after the origin must not be visible: fall back to the base model.
    const late = makeSeries("fred.y7", "test", [{ t: NOW - 2 * day, a: NOW + day, v: 1.5 }]);
    for (const ext of [undefined, { series: { BTC: { "fred.y7": late } }, errors: { BTC: { macro: ["FRED недоступен"] } } }]) {
      const f = forecastAsset({ asset: "BTC", bars, models: file, now: NOW, ext })[2]!;
      expect(f.analysis?.engine).not.toBe("multi_source");
      expect(f.p).toEqual(f.analysis?.pCore);
      expect(f.analysis?.missing.length).toBeGreaterThan(0);
      expect(f.analysis?.modules.find((m) => m.id === "macro")?.use).toBe("missing_data");
      if (ext) expect(f.analysis?.missing).toContain("FRED недоступен");
    }
  });

  it("limitations follow the models file", () => {
    const m = models("model");
    m.models["BTC:24h"]!.decision = "baseline";
    m.models["ETH:24h"]!.decision = "baseline";
    m.models["BTC:7d"]!.decision = "baseline";
    const lim = forecastLimitations(m);
    expect(lim.some((l) => l.includes("24h, 7d (BTC)"))).toBe(true);
    expect(lim.some((l) => l.startsWith("Дополнительные слои"))).toBe(false);
    expect(forecastLimitations(models("model")).some((l) => l.includes("не превзошла"))).toBe(false);
  });

  it("uses the baseline (and shows no model factors) when the model was not validated", () => {
    const fcs = forecastAsset({ asset: "BTC", bars: liveBars(2), models: models("baseline"), now: NOW });
    expect(fcs[0]?.p).toEqual([0.3, 0.4, 0.3]);
    expect(fcs[0]?.basis).toBe("baseline");
    expect(fcs[0]?.factors).toBeNull();
  });

  it("refuses to forecast without a model, with a stale model version or with stale data", () => {
    expect(forecastAsset({ asset: "BTC", bars: liveBars(3), models: null, now: NOW })[0]?.status).toBe("no_model");
    const old = { ...models("model"), engineVersion: "fe1-old" };
    expect(forecastAsset({ asset: "BTC", bars: liveBars(3), models: old, now: NOW })[0]?.status).toBe("no_model");
    const later = NOW + 3 * 3_600_000;
    expect(forecastAsset({ asset: "BTC", bars: liveBars(3), models: models("model"), now: later })[0]?.statusReason).toBe("данные устарели");
  });

  it("cross-asset features require the reference asset", () => {
    const withRef = forecastAsset({ asset: "ETH", bars: liveBars(4), refBars: liveBars(1), models: models("model"), now: NOW });
    expect(withRef[0]?.status).toBe("ok");
    const noRef = forecastAsset({ asset: "ETH", bars: liveBars(4), models: models("model"), now: NOW });
    expect(noRef[0]?.status).toBe("insufficient_data");
  });
});

describe("validation engine", () => {
  it("stores on-time forecasts once, resolves them at the exact target close and accumulates metrics", () => {
    const file = emptyForecasts();
    const fcs = forecastAsset({ asset: "BTC", bars: liveBars(5), models: models("model"), now: NOW });
    const added = recordForecasts(file, fcs, ENGINE_VERSION, NOW);
    expect(added).toBe(fcs.filter((f) => f.onTime).length);
    expect(recordForecasts(file, fcs, ENGINE_VERSION, NOW)).toBe(0); // no duplicates
    const rec5 = file.pending.find((r) => r.horizon === "5m");
    expect(rec5).toBeDefined();
    // Not yet due.
    expect(resolvePending(file, () => 1, NOW).resolved).toBe(0);
    const later = (rec5?.target ?? 0) + 10 * 60_000;
    const price = (rec5?.price ?? 0) * 1.01;
    const r = resolvePending(file, (a, t) => (t === rec5?.target ? price : null), later);
    expect(r.resolved).toBe(1);
    const st = file.stats[seriesKey("BTC", "5m")];
    expect(st?.all.n).toBe(1);
    expect(file.recent[0]?.outcome?.y).toBe(2); // +1% ≫ the flat band
    expect(file.pending.some((p) => p.horizon === "5m")).toBe(false);
  });

  it("expires forecasts whose price never became available (counted, not dropped)", () => {
    const file = emptyForecasts();
    recordForecasts(file, forecastAsset({ asset: "BTC", bars: liveBars(6), models: models("model"), now: NOW }), ENGINE_VERSION, NOW);
    const n = file.pending.length;
    const r = resolvePending(file, () => null, NOW + 30 * 86_400_000);
    expect(r.expired).toBe(n);
    expect(file.pending).toHaveLength(0);
    expect(file.recent.every((x) => x.expired)).toBe(true);
  });

  it("closeAt finds the bar whose close time equals the target", () => {
    const bars = walk(TF_MS["5m"], 10, Date.UTC(2026, 0, 1, 1), 1);
    const target = (bars[4] as Bar).t + TF_MS["5m"];
    expect(closeAt(target, [{ tfMs: TF_MS["5m"], bars }])).toBe(bars[4]?.c);
    expect(closeAt(target + 60_000, [{ tfMs: TF_MS["5m"], bars }])).toBeNull();
  });
});

describe("context parsers", () => {
  it("OKX liquidations: last hour only, long/short split, USD via contract size", () => {
    const now = 10_000_000;
    const raw = { code: "0", data: [{ details: [
      { ts: String(now - 60_000), bkPx: "100", sz: "10", posSide: "long", side: "sell" },
      { ts: String(now - 120_000), bkPx: "100", sz: "5", posSide: "short", side: "buy" },
      { ts: String(now - 2 * 3_600_000), bkPx: "100", sz: "99", posSide: "long", side: "sell" },
    ] }] };
    expect(parseOkxLiquidations(raw, 0.01, now)).toEqual({ longUsd: 10, shortUsd: 5, count: 2, coveredMinutes: 60 });
    expect(() => parseOkxLiquidations({ code: "50011", msg: "rate limit" }, 0.01, now)).toThrow();
  });

  it("Hyperliquid contexts by asset name", () => {
    const raw = [{ universe: [{ name: "BTC" }, { name: "DOGE" }, { name: "ETH" }] }, [{ funding: "0.00001", markPx: "100", oraclePx: "99", openInterest: "10" }, {}, { funding: "-0.00002", markPx: "10", oraclePx: "10", openInterest: "5" }]];
    const r = parseHlContexts(raw, ["BTC", "ETH"]);
    expect(r.BTC?.oiUsd).toBe(1000);
    expect(r.BTC?.premium).toBeCloseTo(1 / 99);
    expect(r.ETH?.funding1h).toBe(-0.00002);
    expect(r.DOGE).toBeUndefined();
  });

  it("book and trade statistics", () => {
    const book = bookStats({ bids: [["99.9", "10"], ["99", "10"], ["90", "100"]], asks: [["100.1", "5"], ["101.5", "100"]] });
    expect(book.bidUsd1).toBeCloseTo(99.9 * 10 + 99 * 10);
    expect(book.askUsd1).toBeCloseTo(100.1 * 5);
    expect(book.imbalance1).toBeGreaterThan(0);
    const t = tradeStats([{ p: "100", q: "3000", T: 0, m: false }, { p: "100", q: "1", T: 60_000, m: true }], 250_000);
    expect(t.largeCount).toBe(1);
    expect(t.largeBuyUsd).toBe(300_000);
    expect(t.windowSec).toBe(60);
  });

  it("CVD: strong one-sided taker flow without price progress is flagged as absorption", () => {
    const bars: Bar[] = Array.from({ length: 12 }, (_, i) => ({ t: i, o: 100, h: 100.1, l: 99.9, c: i % 2 ? 99.98 : 100.02, v: 10, tb: 8 }));
    const r = cvdFromBars(bars);
    expect(r.cvd1hUsd).toBeGreaterThan(0);
    expect(r.absorption).toBe("buy_absorbed");
  });

  it("FRED CSV skips missing values, RSS extracts titles, assets and tags", () => {
    expect(parseFredCsv("DATE,DGS10\n2026-12-15,4.9\n2026-12-16,.\n")).toEqual([{ date: "2026-12-15", value: 4.9 }]);
    const rss = `<rss><channel><item><title><![CDATA[SEC sues exchange over Bitcoin ETF &amp; more]]></title><link>https://x.test/a</link><pubDate>Thu, 17 Dec 2026 10:00:00 GMT</pubDate></item><item><title>No date</title></item></channel></rss>`;
    const items = parseRss(rss, "Test");
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe("SEC sues exchange over Bitcoin ETF & more");
    expect(items[0]?.assets).toEqual(["BTC"]);
    expect(items[0]?.tags).toEqual(expect.arrayContaining(["regulation", "etf"]));
  });

  it("hourly snapshots: one per asset per hour, bounded history", () => {
    const f = emptyContext();
    snapshot(f, ["BTC"], NOW);
    snapshot(f, ["BTC"], NOW + 10 * 60_000);
    expect(f.history).toHaveLength(1);
    snapshot(f, ["BTC"], NOW + 100 * 86_400_000);
    expect(f.history).toHaveLength(1);
  });

  it("monthly snapshot archive keeps archived points and adds only the month's new hours", () => {
    const snap = (t: number, asset: string) => ({ t, asset, price: 1 }) as ContextSnapshot;
    const dec = Date.UTC(2026, 11, 1);
    const old = [snap(dec, "BTC")];
    const history = [snap(dec - 3_600_000, "BTC"), snap(dec, "BTC"), snap(dec + 3_600_000, "ETH")];
    const out = monthSnapshots(old, history, "2026-12");
    expect(out.map((h) => `${h.asset}@${h.t}`)).toEqual([`BTC@${dec}`, `ETH@${dec + 3_600_000}`]);
    // A rolling history that lost the month's first hours does not erase them from the archive.
    expect(monthSnapshots(out, [], "2026-12")).toHaveLength(2);
  });

  it("correlation", () => {
    expect(correlation([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [2, 4, 6, 8, 10, 12, 14, 16, 18, 20])).toBeCloseTo(1);
  });
});

describe("market structure", () => {
  const mk = (closes: number[]): Bar[] => closes.map((c, i) => ({ t: i * 3_600_000, o: c, h: c + 0.5, l: c - 0.5, c, v: 1, tb: 0.5 }));
  it("detects higher highs / higher lows and a break of structure", () => {
    const up = [10, 11, 12, 13, 12, 11, 10.5, 11, 12, 13, 14, 15, 14, 13, 12.5, 13, 14, 15, 16, 17, 18];
    const s = marketStructure(mk(up), 2);
    expect(s.highs).toBe("HH");
    expect(s.lows).toBe("HL");
    expect(s.trend).toBe("bullish");
  });

  it("volume profile and key levels around the price", () => {
    const bars = mk([10, 11, 10, 11, 10, 11, 10, 11, 10, 11, 10, 12, 9, 10.5]);
    const vp = volumeProfile(bars, 10);
    expect(vp && vp.valueAreaLow <= vp.poc && vp.poc <= vp.valueAreaHigh).toBe(true);
    const lv = keyLevels(10.5, { h1: bars, h4: [], d1: [], m5: [] });
    expect(lv.filter((l) => l.kind === "resistance").every((l) => l.price > 10.5)).toBe(true);
    expect(lv.filter((l) => l.kind === "support").every((l) => l.price < 10.5)).toBe(true);
  });
});
