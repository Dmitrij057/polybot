import type { HttpClient } from "../../utils/http.js";
import { createLogger } from "../../utils/logger.js";
import { buildDataset, FLAT_K } from "./dataset.js";
import { loadKlineHistory } from "./history.js";
import { HORIZONS, type HorizonId, type HorizonSpec } from "./horizons.js";
import { holm } from "./metrics.js";
import { brief, ENGINE_VERSION, modelKey, type HorizonModel, type ModelsFile } from "./model-file.js";
import { aggregateBars, TF_MS, type Bar } from "./series.js";
import { evaluate, RANGE_Q, trainPredictor, walkForward } from "./walkforward.js";

const log = createLogger("crypto-train");
export const REFERENCE_ASSET = "BTC";
const DAY = 86_400_000;

export interface TrainOptions {
  http: HttpClient;
  baseUrl: string;
  assets: string[];
  horizons?: HorizonId[];
  cacheDir: string | null;
  now?: number;
  alpha?: number;
  folds?: number;
}

export type SourceBars = Record<"5m" | "1h" | "1d", Bar[]>;

export async function loadAssetHistory(opts: TrainOptions, asset: string, specs: HorizonSpec[], now: number): Promise<SourceBars> {
  const out: SourceBars = { "5m": [], "1h": [], "1d": [] };
  for (const src of ["5m", "1h", "1d"] as const) {
    const need = specs.filter((s) => s.source === src);
    if (need.length === 0) continue;
    // Warm-up margin on top of the training window.
    const days = Math.max(...need.map((s) => s.trainDays)) + Math.ceil((300 * Math.max(...need.map((s) => TF_MS[s.bar]))) / DAY) + 2;
    out[src] = await loadKlineHistory(opts.http, opts.baseUrl, asset, src, now - days * DAY, now, opts.cacheDir);
    log.info(`history ${asset} ${src}: ${out[src].length} bars`);
  }
  return out;
}

export const barsFor = (src: SourceBars, spec: HorizonSpec): Bar[] => aggregateBars(src[spec.source], TF_MS[spec.source], TF_MS[spec.bar]);

export function trainOne(asset: string, spec: HorizonSpec, bars: Bar[], refBars: Bar[] | undefined, now: number, folds: number): HorizonModel & { _p: number } {
  const { ids, samples: all } = buildDataset({ spec, bars, refBars });
  const samples = all.filter((s) => s.t >= now - spec.trainDays * DAY);
  const final = trainPredictor(samples, spec.ms);
  const base: HorizonModel = {
    asset,
    horizon: spec.id,
    featureIds: ids,
    decision: "baseline",
    decisionReason: "",
    model: final.model ? { scaler: final.model.scaler, w: final.model.w, lambda: final.model.lambda } : null,
    climatology: final.climatology,
    zq: final.zq,
    train: { from: samples[0]?.t ?? 0, to: samples[samples.length - 1]?.t ?? 0, n: samples.length },
    oos: null,
  };
  if (samples.length < 600) {
    base.decisionReason = `недостаточно данных: ${samples.length} наблюдений`;
    return { ...base, _p: 1 };
  }
  const wf = walkForward(samples, spec.ms, folds);
  const ev = evaluate(wf.records, spec.ms, TF_MS[spec.bar]);
  const byRegime: NonNullable<HorizonModel["oos"]>["byRegime"] = {};
  for (const [g, v] of Object.entries(ev.byRegime)) {
    byRegime[g as keyof typeof byRegime] = { n: v.model.n, model: { logLoss: v.model.logLoss, directionalAccuracy: v.model.directionalAccuracy }, baseline: { logLoss: v.baseline.logLoss } };
  }
  base.oos = {
    from: wf.records[0]?.t ?? 0,
    to: wf.records[wf.records.length - 1]?.t ?? 0,
    model: brief(ev.model),
    baseline: brief(ev.baseline),
    logLossGain: ev.logLossTest.meanDiff,
    ci90: ev.logLossTest.ci90,
    pValue: ev.logLossTest.pValue,
    holmPass: false,
    brierGain: ev.brierImprovement,
    direction: { gain: ev.directionTest.meanDiff, ci90: ev.directionTest.ci90, pValue: ev.directionTest.pValue, n: ev.directionTest.n },
    byRegime,
    calibration: ev.model.calibration,
    folds: wf.folds,
    trading: ev.trading,
  };
  return { ...base, _p: ev.logLossTest.pValue };
}

/** Trains and evaluates every asset × horizon; the deployment decision uses a Holm-corrected test. */
export async function trainAll(opts: TrainOptions): Promise<ModelsFile> {
  const now = opts.now ?? Date.now();
  const alpha = opts.alpha ?? 0.05;
  const specs = HORIZONS.filter((h) => !opts.horizons || opts.horizons.includes(h.id));
  const assets = [REFERENCE_ASSET, ...opts.assets.filter((a) => a !== REFERENCE_ASSET)];
  const history = new Map<string, SourceBars>();
  for (const a of assets) history.set(a, await loadAssetHistory(opts, a, specs, now));
  const results: Array<HorizonModel & { _p: number }> = [];
  for (const spec of specs) {
    const ref = barsFor(history.get(REFERENCE_ASSET) as SourceBars, spec);
    for (const asset of opts.assets) {
      const started = Date.now();
      const bars = asset === REFERENCE_ASSET ? ref : barsFor(history.get(asset) as SourceBars, spec);
      const r = trainOne(asset, spec, bars, asset === REFERENCE_ASSET ? undefined : ref, now, opts.folds ?? 5);
      log.info(`trained ${asset} ${spec.id}`, { n: r.train.n, gain: r.oos?.logLossGain, p: r.oos?.pValue, ms: Date.now() - started });
      results.push(r);
    }
  }
  const pass = holm(
    results.map((r) => r._p),
    alpha,
  );
  const models: ModelsFile["models"] = {};
  results.forEach((r, i) => {
    const { _p, ...m } = r;
    if (m.oos) {
      m.oos.holmPass = pass[i] as boolean;
      if (!m.model) m.decisionReason = "модель не обучена";
      else if (!m.oos.holmPass) m.decisionReason = `модель не превзошла базовый прогноз статистически значимо (p = ${_p.toFixed(3)}, поправка Холма)`;
      else if (m.oos.brierGain <= 0) m.decisionReason = "по Brier score модель не лучше базового прогноза";
      else {
        m.decision = "model";
        m.decisionReason = `модель лучше базового прогноза вне обучающей выборки (p = ${_p.toFixed(3)}, поправка Холма)`;
      }
    }
    models[modelKey(m.asset, m.horizon)] = m;
  });
  return {
    version: 1,
    engineVersion: ENGINE_VERSION,
    trainedAt: new Date(now).toISOString(),
    source: "binance-spot (data-api.binance.vision)",
    flatK: FLAT_K,
    rangeQ: RANGE_Q,
    alpha,
    models,
  };
}
