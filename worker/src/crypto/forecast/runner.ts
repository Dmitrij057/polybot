import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { atomicWriteJson, type StorageAdapter } from "../../storage.js";
import type { HttpClient } from "../../utils/http.js";
import { createLogger, errorMessage } from "../../utils/logger.js";
import { parseBinanceKlines, symbolOf } from "../sources/binance.js";
import { emptyContext, monthSnapshots, refreshContext, validateContextFile, type ContextFile, type ContextSnapshot } from "./context.js";
import { forecastAsset, horizonBars, type ExtLive, type HorizonForecast, type LiveBars } from "./engine.js";
import type { ExperimentsFile } from "./experiment-report.js";
import { loadExtLive } from "./ext/live.js";
import { horizonSpec } from "./horizons.js";
import { ENGINE_VERSION, type ModelsFile } from "./model-file.js";
import { writeForecastPublic } from "./publish.js";
import { barsFromCandles, cleanBars, closedBars, TF_MS, type Bar } from "./series.js";
import { keyLevels, summarizeTimeframe, volumeProfile, type KeyLevel, type TimeframeSummary, type VolumeProfile } from "./structure.js";
import { closeAt, emptyForecasts, recordForecasts, resolvePending, validateForecastsFile, type ForecastsFile } from "./validation.js";

const log = createLogger("crypto-forecast");
const REFERENCE = "BTC";

export interface ForecastDeps {
  http: HttpClient;
  storage: StorageAdapter;
  dataDir: string;
  publicDir: string | null;
  persist: boolean;
  assets: string[];
  binanceVisionUrl: string;
  modelsFile: string;
  context: boolean;
  now: number;
  deadline: number;
}

export interface DataQuality {
  status: "ok" | "degraded" | "insufficient";
  /** Age of the last closed 5m bar, minutes. */
  lastBarAgeMin: number | null;
  /** Missing 5m bars in the last 24 hours. */
  gaps24h: number;
  /** 5m bars in the last 24h whose return exceeds 12σ of the day (kept, flagged). */
  outliers24h: number;
  /** Max price divergence between Binance, Coinbase and Hyperliquid, %. */
  venueDivergencePct: number | null;
  issues: string[];
  /** Which venue/instrument each metric comes from. */
  sources: Record<string, string>;
}

export interface AssetForecastView {
  asset: string;
  price: number | null;
  priceTime: number | null;
  change24hPct: number | null;
  dataQuality: DataQuality;
  forecasts: HorizonForecast[];
  timeframes: TimeframeSummary[];
  levels: KeyLevel[];
  volumeProfile7d: VolumeProfile | null;
  /** Hourly closes for the chart (last 7 days): [t, close]. */
  chart1h: Array<[number, number]>;
  /** 5m closes for the last 24h: [t, close]. */
  chart5m: Array<[number, number]>;
}

export interface ForecastRunReport {
  assets: AssetForecastView[];
  recorded: number;
  resolved: number;
  expired: number;
  requests: number;
  contextRefreshed: string[];
  errors: string[];
}

/** Multi-source experiment results (data/crypto-experiments.json), for explanations in the Mini App. */
export function loadExperiments(dataDir: string): ExperimentsFile | null {
  const p = path.join(dataDir, "crypto-experiments.json");
  if (!existsSync(p)) return null;
  try {
    const e = JSON.parse(readFileSync(p, "utf8")) as ExperimentsFile;
    return e.version === 1 && Array.isArray(e.pairs) ? e : null;
  } catch {
    return null;
  }
}

export function loadModels(dataDir: string, file: string): ModelsFile | null {
  const p = path.join(dataDir, file);
  if (!existsSync(p)) return null;
  try {
    const m = JSON.parse(readFileSync(p, "utf8")) as ModelsFile;
    return m.version === 1 && typeof m.models === "object" ? m : null;
  } catch {
    return null;
  }
}

