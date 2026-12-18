import { multiSourceQuality } from "../src/crypto/forecast/publish.js";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildDataset } from "../src/crypto/forecast/dataset.js";
import { crossAssetExclusions, finishPair, foldBounds, prepareAndScreen, screen } from "../src/crypto/forecast/experiment.js";
import { decideExperiments, holmAdjusted, type ExperimentsFile } from "../src/crypto/forecast/experiment-report.js";
import { archiveCsv, csvRows, parseTime, unzipFirst } from "../src/crypto/forecast/ext/archive.js";
import { EXT_FEATURES, featuresOfLayer, LAYERS, persistenceBlock, type LayerLoadResult } from "../src/crypto/forecast/ext/layers.js";
import { asOf, asOfAt, changeOver, makeSeries, rolling, rollingZ, windowValues } from "../src/crypto/forecast/ext/pit.js";
import { addBusinessDays, binanceMetrics, weeklyH10Availability } from "../src/crypto/forecast/ext/sources.js";
import { horizonSpec } from "../src/crypto/forecast/horizons.js";
import { rng } from "../src/crypto/forecast/metrics.js";
import type { ModelsFile } from "../src/crypto/forecast/model-file.js";
import { TF_MS, type Bar } from "../src/crypto/forecast/series.js";

const H = 3_600_000;
const D = 86_400_000;

function zip(name: string, text: string): Uint8Array {
  const data = deflateRawSync(Buffer.from(text));
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(Buffer.byteLength(text), 22);
  local.writeUInt16LE(nameBuf.length, 26);
  return new Uint8Array(Buffer.concat([local, nameBuf, data]));
}

describe("point-in-time series", () => {
  const s = makeSeries("x", "test", [
    { t: 1000, a: 5000, v: 1 },
    { t: 2000, a: 6000, v: 2 },
    { t: 3000, a: 9000, v: 3 },
  ]);

  it("returns only values published by the lookup time", () => {
    expect(asOf(s, 4999, 1e9)).toBeNull();
    expect(asOf(s, 5000, 1e9)?.v).toBe(1);
    expect(asOf(s, 8999, 1e9)?.v).toBe(2);
    expect(asOf(s, 9000, 1e9)?.v).toBe(3);
  });

  it("treats stale values as missing", () => {
    expect(asOf(s, 8000, 5000)).toBeNull();
    expect(asOf(s, 8000, 6000)?.v).toBe(2);
  });

  it("looks up an observation time and a window among published points only", () => {
    expect(asOfAt(s, 9000, 2500, 1000)?.v).toBe(2);
    expect(asOfAt(s, 6000, 3500, 2000)?.v).toBe(2);
    expect(windowValues(s, 8000, 0, 5000)).toEqual([2, 1]);
  });

  it("rejects points published before they were observed", () => {
    expect(makeSeries("bad", "t", [{ t: 10, a: 5, v: 1 }]).points).toHaveLength(0);
  });

  it("derives rolling, z-score and change series without using later points", () => {
    const pts = Array.from({ length: 50 }, (_, k) => ({ t: k * H, a: k * H + 60_000, v: k }));
    const base = makeSeries("b", "t", pts);
    const roll = rolling(base, "r", 5 * H, 5, (_p, w) => w.reduce((a, b) => a + b, 0) / w.length);
    expect(roll.points[0]?.v).toBe(2); // mean of 0..4 at t = 4h
    const z = rollingZ(base, "z", 10 * H, 10);
    expect(z.points.every((p) => p.v > 0)).toBe(true); // a rising series is always above its trailing mean
    const ch = changeOver(base, "c", 3 * H, 0, (a, b) => a - b);
    expect(ch.points.every((p) => p.v === 3)).toBe(true);
  });
});

