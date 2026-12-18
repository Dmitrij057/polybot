import path from "node:path";
import { atomicWriteJson } from "../../storage.js";
import type { ContextFile, ModuleId } from "./context.js";
import type { ExperimentsFile } from "./experiment-report.js";
import { EXT_VERSION } from "./ext/layers.js";
import { HORIZON_IDS } from "./horizons.js";
import { ENGINE_VERSION, modelKey, type ModelsFile } from "./model-file.js";
import type { AssetForecastView } from "./runner.js";
import { seriesKey, viewAccum, type ForecastsFile } from "./validation.js";

export interface ModuleInfo {
  id: ModuleId | "structure" | "smartMoney";
  /** Part of the forecast probabilities (only after walk-forward validation). */
  inModel: boolean;
  status: "ok" | "stale" | "error" | "never";
  updatedAt: number | null;
  error: string | null;
}

/**
 * Limitations shown in the app. They follow the models file: an additional source is
 * described as part of the probabilities only where an experiment accepted it.
 */
export function forecastLimitations(models: ModelsFile | null): string[] {
  const accepted = Object.entries(models?.models ?? {}).filter(([, m]) => m.ext && m.ext.extVersion === EXT_VERSION);
  // Horizons where the base forecast is the historical frequency (model not better), with the assets when not all.
  const entries = Object.values(models?.models ?? {});
  const baselineParts = HORIZON_IDS.flatMap((h) => {
    const all = entries.filter((m) => m.horizon === h);
    const base = all.filter((m) => m.decision !== "model" && !(m.ext && m.ext.extVersion === EXT_VERSION));
    if (base.length === 0) return [];
    return [base.length === all.length ? h : `${h} (${base.map((m) => m.asset).join(", ")})`];
  });
  const out = [
    accepted.length
      ? "Базовые вероятности рассчитываются по ценам и объёмам Binance spot и движению BTC; дополнительные источники добавлены только там, где на независимых данных доказано улучшение."
      : "Вероятности рассчитываются только по ценам и объёмам Binance spot и движению BTC; модель используется лишь там, где она статистически значимо лучше базового прогноза на данных, не участвовавших в обучении.",
  ];
  if (accepted.length) {
    const layers = [...new Set(accepted.flatMap(([, m]) => m.ext!.layers))];
    out.push(`Дополнительные слои (${layers.join(", ")}) используются в: ${accepted.map(([k]) => k.replace(":", " ")).join(", ")}. Если данные слоя недоступны, прогноз считается базовой моделью.`);
  }
  if (baselineParts.length) out.push(`На горизонтах ${baselineParts.join(", ")} модель не превзошла базовый прогноз — показываются исторические частоты исходов.`);
  out.push(
    "Модель в основном предсказывает размах движения (вероятность выйти из боковика); преимущество в угадывании направления небольшое.",
    "Остальные модули (деривативы, стакан, on-chain, макро, новости) показаны как контекст: не прошедшие проверку слои в вероятностях не участвуют.",
  );
  if (!accepted.some(([, m]) => m.ext!.layers.includes("smartmoney"))) out.push("Smart Money не влияет на прогноз: нет доказанного улучшения на проверенных независимых адресах.");
  out.push(
    "Потоки на биржи, история ликвидаций, история стакана и календарь разблокировок бесплатно недоступны — стакан накапливается снимками.",
    "Это аналитика, а не торговая рекомендация. Исторические результаты не гарантируют будущих.",
  );
  return out;
}

export function moduleInfo(ctx: ContextFile, now: number, models: ModelsFile | null = null): ModuleInfo[] {
  const deployed = new Set(Object.values(models?.models ?? {}).flatMap((m) => (m.ext && m.ext.extVersion === EXT_VERSION ? m.ext.layers : [])));
  const inModel = (id: ModuleId) => (id === "derivatives" || id === "orderflow" || id === "macro" || id === "onchain" ? deployed.has(id) : false);
  const st = (id: ModuleId): ModuleInfo => {
    const s = ctx.status[id];
    const ttlStale = 3 * 60 * 60_000;
    return {
      id,
      inModel: inModel(id),
      status: !s?.updatedAt ? (s?.error ? "error" : "never") : s.error ? "error" : now - s.updatedAt > ttlStale ? "stale" : "ok",
      updatedAt: s?.updatedAt ?? null,
      error: s?.error ?? null,
    };
  };
  return [
    { id: "structure", inModel: true, status: "ok", updatedAt: now, error: null },
    st("derivatives"),
    st("orderflow"),
    st("crossVenue"),
    st("macro"),
    st("onchain"),
    st("news"),
  ];
}