async function fetchBars(http: HttpClient, base: string, asset: string, interval: "5m" | "1h" | "1d", limit = 1000, startTime?: number): Promise<Bar[]> {
  const raw = await http.request(base, { path: "/api/v3/klines", query: { symbol: symbolOf(asset), interval, limit, startTime } });
  return cleanBars(barsFromCandles(parseBinanceKlines(raw)));
}

export function dataQuality(bars: LiveBars, now: number, divergence: number | null): DataQuality {
  const m5 = closedBars(bars["5m"], TF_MS["5m"], now);
  const last = m5[m5.length - 1];
  const issues: string[] = [];
  const age = last ? (now - (last.t + TF_MS["5m"])) / 60_000 : null;
  const day = m5.filter((b) => b.t >= now - 86_400_000);
  const expected = Math.floor(86_400_000 / TF_MS["5m"]) - 1;
  const gaps = Math.max(0, expected - day.length);
  const rets = day.slice(1).map((b, i) => Math.log(b.c / (day[i] as Bar).c));
  const sd = Math.sqrt(rets.reduce((s, r) => s + r * r, 0) / Math.max(rets.length, 1));
  const outliers = sd > 0 ? rets.filter((r) => Math.abs(r) > 12 * sd).length : 0;
  if (age === null) issues.push("нет свечей Binance spot");
  else if (age > 15) issues.push(`последняя свеча устарела на ${Math.round(age)} мин`);
  if (gaps > 3) issues.push(`пропущено свечей 5m за сутки: ${gaps}`);
  if (outliers > 0) issues.push(`аномальные скачки цены (>12σ) за сутки: ${outliers}`);
  if (divergence !== null && divergence > 1) issues.push(`расхождение цен между площадками ${divergence.toFixed(2)}%`);
  const insufficient = age === null || age > 60 || m5.length < 300;
  return {
    status: insufficient ? "insufficient" : issues.length ? "degraded" : "ok",
    lastBarAgeMin: age === null ? null : Math.round(age * 10) / 10,
    gaps24h: gaps,
    outliers24h: outliers,
    venueDivergencePct: divergence,
    issues,
    sources: {
      price: "Binance spot (data-api.binance.vision), пара к USDT",
      forecast: "Binance spot: свечи 5m/1h/1d, taker-buy объём",
      derivatives: "OKX USDT-перпетуал и Hyperliquid перпетуал — показываются раздельно",
      orderflow: "Binance spot: стакан и агрегированные сделки",
    },
  };
}