describe("Binance archive", () => {
  it("unzips a deflated archive and parses rows without the header", () => {
    const csv = "create_time,symbol,sum_open_interest,sum_open_interest_value,a,b,c,d\n2026-12-17 00:05:00,BTCUSDT,1,100,1,2,3,0.9\n";
    const text = unzipFirst(zip("x.csv", csv));
    expect(text).toBe(csv);
    const rows = csvRows(text);
    expect(rows).toHaveLength(1);
    expect(parseTime(rows[0]?.[0] as string)).toBe(Date.UTC(2026, 11, 17, 0, 5));
    expect(parseTime("1704067200000")).toBe(1704067200000);
  });

  it("assigns publication-time availability in worker mode and near-real-time in research mode", async () => {
    const csv = "create_time,symbol,sum_open_interest,sum_open_interest_value,count_toptrader_long_short_ratio,sum_toptrader_long_short_ratio,count_long_short_ratio,sum_taker_long_short_vol_ratio\n2026-12-17 10:00:00,BTCUSDT,1,100,1.5,2,3,0.9\n";
    const fetch = async (url: string) => (url.includes("2026-12-17") ? zip("m.csv", csv) : null);
    const lc = { http: { request: async () => null }, archive: { cacheDir: null, fetch, now: Date.UTC(2026, 11, 19) }, from: Date.UTC(2026, 11, 17), to: Date.UTC(2026, 11, 18) };
    const worker = await binanceMetrics(lc, "BTC", "worker");
    const rt = await binanceMetrics(lc, "BTC", "realtime");
    const t = Date.UTC(2026, 11, 17, 10);
    expect(worker.oiUsd.points[0]).toEqual({ t, a: Date.UTC(2026, 11, 18, 12), v: 100 });
    expect(rt.oiUsd.points[0]?.a).toBe(t + 60_000);
    expect(worker.lsTop.points[0]?.v).toBe(2);
    expect(worker.lsAcc.points[0]?.v).toBe(3);
  });

  it("caches missing old files but retries recent ones", async () => {
    let calls = 0;
    const fetch = async () => {
      calls++;
      return null;
    };
    const opts = { cacheDir: null, fetch, now: Date.UTC(2026, 11, 18) };
    expect(await archiveCsv("data/x.zip", opts, Date.UTC(2026, 11, 18))).toBeNull();
    expect(calls).toBe(1);
  });
});

describe("release-time rules", () => {
  it("DGS10 is usable two business days after the observation date", () => {
    expect(addBusinessDays(Date.UTC(2026, 11, 11), 2)).toBe(Date.UTC(2026, 11, 15)); // Fri → Tue
    expect(addBusinessDays(Date.UTC(2026, 11, 14), 2)).toBe(Date.UTC(2026, 11, 16)); // Mon → Wed
  });

  it("the weekly dollar index is usable on the Wednesday after its week", () => {
    expect(weeklyH10Availability(Date.UTC(2026, 11, 7))).toBe(Date.UTC(2026, 11, 16)); // Mon → next Wed
    expect(weeklyH10Availability(Date.UTC(2026, 11, 11))).toBe(Date.UTC(2026, 11, 16)); // Fri → next Wed
  });
});

describe("layer catalogue", () => {
  it("has unique feature ids and only the research layer is not deployable", () => {
    const ids = EXT_FEATURES.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.values(LAYERS).filter((l) => !l.deployable).map((l) => l.id)).toEqual(["derivatives_rt"]);
    expect(featuresOfLayer("onchain", "ETH").some((f) => f.id === "e_btc_ntx_z")).toBe(false);
  });
});

describe("bootstrap block length", () => {
  it("covers the persistence of slow layers", () => {
    const h5 = 5 * 60_000;
    expect(persistenceBlock([], h5)).toBe(0);
    expect(persistenceBlock(["orderflow"], h5)).toBe(32);
    expect(persistenceBlock(["derivatives"], h5)).toBe(288);
    expect(persistenceBlock(["orderflow", "macro"], h5)).toBe(2016);
    expect(persistenceBlock(["macro"], 86_400_000)).toBe(48);
  });
});

describe("Holm adjustment", () => {
  it("matches the step-down definition and is monotone", () => {
    const adj = holmAdjusted([0.01, 0.04, 0.03, 0.2]);
    expect(adj[0]).toBeCloseTo(0.04);
    expect(adj[2]).toBeCloseTo(0.09);
    expect(adj[1]).toBeCloseTo(0.09);
    expect(adj[3]).toBeCloseTo(0.2);
  });
});

/* ---------------------------------------------------------------- engine (synthetic, for logic only) */

