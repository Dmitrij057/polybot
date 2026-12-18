import { FLAT_K, featureContext } from "./dataset.js";
import { buildExtCtx, extRow } from "./experiment.js";
import { extFeature, EXT_VERSION, LAYER_IDS, LAYERS, type ExtFeatureDef, type LayerId } from "./ext/layers.js";
import type { PitSeries } from "./ext/pit.js";
import { featureRow, groupOf, type FeatureGroup } from "./features.js";
import { HORIZONS, type HorizonId, type HorizonSpec } from "./horizons.js";
import { CLIP, predictStd, standardize } from "./logistic.js";
import { ENGINE_VERSION, modelKey, type Decision, type HorizonModel, type ModelsFile } from "./model-file.js";
import { regimeAt, type Regime } from "./regime.js";
import { aggregateBars, closedBars, TF_MS, type Bar } from "./series.js";

/** Raw source bars from the exchange (the newest one may still be open). */
export type LiveBars = Record<"5m" | "1h" | "1d", Bar[]>;

export interface FactorContribution {
  /** Feature id, or "time" for the hour-of-day pair. */
  id: string;
  /** Base feature group, or the additional layer the feature belongs to. */
  group: FeatureGroup | LayerId;
  /** Raw feature value (dimensionless, see features.ts). */
  value: number;
  /** Contribution to logit(up) − logit(down); > 0 favours a rise. */
  contribution: number;
}

export type ForecastStatus = "ok" | "insufficient_data" | "no_model";

export interface HorizonForecast {
  asset: string;
  horizon: HorizonId;
  status: ForecastStatus;
  statusReason: string | null;
  /** Close time of the last bar used (ms) and the outcome time. */
  origin: number;
  target: number;
  price: number;
  /** [down, flat, up]; null when no forecast can be made. */
  p: [number, number, number] | null;
  /** Historical class frequencies (the baseline) for comparison. */
  pBase: [number, number, number] | null;
  basis: Decision;
  basisReason: string;
  /** 80% range and median of the price at `target`. */
  range: { lo: number; mid: number; hi: number } | null;
  /** Half-width of the flat band in % of price. */
  flatBandPct: number | null;
  sigmaHPct: number | null;
  regime: Regime | null;
  /** Model contributions, strongest first (only when the trained model is used). */
  factors: FactorContribution[] | null;
  /** Issued within the allowed delay after the origin bar closed (only those are validated). */
  onTime: boolean;
  /** When the next forecast for this horizon is issued (next close of its bar timeframe). */
  nextIssueAt: number;
  modelTrainedAt: string | null;
  /** How the probabilities were obtained (modules, sources, missing data, effect of the layers). Optional for older readers. */
  analysis?: ForecastAnalysis | undefined;
}

export type ModuleUse = "used" | "not_selected" | "missing_data" | "research_only" | "no_data";

export interface ForecastAnalysis {
  /** Which engine produced p: base model / climatology / multi-source model. */
  engine: "model" | "baseline" | "multi_source";
  /** Layers whose features entered p (empty unless engine = multi_source). */
  layers: LayerId[];
  modules: Array<{ id: "structure" | LayerId; use: ModuleUse; reason: string | null }>;
  /** Probabilities of the base forecast (before the additional layers), for the delta. */
  pCore: [number, number, number] | null;
  /** Inputs that were missing for a deployed layer (the base forecast was used instead). */
  missing: string[];
}

/** Live point-in-time series of the additional layers (per asset) and other assets' bars. */
export interface ExtLive {
  series: Record<string, Record<string, PitSeries>>;
  /** Layer load errors per asset. */
  errors: Record<string, Partial<Record<LayerId, string[]>>>;
}

export interface EngineInput {
  asset: string;
  bars: LiveBars;
  /** BTC bars for cross-asset features (omit for BTC itself). */
  refBars?: LiveBars | undefined;
  models: ModelsFile | null;
  now: number;
  /** All assets' live bars (cross features of the layers). */
  peers?: Record<string, LiveBars> | undefined;
  ext?: ExtLive | undefined;
}

const blank = (asset: string, spec: HorizonSpec, status: ForecastStatus, reason: string, extra: Partial<HorizonForecast> = {}): HorizonForecast => ({
  asset,
  horizon: spec.id,
  status,
  statusReason: reason,
  origin: 0,
  target: 0,
  price: 0,
  p: null,
  pBase: null,
  basis: "baseline",
  basisReason: "",
  range: null,
  flatBandPct: null,
  sigmaHPct: null,
  regime: null,
  factors: null,
  onTime: false,
  nextIssueAt: 0,
  modelTrainedAt: null,
  ...extra,
});

export function horizonBars(src: LiveBars, spec: HorizonSpec, now: number): Bar[] {
  const closed = closedBars(src[spec.source], TF_MS[spec.source], now);
  return closedBars(aggregateBars(closed, TF_MS[spec.source], TF_MS[spec.bar]), TF_MS[spec.bar], now);
}

export function contributions(m: Pick<NonNullable<HorizonModel["model"]>, "scaler" | "w">, ids: readonly string[], x: Float64Array): FactorContribution[] {
  const z = standardize(x, m.scaler);
  const out: FactorContribution[] = [];
  let time: FactorContribution | null = null;
  ids.forEach((id, j) => {
    const c = (((m.w[1][j + 1] as number) - (m.w[0][j + 1] as number)) * Math.max(-CLIP, Math.min(CLIP, z[j] as number)));
    if (id === "hour_sin" || id === "hour_cos") {
      time ??= { id: "time", group: "time", value: 0, contribution: 0 };
      time.contribution += c;
      return;
    }
    out.push({ id, group: extFeature(id)?.layer ?? groupOf(id), value: x[j] as number, contribution: c });
  });
  if (time) out.push(time);
  return out.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
}

