import { TEST_FOLDS, VALIDATION_FOLDS, type Comparison, type PairResult, type VariantResult } from "./experiment.js";
import { EXT_FEATURES, EXT_VERSION, LAYER_IDS, LAYERS, type LayerId } from "./ext/layers.js";
import { HORIZON_IDS } from "./horizons.js";
import { modelKey, type ExtModel, type ModelsFile } from "./model-file.js";
import type { TradeSim } from "./walkforward.js";

/**
 * Decisions across all asset × horizon pairs and the Russian report.
 *
 * Production rule for the combined model G of a pair:
 *  1. G exists (at least one deployable layer passed validation, cross-asset rule);
 *  2. on the test period G beats the *current production forecast* (model A or the
 *     climatology, as in crypto-models.json): one-sided block-bootstrap p-value,
 *     Holm-corrected over every pair that has a G, α = 0.05;
 *  3. Brier score is better as well, and G is not worse than model A itself;
 *  4. the gain is positive in each of the two test blocks (stability).
 * Otherwise production stays as it is.
 */

export const ALPHA = 0.05;

export function holmAdjusted(p: readonly number[]): number[] {
  const order = p.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array<number>(p.length).fill(1);
  let running = 0;
  order.forEach((o, k) => {
    running = Math.max(running, Math.min(1, (p.length - k) * o.v));
    out[o.i] = running;
  });
  return out;
}

export interface CompBrief {
  n: number;
  gain: number;
  ci90: [number, number];
  p: number;
  pAdj?: number;
  worseP: number;
  brierGain: number;
  logLoss: number;
  refLogLoss: number;
  dirAcc: number | null;
  refDirAcc: number | null;
  dirGain: number;
  dirP: number;
  ece: number;
  refEce: number;
  perFold: Array<{ fold: number; n: number; gain: number }>;
  byRegime: Comparison["byRegime"];
}

const cb = (c: Comparison | null | undefined): CompBrief | null =>
  c
    ? {
        n: c.n,
        gain: c.gain.meanDiff,
        ci90: c.gain.ci90,
        p: c.gain.pValue,
        worseP: c.worseP,
        brierGain: c.brierGain,
        logLoss: c.model.logLoss,
        refLogLoss: c.ref.logLoss,
        dirAcc: c.model.directionalAccuracy,
        refDirAcc: c.ref.directionalAccuracy,
        dirGain: c.direction.meanDiff,
        dirP: c.direction.pValue,
        ece: c.model.ece,
        refEce: c.ref.ece,
        perFold: c.perFold,
        byRegime: c.byRegime,
      }
    : null;

export interface LayerSummary {
  layer: LayerId;
  letter: string;
  deployable: boolean;
  status: string;
  reason: string | null;
  featureIds: string[];
  dropped: Array<{ id: string; reason: string }>;
  rows: number;
  coverage: { from: number | null; to: number | null };
  sources: string[];
  loadErrors: string[];
  validation: CompBrief | null;
  test: CompBrief | null;
  /** Against A retrained on the same (shorter) rows; null when the layer covers all of A's rows. */
  sameRows: { rows: number; validation: CompBrief | null; test: CompBrief | null } | null;
  screen: { pass: boolean; reason: string } | null;
}

export interface PairSummary {
  asset: string;
  horizon: string;
  samples: number;
  period: { from: number; to: number };
  folds: PairResult["folds"];
  productionDecision: string;
  baseVsClimatology: CompBrief | null;
  layers: LayerSummary[];
  combined: {
    selected: LayerId[];
    featureIds: string[];
    rows: number;
    vsBase: CompBrief | null;
    /** Against A retrained on the same rows (null when G uses all of A's rows). */
    vsSameRows: CompBrief | null;
    vsProduction: CompBrief | null;
    vsClimatology: CompBrief | null;
    allFolds: CompBrief | null;
    ablation: Array<{ layer: LayerId; test: CompBrief | null }>;
    correlatedPairs: Array<{ a: string; b: string; r: number }>;
    trading: { model: TradeSim[]; ref: TradeSim[] } | null;
  } | null;
  decision: "multi_source" | "unchanged";
  decisionReason: string;
}