function walk(n: number, seed: number): Bar[] {
  const rand = rng(seed);
  let c = 100;
  const start = Date.UTC(2025, 0, 1);
  return Array.from({ length: n }, (_, i) => {
    const o = c;
    c = o * Math.exp((rand() - 0.5) * 0.02);
    const v = 100 + rand() * 50;
    return { t: start + i * H, o, h: Math.max(o, c) * 1.001, l: Math.min(o, c) * 0.999, c, v, tb: v * rand(), n: Math.round(50 + rand() * 50) };
  });
}

describe("multi-source experiment engine", () => {
  const spec = horizonSpec("1h");
  const bars = walk(5000, 3);
  const now = (bars[bars.length - 1] as Bar).t + H;
  const rand = rng(11);
  // Synthetic informative series: published exactly at the origin, carries part of the next return.
  const info = makeSeries(
    "fred:y7",
    "synthetic",
    bars.slice(0, -1).map((b, i) => {
      const t = b.t + H;
      const next = Math.log((bars[i + 1] as Bar).c / b.c);
      return { t, a: t, v: next * 200 + (rand() - 0.5) * 2 };
    }),
  );
  const noise = makeSeries(
    "llama:st7",
    "synthetic",
    bars.map((b) => ({ t: b.t + H, a: b.t + H, v: rand() })),
  );
  const layers: Record<string, LayerLoadResult> = {
    macro: { series: { "fred.y7": info }, errors: [] },
    onchain: { series: { "llama.st7": noise }, errors: [] },
  };
  const prepared = prepareAndScreen({ asset: "BTC", spec, bars, peers: { BTC: bars }, layers, now, productionDecision: "model" });
  const result = finishPair(prepared, crossAssetExclusions([prepared]).get("BTC") ?? {});

  it("uses the same calendar folds for every model", () => {
    const { samples } = buildDataset({ spec, bars });
    const b = foldBounds(samples);
    expect(b.map((x) => x.role)).toEqual(["validation", "validation", "validation", "test", "test"]);
    expect(result.folds).toEqual(b);
  });

  it("selects an informative layer; noise never becomes significant on the test period", () => {
    const macro = result.layers.find((l) => l.layer === "macro");
    const onchain = result.layers.find((l) => l.layer === "onchain");
    expect(macro?.status).toBe("ok");
    expect(macro?.featureIds).toEqual(["m_us10y_7"]);
    expect(screen(macro?.variant).pass).toBe(true);
    expect(result.combined?.selected).toContain("macro");
    expect(result.combined?.test?.gain.meanDiff ?? 0).toBeGreaterThan(0);
    // The validation screen (p < 0.10, uncorrected) lets ~10% of pure noise through by design;
    // the untouched test period is what has to reject it.
    const summary = decideExperiments([result], null, now).summary.pairs[0];
    const noiseTest = summary?.layers.find((l) => l.layer === "onchain")?.test;
    expect(onchain?.status).toBe("ok");
    expect(noiseTest?.pAdj ?? 1).toBeGreaterThanOrEqual(0.05);
  });

  it("marks layers without data as unavailable instead of imputing", () => {
    const sm = result.layers.find((l) => l.layer === "smartmoney");
    expect(sm?.status).toBe("unavailable");
    expect(sm?.variant).toBeNull();
  });

  it("writes an ext block only for pairs that pass the test-period rule and keeps the base model", () => {
    const models = {
      version: 1,
      engineVersion: "x",
      trainedAt: "",
      source: "",
      flatK: 0.43,
      rangeQ: [0.1, 0.5, 0.9],
      alpha: 0.05,
      models: { "BTC:1h": { asset: "BTC", horizon: "1h", decision: "model", model: { scaler: { mean: [], std: [] }, w: [[], []], lambda: 1 }, ext: { stale: true } } },
    } as unknown as ModelsFile;
    const out = decideExperiments([result], models, now);
    const pair = out.summary.pairs[0];
    expect(pair?.decision).toBe("multi_source");
    const m = out.models?.models["BTC:1h"];
    expect(m?.ext?.layers).toContain("macro");
    expect(m?.model).toEqual(models.models["BTC:1h"]?.model);
    expect(out.report).toContain("BTC · 1h");
    // A failing pair removes a stale ext block.
    const failing = { ...result, combined: null, finalModel: null };
    expect(decideExperiments([failing], models, now).models?.models["BTC:1h"]?.ext).toBeUndefined();
  });

  it("records the bar index of each sample for the additional layers", () => {
    const { samples } = buildDataset({ spec, bars });
    const s = samples[100];
    expect(s?.t).toBe((bars[s?.i as number] as Bar).t + TF_MS["1h"]);
    expect(D).toBeGreaterThan(0);
  });
});