/** One forecasting pass: fetch → forecast → validate → context → publish. Never throws for API errors. */
export async function runForecast(deps: ForecastDeps): Promise<ForecastRunReport> {
  const { http, now } = deps;
  const errors: string[] = [];
  const models = loadModels(deps.dataDir, deps.modelsFile);
  if (!models) errors.push("модели не найдены: выполните npm run crypto:train -w worker -- --write");
  else if (models.engineVersion !== ENGINE_VERSION) errors.push(`модели обучены для версии признаков ${models.engineVersion}, текущая ${ENGINE_VERSION}`);
  const [fc, ctx] = await Promise.all([
    deps.storage.load("crypto-forecasts", (raw) => tryValidate(raw, validateForecastsFile), emptyForecasts),
    deps.storage.load("crypto-context", (raw) => tryValidate(raw, validateContextFile), emptyContext),
  ]);
  const forecasts: ForecastsFile = fc.value;
  const context: ContextFile = ctx.value;
  const assets = [REFERENCE, ...deps.assets.filter((a) => a !== REFERENCE)].filter((a) => deps.assets.includes(a) || a === REFERENCE);

  // ---- Live bars (Binance spot only: the models were trained on this market) ----
  const live: Record<string, LiveBars> = {};
  for (const a of assets) {
    if (Date.now() > deps.deadline) {
      errors.push(`прогноз: исчерпан лимит времени перед ${a}`);
      break;
    }
    try {
      const [m5, h1, d1] = await Promise.all([fetchBars(http, deps.binanceVisionUrl, a, "5m"), fetchBars(http, deps.binanceVisionUrl, a, "1h"), fetchBars(http, deps.binanceVisionUrl, a, "1d")]);
      live[a] = { "5m": m5, "1h": h1, "1d": d1 };
    } catch (err) {
      errors.push(`${a}: свечи Binance недоступны: ${errorMessage(err)}`);
    }
  }

  // ---- Validation: resolve forecasts whose horizon has passed ----
  const priceAt = (asset: string, target: number) => {
    const b = live[asset];
    if (!b) return null;
    return closeAt(target, [
      { tfMs: TF_MS["5m"], bars: closedBars(b["5m"], TF_MS["5m"], now) },
      { tfMs: TF_MS["1h"], bars: closedBars(b["1h"], TF_MS["1h"], now) },
      { tfMs: TF_MS["1d"], bars: closedBars(b["1d"], TF_MS["1d"], now) },
    ]);
  };
  let res = resolvePending(forecasts, priceAt, now);
  // Targets older than the fetched windows (e.g. the Worker was down): fetch the exact bar, a few per run.
  const extra = new Map<string, number | null>();
  for (const rec of res.waiting.slice(0, 6)) {
    try {
      const bars = await fetchBars(http, deps.binanceVisionUrl, rec.asset, "5m", 1, rec.target - TF_MS["5m"]);
      const b = bars[0];
      extra.set(`${rec.asset}:${rec.target}`, b && b.t + TF_MS["5m"] === rec.target ? b.c : null);
    } catch (err) {
      errors.push(`проверка прогноза ${rec.id}: ${errorMessage(err)}`);
    }
  }
  if (extra.size) {
    const again = resolvePending(forecasts, (a, t) => extra.get(`${a}:${t}`) ?? null, now);
    res = { resolved: res.resolved + again.resolved, expired: res.expired + again.expired, waiting: again.waiting };
  }

  // ---- Context modules ----
  let contextRefreshed: string[] = [];
  if (deps.context && Date.now() < deps.deadline) {
    const bars: Record<string, { m5: Bar[]; d1: Bar[] }> = {};
    for (const [a, b] of Object.entries(live)) bars[a] = { m5: closedBars(b["5m"], TF_MS["5m"], now), d1: closedBars(b["1d"], TF_MS["1d"], now) };
    try {
      const r = await refreshContext(context, { http, assets: Object.keys(live).length ? assets : deps.assets, now, bars });
      contextRefreshed = r.refreshed;
      for (const [m, e] of Object.entries(r.errors)) errors.push(`контекст ${m}: ${e}`);
    } catch (err) {
      errors.push(`контекст: ${errorMessage(err)}`);
    }
  }

  // ---- Additional layers (only those used by a deployed multi-source model) ----
  let ext: ExtLive | undefined;
  if (Date.now() < deps.deadline) {
    try {
      const r = await loadExtLive({ http, storage: deps.storage, models, assets: deps.assets, now, deadline: deps.deadline, persist: deps.persist });
      ext = r.live;
      errors.push(...r.errors);
      if (r.refreshed.length) contextRefreshed = [...contextRefreshed, ...r.refreshed.map((x) => `ext:${x}`)];
    } catch (err) {
      errors.push(`слои прогноза: ${errorMessage(err)}`);
    }
  }

  // ---- Forecasts ----
  const views: AssetForecastView[] = [];
  const all: HorizonForecast[] = [];
  for (const a of deps.assets) {
    const b = live[a];
    if (!b) continue;
    const fcs = forecastAsset({ asset: a, bars: b, refBars: a === REFERENCE ? undefined : live[REFERENCE], models, now, peers: live, ext });
    const dq = dataQuality(b, now, context.crossVenue[a]?.maxDivergencePct ?? null);
    for (const f of fcs) {
      if (dq.status === "insufficient" && f.status === "ok") {
        f.status = "insufficient_data";
        f.statusReason = `недостаточно данных: ${dq.issues.join("; ")}`;
        f.p = null;
        f.factors = null;
        f.onTime = false;
      }
    }
    all.push(...fcs);
    views.push(assetView(a, b, fcs, dq, now));
  }
  const recorded = recordForecasts(forecasts, all, models?.engineVersion ?? ENGINE_VERSION, now);
  forecasts.updatedAt = new Date(now).toISOString();

  if (deps.persist) {
    await deps.storage.save("crypto-forecasts", forecasts);
    await deps.storage.save("crypto-context", context);
    await archiveSnapshots(deps.dataDir, context, now).catch((err) => log.warn(`snapshot archive: ${errorMessage(err)}`));
    if (deps.publicDir) await writeForecastPublic(deps.publicDir, { views, forecasts, context, models, now, experiments: loadExperiments(deps.dataDir) });
  }
  log.info(`forecast: ${all.filter((f) => f.status === "ok").length} forecasts, ${recorded} recorded, ${res.resolved} resolved, ${res.expired} expired; context: ${contextRefreshed.join(",") || "cached"}`);
  return { assets: views, recorded, resolved: res.resolved, expired: res.expired, requests: 0, contextRefreshed, errors };
}