export interface ExperimentsFile {
  version: 1;
  generatedAt: number;
  extVersion: string;
  alpha: number;
  validationFolds: number[];
  testFolds: number[];
  pairs: PairSummary[];
  /** Sources: earliest observation seen per layer and asset. */
  depth: Array<{ layer: LayerId; asset: string; horizon: string; from: number | null; to: number | null; rows: number; sources: string[] }>;
}

export function decideExperiments(results: PairResult[], models: ModelsFile | null, generatedAt: number): { summary: ExperimentsFile; report: string; models: ModelsFile | null } {
  // Holm over the single-layer test comparisons (informational: which sources help on their own).
  const single: Array<{ pair: number; layer: number; p: number }> = [];
  results.forEach((r, pi) =>
    r.layers.forEach((l, li) => {
      const t = l.variant?.test;
      if (t) single.push({ pair: pi, layer: li, p: t.gain.pValue });
    }),
  );
  const singleAdj = holmAdjusted(single.map((s) => s.p));
  // Holm over the combined models (the deployment decision).
  const withG = results.map((r, i) => ({ r, i })).filter((x) => x.r.combined?.testVsProduction);
  const gAdj = holmAdjusted(withG.map((x) => (x.r.combined?.testVsProduction as Comparison).gain.pValue));
  const gAdjBy = new Map(withG.map((x, k) => [x.i, gAdj[k] as number]));

  const pairs: PairSummary[] = results.map((r, pi) => {
    const layers: LayerSummary[] = r.layers.map((l, li) => {
      const k = single.findIndex((s) => s.pair === pi && s.layer === li);
      const test = cb(l.variant?.test);
      if (test && k >= 0) test.pAdj = singleAdj[k];
      return {
        layer: l.layer,
        letter: LAYERS[l.layer].letter,
        deployable: LAYERS[l.layer].deployable,
        status: l.status,
        reason: l.reason,
        featureIds: l.featureIds,
        dropped: l.dropped,
        rows: l.rowsAvailable,
        coverage: l.coverage,
        sources: l.sources,
        loadErrors: l.loadErrors,
        validation: cb(l.variant?.validation),
        test,
        sameRows: l.variant?.sameRows ? { rows: l.variant.sameRows.rows, validation: cb(l.variant.sameRows.validation), test: cb(l.variant.sameRows.test) } : null,
        screen: l.screen,
      };
    });
    let decision: PairSummary["decision"] = "unchanged";
    let reason = "ни один дополнительный слой не прошёл валидацию — используется текущая модель";
    let combined: PairSummary["combined"] = null;
    const g = r.combined;
    if (g) {
      const vsProd = cb(g.testVsProduction);
      if (vsProd) vsProd.pAdj = gAdjBy.get(pi);
      combined = {
        selected: g.selected,
        featureIds: g.featureIds,
        rows: g.rows,
        vsBase: cb(g.test),
        vsSameRows: g.sameRows ? cb(g.sameRows.test) : null,
        vsProduction: vsProd,
        vsClimatology: cb(g.testVsClimatology),
        allFolds: cb(g.allFolds),
        ablation: g.ablation.map((a) => ({ layer: a.layer, test: cb(a.test) })),
        correlatedPairs: g.correlatedPairs,
        trading: g.trading,
      };
      const adj = vsProd?.pAdj ?? 1;
      const testFolds = vsProd?.perFold ?? [];
      if (!vsProd) reason = "у комбинированной модели нет тестовых наблюдений";
      else if (vsProd.gain <= 0) reason = `на тестовом периоде комбинированная модель не лучше текущего прогноза (выигрыш ${vsProd.gain.toExponential(2)})`;
      else if (adj >= ALPHA) reason = `улучшение на тестовом периоде не значимо после поправки Холма (p = ${vsProd.p.toFixed(3)}, p_Холм = ${adj.toFixed(3)})`;
      else if (vsProd.brierGain <= 0) reason = "по Brier score комбинированная модель не лучше";
      // Direction (P(up) vs P(down) given a move) must not get significantly worse: users read it in the app.
      else if (vsProd.dirGain < 0 && 1 - vsProd.dirP < ALPHA)
        reason = `общий Log Loss лучше (p_Холм = ${adj.toFixed(4)}), но вероятность направления значимо хуже (выигрыш ${vsProd.dirGain.toExponential(2)}, p ухудшения = ${(1 - vsProd.dirP).toFixed(3)}; точность ${pct(vsProd.dirAcc)} против ${pct(vsProd.refDirAcc)}) — улучшение только в оценке размаха`;
      else if ((combined.vsBase?.gain ?? 0) < 0) reason = "комбинированная модель хуже базовой модели A";
      else if (g.sameRows && (combined.vsSameRows?.gain ?? 0) <= 0) reason = "выигрыш объясняется более коротким окном обучения, а не новыми признаками (не лучше A на тех же наблюдениях)";
      else if (testFolds.length < TEST_FOLDS.length || testFolds.some((f) => f.gain <= 0)) reason = "улучшение нестабильно: не во всех тестовых блоках";
      else if (!r.finalModel) reason = "финальная модель не обучена";
      else {
        decision = "multi_source";
        reason = `слои ${g.selected.map((l) => LAYERS[l].title).join(", ")}: тест p = ${vsProd.p.toFixed(4)}, p_Холм = ${adj.toFixed(4)}, Brier лучше`;
      }
    }
    return {
      asset: r.asset,
      horizon: r.horizon,
      samples: r.samples,
      period: r.period,
      folds: r.folds,
      productionDecision: r.productionDecision,
      baseVsClimatology: cb(r.base.testVsClimatology),
      layers,
      combined,
      decision,
      decisionReason: reason,
    };
  });

  // Model file: add / remove ext blocks; base models stay untouched.
  let updated: ModelsFile | null = null;
  if (models) {
    updated = JSON.parse(JSON.stringify(models)) as ModelsFile;
    results.forEach((r, i) => {
      const key = modelKey(r.asset, r.horizon as (typeof HORIZON_IDS)[number]);
      const m = updated?.models[key];
      if (!m) return;
      const ps = pairs[i] as PairSummary;
      if (ps.decision === "multi_source" && r.finalModel && ps.combined?.vsProduction) {
        const ext: ExtModel = {
          extVersion: EXT_VERSION,
          layers: r.finalModel.layers,
          featureIds: r.finalModel.featureIds,
          model: { scaler: r.finalModel.model.scaler, w: r.finalModel.model.w, lambda: r.finalModel.model.lambda },
          trainN: r.finalModel.trainN,
          trainedAt: new Date(generatedAt).toISOString(),
          decisionReason: ps.decisionReason,
          test: {
            n: ps.combined.vsProduction.n,
            gainVsProduction: ps.combined.vsProduction.gain,
            pValue: ps.combined.vsProduction.p,
            holmPass: true,
            brierGain: ps.combined.vsProduction.brierGain,
            gainVsBase: ps.combined.vsBase?.gain ?? 0,
            directionalAccuracy: ps.combined.vsProduction.dirAcc,
            baseDirectionalAccuracy: ps.combined.vsProduction.refDirAcc,
          },
        };
        m.ext = ext;
      } else {
        delete m.ext;
      }
    });
  }

  const depth: ExperimentsFile["depth"] = [];
  for (const r of results) {
    for (const l of r.layers) {
      if (depth.some((d) => d.layer === l.layer && d.asset === r.asset && (d.from ?? Infinity) <= (l.coverage.from ?? Infinity))) continue;
      const k = depth.findIndex((d) => d.layer === l.layer && d.asset === r.asset);
      const row = { layer: l.layer, asset: r.asset, horizon: r.horizon, from: l.coverage.from, to: l.coverage.to, rows: l.rowsAvailable, sources: l.sources };
      if (k >= 0) depth[k] = row;
      else depth.push(row);
    }
  }

  const summary: ExperimentsFile = { version: 1, generatedAt, extVersion: EXT_VERSION, alpha: ALPHA, validationFolds: VALIDATION_FOLDS, testFolds: TEST_FOLDS, pairs, depth };
  return { summary, report: renderExperimentReport(summary), models: updated };
}