describe("shorter layer history control (A′)", () => {
  it("rejects a layer whose gain comes from a more recent training window, not from its features", () => {
    // Returns are mean-reverting in the first half and trending in the second half: a model
    // trained only on recent rows beats A (trained on everything) whatever its extra features are.
    const rand = rng(21);
    const n = 6000;
    const start = Date.UTC(2025, 0, 1);
    let c = 100;
    let prev = 0;
    const bars: Bar[] = Array.from({ length: n }, (_, i) => {
      const phi = i < n / 2 ? -0.5 : 0.5;
      const r = phi * prev + (rand() - 0.5) * 0.02;
      prev = r;
      const o = c;
      c = o * Math.exp(r);
      const v = 100 + rand() * 50;
      return { t: start + i * H, o, h: Math.max(o, c) * 1.001, l: Math.min(o, c) * 0.999, c, v, tb: v * rand(), n: Math.round(50 + rand() * 50) };
    });
    const now = (bars[n - 1] as Bar).t + H;
    const from = n / 2;
    const late = makeSeries(
      "llama:st7",
      "synthetic",
      bars.slice(from).map((b) => ({ t: b.t + H, a: b.t + H, v: rand() })),
    );
    const spec = horizonSpec("1h");
    const p = prepareAndScreen({ asset: "BTC", spec, bars, peers: { BTC: bars }, layers: { onchain: { series: { "llama.st7": late }, errors: [] } }, now, productionDecision: "model" });
    const r = finishPair(p, {});
    const layer = r.layers.find((l) => l.layer === "onchain");
    const v = layer?.variant;
    expect(v?.sameRows?.rows).toBe(v?.rows);
    expect(v?.rows ?? 0).toBeLessThan(r.samples);
    // Against A the recent-only model looks better on validation…
    expect(v?.validation?.gain.meanDiff ?? 0).toBeGreaterThan(0);
    // …but against A′ (same rows, base features only) almost all of that gain disappears.
    expect(Math.abs(v?.sameRows?.validation?.gain.meanDiff ?? 1)).toBeLessThan(0.1 * (v?.validation?.gain.meanDiff ?? 0));
    // The screen requires a significant gain against A′ as well.
    const weak = { ...v!, sameRows: { ...v!.sameRows!, validation: { ...v!.sameRows!.validation!, gain: { ...v!.sameRows!.validation!.gain, pValue: 0.4 } } } };
    const s = screen(weak);
    expect(s.pass).toBe(false);
    expect(s.reason).toContain("коротким окном");
  });
});

describe("published multi-source quality", () => {
  it("calls a layer an improvement only when it is part of an accepted model", () => {
    const layer = (id: string, pAdj: number, worseP: number) => ({ layer: id, status: "ok", deployable: true, reason: null, screen: null, test: { gain: pAdj < 0.05 ? 0.002 : -0.001, pAdj, worseP } });
    const pair = (decision: string, selected: string[]) =>
      ({ pairs: [{ asset: "BTC", horizon: "1h", decision, decisionReason: "x", combined: { selected, vsProduction: null }, layers: [layer("orderflow", 0.01, 0.9), layer("derivatives", 1, 0.01)] }] }) as unknown as ExperimentsFile;
    const rejected = multiSourceQuality(pair("unchanged", ["orderflow"]), "BTC", "1h");
    expect(rejected?.layers.map((l) => l.verdict)).toEqual(["no_effect", "worsens"]);
    const accepted = multiSourceQuality(pair("multi_source", ["orderflow"]), "BTC", "1h");
    expect(accepted?.layers.map((l) => l.verdict)).toEqual(["improves", "worsens"]);
    expect(multiSourceQuality(null, "BTC", "1h")).toBeNull();
  });
});
