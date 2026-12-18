import { HORIZON_IDS } from "./horizons.js";
import { modelKey, type HorizonModel, type ModelsFile } from "./model-file.js";

const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(d)}%`);
const num = (x: number | null | undefined, d = 4) => (x === null || x === undefined ? "—" : x.toFixed(d));
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const REGIME_RU: Record<string, string> = { trend_up: "восходящий тренд", trend_down: "нисходящий тренд", range: "боковик", high_vol: "высокая волатильность" };

/** Russian Markdown report of the walk-forward evaluation (all numbers are out-of-sample). */
export function renderReport(file: ModelsFile, assets: string[]): string {
  const L: string[] = [];
  L.push("# Отчёт walk-forward валидации прогнозов", "");
  L.push(`Сформирован: ${file.trainedAt.slice(0, 16).replace("T", " ")} UTC · версия признаков \`${file.engineVersion}\` · источник цен: ${file.source}.`, "");
  L.push(
    "Все метрики ниже — **вне обучающей выборки**: вторая половина истории разбита на 5 последовательных блоков, каждый блок",
    "прогнозируется моделью, обученной только на наблюдениях, исход которых был известен до начала блока (с очисткой перекрытия горизонтов).",
    `Классы: рост / боковик / падение; «боковик» — |изменение| ≤ ${file.flatK}·σ горизонта (σ — EWMA-волатильность на момент прогноза).`,
    "Базовый прогноз — частоты классов в обучающем окне (климатология). Модель — мультиномиальная логистическая регрессия с L2,",
    `λ выбирается на последней четверти обучающего окна. Модель используется в живых прогнозах только если её Log Loss лучше базового`,
    `статистически значимо (блочный бутстрэп, односторонний тест, поправка Холма на ${Object.keys(file.models).length} проверок, α = ${file.alpha}) и Brier score тоже лучше.`,
    "",
  );
  L.push("## Сводка", "");
  L.push("| Актив | Горизонт | Наблюдений OOS | Log Loss модель / база | Выигрыш (90% ДИ) | p | Brier модель / база | Точность направления | Выигрыш по направлению (p) | Покрытие диапазона 80% | Решение |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const h of HORIZON_IDS) {
    for (const a of assets) {
      const m = file.models[modelKey(a, h)];
      if (!m) continue;
      const o = m.oos;
      if (!o) {
        L.push(`| ${a} | ${h} | — | — | — | — | — | — | — | — | база: ${m.decisionReason} |`);
        continue;
      }
      L.push(
        `| ${a} | ${h} | ${o.model.n} | ${num(o.model.logLoss)} / ${num(o.baseline.logLoss)} | ${num(o.logLossGain, 4)} (${num(o.ci90[0], 4)}…${num(o.ci90[1], 4)}) | ${num(o.pValue, 3)} | ${num(o.model.brier)} / ${num(o.baseline.brier)} | ${pct(o.model.directionalAccuracy)} (n=${o.model.directionalN}) | ${num(o.direction.gain, 4)} (${num(o.direction.pValue, 3)}) | ${pct(o.model.rangeCoverage)} | ${m.decision === "model" ? "**модель**" : "база"} |`,
      );
    }
  }
  L.push(
    "",
    "Выигрыш по направлению — улучшение бинарного Log Loss для P(рост)/(P(рост)+P(падение)) на исходах вне боковика: показывает,",
    "знает ли модель *сторону* движения, а не только его *размер* (вероятность выхода из боковика). p-значение без поправки на множественность.",
  );
  L.push("", "Точность направления — доля верно указанной стороны (P(рост) против P(падение)) среди исходов, вышедших за пределы боковика; 50% — уровень случайного угадывания.", "");
  L.push("## Подробности", "");
  for (const h of HORIZON_IDS) {
    for (const a of assets) {
      const m = file.models[modelKey(a, h)];
      if (!m?.oos) continue;
      L.push(...detail(m));
    }
  }
  L.push(
    "## Ограничения",
    "",
    "* Используются только цены и объёмы Binance spot (включая taker-buy объём) и кросс-активные признаки BTC. Деривативы, on-chain, макро и",
    "  новости в модель пока не входят: у бесплатных источников нет согласованной истории для обучения (см. `01-sources.md`).",
    "* Результаты исторической проверки не гарантируют будущих результатов; живая валидация ведётся отдельно (Validation Engine).",
    "* Симуляция торговли — гипотетическая проверка применимости (вход на закрытии бара, выход на горизонте, комиссия 0,05% и проскальзывание",
    "  0,02% на сторону, одна позиция одновременно). Продукт не торгует.",
    "",
  );
  return L.join("\n");
}

function detail(m: HorizonModel): string[] {
  const o = m.oos;
  if (!o) return [];
  const L: string[] = [];
  L.push(`### ${m.asset} · ${m.horizon}`, "");
  L.push(`Обучение: ${date(m.train.from)} — ${date(m.train.to)}, ${m.train.n} наблюдений; OOS: ${date(o.from)} — ${date(o.to)}. Решение: ${m.decision === "model" ? "модель" : "базовый прогноз"} — ${m.decisionReason}.`, "");
  L.push(
    `Доли исходов OOS: падение ${pct(o.model.classShare[0])}, боковик ${pct(o.model.classShare[1])}, рост ${pct(o.model.classShare[2])}. Точность класса (argmax): модель ${pct(o.model.accuracy)}, база ${pct(o.baseline.accuracy)}. ECE модели ${num(o.model.ece, 3)}. Средняя ошибка середины диапазона ${o.model.maePct.toFixed(2)}%, ширина 80%-диапазона ${o.model.rangeWidthPct.toFixed(2)}%.`,
    "",
  );
  const regimes = Object.entries(o.byRegime);
  if (regimes.length) {
    L.push("| Режим | n | Log Loss модель / база | Точность направления |", "|---|---|---|---|");
    for (const [g, v] of regimes) L.push(`| ${REGIME_RU[g] ?? g} | ${v.n} | ${num(v.model.logLoss)} / ${num(v.baseline.logLoss)} | ${pct(v.model.directionalAccuracy)} |`);
    L.push("");
  }
  L.push("| Порог |P(рост)−P(падение)| | Сделок | Доля прибыльных | Средний результат | Итого | Макс. просадка | Всегда long (итого) |", "|---|---|---|---|---|---|---|");
  for (const t of o.trading) {
    L.push(`| ${t.margin} | ${t.trades} | ${pct(t.hitRate)} | ${t.avgNetPct === null ? "—" : `${t.avgNetPct.toFixed(3)}%`} | ${t.totalNetPct.toFixed(1)}% | ${t.maxDrawdownPct.toFixed(1)}% | ${t.alwaysLongTotalPct.toFixed(1)}% |`);
  }
  L.push("");
  return L;
}