/* ------------------------------------------------------------------ Markdown */

const date = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString().slice(0, 10) : "—");
const g4 = (x: number | null | undefined) => (x === null || x === undefined ? "—" : x >= 0 ? `+${x.toFixed(4)}` : x.toFixed(4));
const p3 = (x: number | null | undefined) => (x === null || x === undefined ? "—" : x < 0.001 ? "<0.001" : x.toFixed(3));
const pct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(1)}%`);
const REGIME_RU: Record<string, string> = { trend_up: "рост", trend_down: "падение", range: "боковик", high_vol: "выс. волат." };

function cell(c: CompBrief | null | undefined, status?: string): string {
  if (!c) return status === "unavailable" ? "нет данных" : status === "insufficient" ? "мало истории" : "—";
  const sig = c.pAdj !== undefined && c.pAdj < ALPHA ? (c.gain > 0 ? " ✅" : "") : c.worseP < 0.05 ? " ⚠️" : "";
  return `${g4(c.gain)} (p=${p3(c.p)}${c.pAdj !== undefined ? `, Холм ${p3(c.pAdj)}` : ""})${sig}`;
}

export function renderExperimentReport(s: ExperimentsFile): string {
  const L: string[] = [];
  const order = (h: string) => HORIZON_IDS.indexOf(h as (typeof HORIZON_IDS)[number]);
  const pairs = [...s.pairs].sort((a, b) => order(a.horizon) - order(b.horizon) || a.asset.localeCompare(b.asset));
  L.push("# Multi-Source Forecast: результаты экспериментов A–G", "");
  L.push(`Сформирован: ${new Date(s.generatedAt).toISOString().slice(0, 16).replace("T", " ")} UTC · версия слоёв \`${s.extVersion}\`.`, "");
  L.push(
    "Метод. Вторая половина истории каждого ряда разбита на 5 последовательных блоков с **одинаковыми календарными границами для всех моделей**.",
    `Блоки ${s.validationFolds.join(", ")} — валидация (отбор слоёв), блоки ${s.testFolds.join(", ")} — тест (итоговое решение; при отборе не используются).`,
    "Каждая модель в блоке обучается только на наблюдениях, исход которых известен до начала блока (очистка перекрытия горизонтов).",
    "Сравнения **парные**: модель со слоем и базовая модель A оцениваются на одних и тех же наблюдениях теста.",
    "Если слой покрывает меньше истории, чем A, дополнительно сравнивается с A′ — моделью A, обученной на тех же наблюдениях:",
    "слой проходит отбор, только если выигрыш даёт сам признак, а не более короткое и свежее окно обучения.",
    "Значения внешних источников берутся только после фактического времени их публикации (см. `ext/sources.ts`).",
    "Выигрыш — среднее улучшение Log Loss (A − модель; > 0 — лучше), p — односторонний блочный бутстрэп",
    "(блок ≥ 2 горизонта и ≥ «памяти» признаков слоя: деривативы и Smart Money — сутки, on-chain и макро — неделя, order flow — 32 свечи);",
    "«Холм» — p с поправкой Холма",
    `на все проверки этой таблицы. ✅ — значимо лучше после поправки (α = ${s.alpha}); ⚠️ — значимо хуже (одностороннее p < 0.05 без поправки).`,
    "",
  );

  L.push(
    "## Глубина истории источников",
    "",
    "Самое раннее наблюдение, где слой доступен, среди всех горизонтов (начало ограничено и окном обучения горизонта); «Наблюдений» — число наблюдений этого горизонта со слоем.",
    "",
  );
  L.push("| Слой | Актив | С | По | Горизонт | Наблюдений | Источники |", "|---|---|---|---|---|---|---|");
  for (const d of [...s.depth].sort((a, b) => LAYER_IDS.indexOf(a.layer) - LAYER_IDS.indexOf(b.layer) || a.asset.localeCompare(b.asset))) {
    L.push(`| ${LAYERS[d.layer].letter} ${LAYERS[d.layer].title} | ${d.asset} | ${date(d.from)} | ${date(d.to)} | ${d.horizon ?? "—"} | ${d.rows} | ${d.sources.join("; ") || "—"} |`);
  }
  L.push("");

  L.push("## Признаки слоёв", "");
  for (const l of LAYER_IDS) {
    const feats = EXT_FEATURES.filter((f) => f.layer === l);
    L.push(`* **${LAYERS[l].letter} ${LAYERS[l].title}**${LAYERS[l].deployable ? "" : " (только исследование)"}: ${LAYERS[l].note}`);
    L.push(`  ${feats.map((f) => `\`${f.id}\` — ${f.title}${f.assets ? ` (${f.assets.join("/")})` : ""}`).join("; ")}.`);
  }
  L.push("");

  L.push("## Сравнение моделей на тестовом периоде (выигрыш Log Loss относительно A)", "");
  L.push("| Горизонт | Актив | A: Log Loss | B Деривативы | B* Binance RT | C Order Flow | D Smart Money | E On-chain | F Макро | G Комбинированная vs текущий прогноз | Решение |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const p of pairs) {
    const lay = (id: LayerId) => {
      const l = p.layers.find((x) => x.layer === id);
      return cell(l?.test, l?.status);
    };
    const aLL = p.layers.find((x) => x.test)?.test?.refLogLoss;
    L.push(
      `| ${p.horizon} | ${p.asset} | ${aLL ? aLL.toFixed(4) : "—"} | ${lay("derivatives")} | ${lay("derivatives_rt")} | ${lay("orderflow")} | ${lay("smartmoney")} | ${lay("onchain")} | ${lay("macro")} | ${p.combined ? `${p.combined.selected.map((l) => LAYERS[l].letter).join("+")}: ${cell(p.combined.vsProduction)}` : "—"} | ${p.decision === "multi_source" ? "**G**" : "без изменений"} |`,
    );
  }
  L.push("", "Для B–F p-значения с поправкой Холма — на все одиночные проверки слоёв; для G — на все комбинированные модели.", "");

  const accepted = pairs.filter((p) => p.decision === "multi_source");
  L.push("## Итог", "");
  if (accepted.length === 0) L.push("Ни одна комбинированная модель не прошла все условия на тестовом периоде: production-модель не меняется.");
  else for (const p of accepted) L.push(`* **${p.asset} ${p.horizon}** — ${p.decisionReason}.`);
  const near = pairs.filter((p) => p.decision !== "multi_source" && p.combined?.vsProduction && (p.combined.vsProduction.pAdj ?? 1) < s.alpha);
  if (near.length) {
    L.push("", "Значимы по Log Loss после поправки, но отклонены другими условиями:");
    for (const p of near) L.push(`* ${p.asset} ${p.horizon} (${p.combined!.selected.map((l) => LAYERS[l].title).join(" + ")}): ${p.decisionReason}.`);
  }
  L.push(
    "",
    "Условия принятия G: выигрыш Log Loss против текущего production-прогноза значим после поправки Холма по всем G (α = 0.05); Brier лучше;",
    "G не хуже A; G лучше A′ (если слои короче истории A); выигрыш положителен в каждом тестовом блоке;",
    "вероятность направления значимо не хуже (одностороннее p < 0.05). Последнее условие введено после просмотра результатов",
    "первого прогона (см. `04-multi-source.md`); оно только ужесточает отбор и не может создать ложное улучшение.",
    "",
  );

  L.push("## Ограничения эксперимента", "");
  {
    const singleTests = pairs.reduce((n, p) => n + p.layers.filter((l) => l.test).length, 0);
    const unavailable = LAYER_IDS.filter((id) => pairs.every((p) => p.layers.find((l) => l.layer === id)?.status !== "ok"));
    const research = LAYER_IDS.filter((id) => !LAYERS[id].deployable);
    const small = pairs.filter((p) => (p.baseVsClimatology?.n ?? 0) < 1000).map((p) => `${p.asset} ${p.horizon} (n = ${p.baseVsClimatology?.n ?? 0})`);
    const short = pairs.flatMap((p) => p.layers.filter((l) => l.sameRows).map((l) => `${LAYERS[l.layer].letter} ${p.asset} ${p.horizon}`));
    L.push(
      `* Нет данных для проверки: ${unavailable.length ? unavailable.map((id) => `${LAYERS[id].letter} ${LAYERS[id].title}`).join(", ") : "—"}; такие слои на прогноз не влияют.`,
      `* Только исследование (Worker не может получить данные вовремя, в production не включается): ${research.map((id) => `${LAYERS[id].letter} ${LAYERS[id].title}`).join(", ") || "—"}.`,
      `* Малый тестовый период (< 1000 перекрывающихся наблюдений): ${small.join(", ") || "—"} — отсутствие значимости здесь означает «не доказано», а не «эффекта нет».`,
      `* Слои короче истории A (проверялись дополнительно против A′): ${short.length} проверок${short.length ? ` (${short.slice(0, 12).join(", ")}${short.length > 12 ? ", …" : ""})` : ""}.`,
      `* Нижняя граница p бутстрэпа — 1/2001 ≈ 0.0005; при ${singleTests} одиночных проверках минимально достижимое p по Холму ≈ ${(singleTests / 2001).toFixed(3)}.`,
      "* Нет бесплатной истории: ликвидаций, стакана, доминации BTC и общей капитализации (CoinGecko — 365 дней), потоков на биржи, календаря макрособытий; DXY заменён индексом доллара ФРС (DTWEXBGS). Эти данные только накапливаются.",
      "* Деривативы Binance Futures доступны Worker'у только из архива data.binance.vision с задержкой публикации (~1 сутки): API отвечает HTTP 451 из США.",
      "* Торговая симуляция упрощена (одна позиция, вход в момент прогноза, выход на горизонте, сумма доходностей без реинвестирования) и не является торговой стратегией.",
      "* Результаты относятся к рассмотренному периоду; эффекты, найденные только на тесте и не подтверждённые валидацией, требуют проверки на новом периоде.",
      "",
    );
  }

  L.push("## Подробности по парам", "");
  for (const p of pairs) {
    L.push(`### ${p.asset} · ${p.horizon}`, "");
    L.push(
      `Наблюдений: ${p.samples} (${date(p.period.from)} — ${date(p.period.to)}); валидация ${date(p.folds[0]?.from)} — ${date(p.folds[2]?.to === Infinity ? null : p.folds[2]?.to)}, тест ${date(p.folds[3]?.from)} — ${date(p.period.to)}. Текущий production-прогноз: ${p.productionDecision === "model" ? "модель A" : "климатология (база)"}.`,
      "",
    );
    if (p.baseVsClimatology) L.push(`A против климатологии на тесте: ${cell(p.baseVsClimatology)}.`, "");
    L.push("| Слой | Признаки | Наблюдений | Валидация: выигрыш (p) | Тест: выигрыш (90% ДИ) | Тест p / Холм | Brier | Точность направления слой / A | ECE слой / A | Против A′ на тех же наблюдениях: вал. / тест | Отбор |");
    L.push("|---|---|---|---|---|---|---|---|---|---|---|");
    for (const l of p.layers) {
      const v = l.validation;
      const t = l.test;
      L.push(
        `| ${l.letter} ${LAYERS[l.layer].title} | ${l.featureIds.join(", ") || "—"} | ${l.rows || "—"} | ${v ? `${g4(v.gain)} (${p3(v.p)})` : (l.reason ?? "—")} | ${t ? `${g4(t.gain)} (${g4(t.ci90[0])}…${g4(t.ci90[1])})` : "—"} | ${t ? `${p3(t.p)} / ${p3(t.pAdj)}` : "—"} | ${t ? g4(t.brierGain) : "—"} | ${t ? `${pct(t.dirAcc)} / ${pct(t.refDirAcc)}` : "—"} | ${t ? `${t.ece.toFixed(3)} / ${t.refEce.toFixed(3)}` : "—"} | ${l.sameRows ? `${l.sameRows.validation ? `${g4(l.sameRows.validation.gain)} (${p3(l.sameRows.validation.p)})` : "—"} / ${l.sameRows.test ? `${g4(l.sameRows.test.gain)} (${p3(l.sameRows.test.p)})` : "—"}` : t ? "A′ = A" : "—"} | ${l.screen ? (l.screen.pass ? "✔ " : "✘ ") + l.screen.reason : "—"} |`,
      );
    }
    const dropped = p.layers.flatMap((l) => l.dropped.map((d) => `\`${d.id}\`: ${d.reason}`));
    if (dropped.length) L.push("", `Отброшенные признаки: ${dropped.join("; ")}.`);
    const errs = p.layers.flatMap((l) => l.loadErrors.map((e) => `${l.letter}: ${e}`));
    if (errs.length) L.push("", `Ошибки загрузки: ${errs.join("; ")}.`);
    const c = p.combined;
    if (c) {
      L.push("", `**G = A + ${c.selected.map((l) => LAYERS[l].title).join(" + ")}** (${c.featureIds.length} признаков, ${c.rows} наблюдений).`, "");
      L.push("| Сравнение на тесте | n | Выигрыш (90% ДИ) | p | Brier | Направление: выигрыш (p лучше) | Точность направления G / эталон | ECE G / эталон |", "|---|---|---|---|---|---|---|---|");
      const row = (name: string, x: CompBrief | null) =>
        x && L.push(`| ${name} | ${x.n} | ${g4(x.gain)} (${g4(x.ci90[0])}…${g4(x.ci90[1])}) | ${p3(x.p)}${x.pAdj !== undefined ? ` (Холм ${p3(x.pAdj)})` : ""} | ${g4(x.brierGain)} | ${g4(x.dirGain)} (${p3(x.dirP)}) | ${pct(x.dirAcc)} / ${pct(x.refDirAcc)} | ${x.ece.toFixed(3)} / ${x.refEce.toFixed(3)} |`);
      row("G против A", c.vsBase);
      row("G против A′ (A на тех же наблюдениях)", c.vsSameRows);
      row("G против текущего прогноза", c.vsProduction);
      row("G против климатологии", c.vsClimatology);
      if (c.allFolds) L.push("", `Стабильность по блокам (G против A): ${c.allFolds.perFold.map((f) => `${f.fold}: ${g4(f.gain)}`).join(" · ")}.`);
      const reg = c.vsBase?.byRegime ?? {};
      if (Object.keys(reg).length) L.push("", `По режимам на тесте (G против A): ${Object.entries(reg).map(([k, v]) => `${REGIME_RU[k] ?? k} ${g4(v?.gain)} (n=${v?.n})`).join(" · ")}.`);
      if (c.ablation.length) L.push("", `Абляция (вклад слоя в G на тесте, > 0 — слой полезен): ${c.ablation.map((a) => `${LAYERS[a.layer].title} ${a.test ? `${g4(a.test.gain)} (p=${p3(a.test.p)})` : "—"}`).join(" · ")}.`);
      if (c.correlatedPairs.length) L.push("", `Коррелирующие признаки (|r| ≥ 0.7): ${c.correlatedPairs.map((x) => `${x.a}~${x.b} ${x.r.toFixed(2)}`).join(", ")}.`);
      if (c.trading) {
        L.push("", "| Торговля на тесте, порог |P(рост)−P(падение)| | Сделок G / эталон | Доля прибыльных G / эталон | Итого после издержек G / эталон |", "|---|---|---|---|");
        c.trading.model.forEach((m, k) => {
          const r = c.trading?.ref[k] as TradeSim;
          L.push(`| ${m.margin} | ${m.trades} / ${r.trades} | ${pct(m.hitRate)} / ${pct(r.hitRate)} | ${m.totalNetPct.toFixed(1)}% / ${r.totalNetPct.toFixed(1)}% |`);
        });
      }
    }
    L.push("", `**Решение:** ${p.decision === "multi_source" ? "комбинированная модель G" : "без изменений"} — ${p.decisionReason}.`, "");
  }
  L.push("Издержки в торговой симуляции: 0.05% комиссии + 0.02% проскальзывания на сторону; одна позиция за раз, вход в момент прогноза, выход на горизонте.", "");
  return `${L.join("\n")}\n`;
}

export type { VariantResult };