export function forecastHorizon(input: EngineInput, spec: HorizonSpec): HorizonForecast {
  const { asset, now } = input;
  const bars = horizonBars(input.bars, spec, now);
  const refBars = input.refBars ? horizonBars(input.refBars, spec, now) : undefined;
  const last = bars[bars.length - 1];
  if (!last) return blank(asset, spec, "insufficient_data", "нет закрытых свечей");
  const tf = TF_MS[spec.bar];
  const origin = last.t + tf;
  const base = { origin, target: origin + spec.ms, price: last.c, nextIssueAt: origin + tf };
  // A stale origin means the exchange data stopped updating: no forecast from old data.
  if (now - origin > Math.max(spec.ms, tf) + tf) return blank(asset, spec, "insufficient_data", "данные устарели", base);
  const ctx = featureContext(bars, tf, refBars);
  const i = bars.length - 1;
  const sigma = ctx.stats.sigma[i] as number;
  const entry = input.models?.engineVersion === ENGINE_VERSION ? input.models.models[modelKey(asset, spec.id)] : undefined;
  if (!entry) {
    return blank(asset, spec, "no_model", input.models ? "модель обучена на другой версии признаков — нужен перезапуск обучения" : "модель ещё не обучена", base);
  }
  const x = featureRow(ctx, i, entry.featureIds);
  const regime = regimeAt(bars, ctx.stats, i);
  if (!x || !Number.isFinite(sigma) || !regime) return blank(asset, spec, "insufficient_data", "недостаточно непрерывной истории свечей для расчёта признаков", base);
  const useModel = entry.decision === "model" && entry.model !== null;
  const pCore = useModel && entry.model ? predictStd(entry.model, standardize(x, entry.model.scaler)) : entry.climatology;
  const sigmaH = sigma * Math.sqrt(spec.steps);
  // ---- Multi-source model (only where it passed the test period; any missing input → base forecast) ----
  const ext = entry.ext && entry.ext.extVersion === EXT_VERSION ? entry.ext : undefined;
  let p = pCore;
  let factors: FactorContribution[] | null = useModel && entry.model ? contributions(entry.model, entry.featureIds, x) : null;
  const missing: string[] = [];
  let used = false;
  if (ext) {
    const feats = ext.featureIds.slice(entry.featureIds.length).map((id) => extFeature(id));
    if (feats.some((f) => !f)) missing.push("признаки модели отсутствуют в этой версии");
    else {
      const peers: Record<string, Bar[]> = {};
      for (const [a, b] of Object.entries(input.peers ?? {})) peers[a] = horizonBars(b, spec, now);
      const ectx = buildExtCtx(asset, tf, bars, peers, input.ext?.series[asset] ?? {});
      const fs = feats as ExtFeatureDef[];
      const row = extRow(ectx, i, fs);
      if (!row) {
        for (const f of fs) if (f.compute(ectx, i) === null) missing.push(f.title);
        for (const l of ext.layers) for (const e of input.ext?.errors[asset]?.[l as LayerId] ?? []) missing.push(e);
      } else {
        const full = new Float64Array(x.length + row.length);
        full.set(x, 0);
        full.set(row, x.length);
        p = predictStd(ext.model, standardize(full, ext.model.scaler));
        factors = contributions(ext.model, ext.featureIds, full);
        used = true;
      }
    }
  }
  const analysis: ForecastAnalysis = {
    engine: used ? "multi_source" : useModel ? "model" : "baseline",
    layers: used && ext ? (ext.layers as LayerId[]) : [],
    modules: [
      { id: "structure", use: "used", reason: useModel ? null : "базовая модель не лучше исторических частот — используется климатология" },
      ...LAYER_IDS.map((l) => {
        const inExt = ext?.layers.includes(l) ?? false;
        const use: ModuleUse = !LAYERS[l].deployable ? "research_only" : inExt ? (used ? "used" : "missing_data") : "not_selected";
        return { id: l, use, reason: use === "missing_data" ? "данные слоя отсутствуют — использован базовый прогноз" : null };
      }),
    ],
    pCore: [pCore[0], pCore[1], pCore[2]],
    missing,
  };
  return {
    asset,
    horizon: spec.id,
    status: "ok",
    statusReason: null,
    ...base,
    p: [p[0], p[1], p[2]],
    pBase: entry.climatology,
    basis: useModel || used ? "model" : "baseline",
    basisReason: entry.decisionReason,
    range: { lo: last.c * Math.exp(entry.zq[0] * sigmaH), mid: last.c * Math.exp(entry.zq[1] * sigmaH), hi: last.c * Math.exp(entry.zq[2] * sigmaH) },
    flatBandPct: (Math.exp(FLAT_K * sigmaH) - 1) * 100,
    sigmaHPct: sigmaH * 100,
    regime,
    factors: factors ? factors.filter((f) => Math.abs(f.contribution) >= 0.01) : null,
    onTime: now - origin <= spec.maxIssueDelayShare * spec.ms,
    modelTrainedAt: used && ext ? ext.trainedAt : (input.models?.trainedAt ?? null),
    analysis,
  };
}

export function forecastAsset(input: EngineInput): HorizonForecast[] {
  return HORIZONS.map((spec) => forecastHorizon(input, spec));
}