/** Monthly archive `crypto-snapshots-YYYY-MM.json` next to the other data files (history for later experiments). */
async function archiveSnapshots(dataDir: string, context: ContextFile, now: number): Promise<void> {
  const month = new Date(now).toISOString().slice(0, 7);
  const file = path.join(dataDir, `crypto-snapshots-${month}.json`);
  let existing: ContextSnapshot[] = [];
  if (existsSync(file)) {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { snapshots?: unknown };
    if (!Array.isArray(raw.snapshots)) throw new Error(`${path.basename(file)}: invalid structure, not overwritten`);
    existing = raw.snapshots as ContextSnapshot[];
  }
  const snapshots = monthSnapshots(existing, context.history, month);
  if (snapshots.length === existing.length && existing.length > 0) return;
  await atomicWriteJson(file, { version: 1, month, note: "hourly observations at their hour; never backfilled", snapshots });
}

function tryValidate<T>(raw: unknown, f: (raw: unknown) => T): T | null {
  try {
    return f(raw);
  } catch {
    return null;
  }
}

function assetView(asset: string, b: LiveBars, forecasts: HorizonForecast[], dq: DataQuality, now: number): AssetForecastView {
  const m5 = closedBars(b["5m"], TF_MS["5m"], now);
  const h1 = closedBars(b["1h"], TF_MS["1h"], now);
  const d1 = closedBars(b["1d"], TF_MS["1d"], now);
  const h4 = horizonBars(b, horizonSpec("4h"), now);
  const last = m5[m5.length - 1];
  const dayAgo = m5.find((x) => x.t + TF_MS["5m"] >= now - 86_400_000);
  const timeframes = [summarizeTimeframe("1h", h1.slice(-300)), summarizeTimeframe("4h", h4), summarizeTimeframe("1d", d1)].filter((x): x is TimeframeSummary => x !== null);
  return {
    asset,
    price: last?.c ?? null,
    priceTime: last ? last.t + TF_MS["5m"] : null,
    change24hPct: last && dayAgo ? ((last.c - dayAgo.o) / dayAgo.o) * 100 : null,
    dataQuality: dq,
    forecasts,
    timeframes,
    levels: last ? keyLevels(last.c, { h1, h4, d1, m5 }) : [],
    volumeProfile7d: volumeProfile(h1.slice(-168)),
    chart1h: h1.slice(-168).map((x) => [x.t + TF_MS["1h"], x.c]),
    chart5m: m5.slice(-288).map((x) => [x.t + TF_MS["5m"], x.c]),
  };
}