/** Per asset × horizon: what the multi-source experiments found (only verified numbers, compact). */
export function multiSourceQuality(exp: ExperimentsFile | null, asset: string, horizon: string) {
  const p = exp?.pairs.find((x) => x.asset === asset && x.horizon === horizon);
  if (!p) return null;
  return {
    decision: p.decision,
    reason: p.decisionReason,
    layers: p.layers.map((l) => ({
      id: l.layer,
      status: l.status,
      deployable: l.deployable,
      selected: p.combined?.selected.includes(l.layer) ?? false,
      // "improves" only for a layer of an accepted model: a layer that looks good on the test period alone but did not
      // pass the selection rules is "not accepted", not presented as an improvement.
      verdict: l.status !== "ok" ? "no_data" : p.decision === "multi_source" && p.combined?.selected.includes(l.layer) ? "improves" : l.test && l.test.worseP < 0.05 ? "worsens" : "no_effect",
      testGain: l.test?.gain ?? null,
      pAdj: l.test?.pAdj ?? null,
      reason: l.reason ?? l.screen?.reason ?? null,
    })),
    combined: p.combined?.vsProduction
      ? {
          layers: p.combined.selected,
          n: p.combined.vsProduction.n,
          gain: p.combined.vsProduction.gain,
          pAdj: p.combined.vsProduction.pAdj ?? null,
          directionalAccuracy: p.combined.vsProduction.dirAcc,
          baseDirectionalAccuracy: p.combined.vsProduction.refDirAcc,
        }
      : null,
  };
}

export async function writeForecastPublic(dir: string, input: { views: AssetForecastView[]; forecasts: ForecastsFile; context: ContextFile; models: ModelsFile | null; now: number; experiments?: ExperimentsFile | null }): Promise<void> {
  const { views, forecasts, context, models, now } = input;
  const experiments = input.experiments ?? null;
  const quality = (asset: string, horizon: (typeof HORIZON_IDS)[number]) => {
    const m = models?.models[modelKey(asset, horizon)];
    const live = forecasts.stats[seriesKey(asset, horizon)];
    return {
      backtest: m?.oos ? { n: m.oos.model.n, directionalAccuracy: m.oos.model.directionalAccuracy, logLossGain: m.oos.logLossGain, pValue: m.oos.pValue, rangeCoverage: m.oos.model.rangeCoverage } : null,
      live: live ? { n: live.all.n, directionalAccuracy: live.all.dirN ? live.all.dirHits / live.all.dirN : null, directionalN: live.all.dirN, rangeCoverage: live.all.n ? live.all.covered / live.all.n : null } : null,
      multiSource: multiSourceQuality(experiments, asset, horizon),
    };
  };
  await atomicWriteJson(path.join(dir, "crypto-forecast.json"), {
    generatedAt: now,
    engineVersion: ENGINE_VERSION,
    models: models ? { trainedAt: models.trainedAt, engineVersion: models.engineVersion, matches: models.engineVersion === ENGINE_VERSION, flatK: models.flatK } : null,
    assets: views.map((v) => ({ ...v, forecasts: v.forecasts.map((f) => ({ ...f, quality: quality(v.asset, f.horizon) })) })),
    context: {
      derivatives: context.derivatives,
      orderflow: context.orderflow,
      crossVenue: context.crossVenue,
      macro: context.macro,
      onchain: context.onchain,
      news: context.news,
      historyHours: new Set(context.history.map((h) => h.t)).size,
    },
    modules: moduleInfo(context, now, models),
    experiments: experiments ? { generatedAt: experiments.generatedAt, accepted: experiments.pairs.filter((p) => p.decision === "multi_source").map((p) => `${p.asset}:${p.horizon}`) } : null,
    limitations: forecastLimitations(models),
  });
  const assets = [...new Set(views.map((v) => v.asset))];
  await atomicWriteJson(path.join(dir, "crypto-forecast-validation.json"), {
    generatedAt: now,
    pending: forecasts.pending.length,
    series: assets.flatMap((asset) =>
      HORIZON_IDS.map((horizon) => {
        const st = forecasts.stats[seriesKey(asset, horizon)];
        const m = models?.models[modelKey(asset, horizon)];
        return {
          asset,
          horizon,
          live: st
            ? {
                all: viewAccum(st.all),
                byRegime: Object.fromEntries(Object.entries(st.byRegime).map(([k, v]) => [k, viewAccum(v)])),
                byBasis: Object.fromEntries(Object.entries(st.byBasis).map(([k, v]) => [k, viewAccum(v)])),
                expired: st.expired,
                firstResolved: st.firstResolved,
                lastResolved: st.lastResolved,
              }
            : null,
          backtest: m
            ? {
                decision: m.decision,
                decisionReason: m.decisionReason,
                train: m.train,
                oos: m.oos ? { ...m.oos, folds: undefined } : null,
              }
            : null,
          recent: forecasts.recent
            .filter((r) => r.asset === asset && r.horizon === horizon)
            .slice(-30)
            .map((r) => ({ origin: r.origin, target: r.target, price: r.price, p: r.p, basis: r.basis, lo: r.lo, hi: r.hi, regime: r.regime, outcome: r.outcome ?? null, expired: r.expired ?? false })),
          pending: forecasts.pending.filter((r) => r.asset === asset && r.horizon === horizon).length,
        };
      }),
    ),
  });
}
