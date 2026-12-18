import type { FactorId } from "./config.js";
import type { Direction, FactorResult, Timeframe } from "./types.js";

/** Russian texts of the crypto module (signals are stored with ready-to-show explanations). */

const pct = (v: number | null | undefined, digits = 2): string => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(digits).replace(".", ",")}%`);
const num = (v: number | null | undefined, digits = 1): string => (v === null || v === undefined ? "—" : v.toFixed(digits).replace(".", ","));
const signed = (v: number, digits = 2): string => `${v > 0 ? "+" : v < 0 ? "−" : ""}${pct(Math.abs(v), digits)}`;

export const FACTOR_NAMES: Record<FactorId, string> = {
  PRICE_MOVE: "Необычное изменение цены",
  VOLUME_SPIKE: "Аномальный объём",
  OI_CHANGE: "Изменение Open Interest",
  FUNDING_EXTREME: "Экстремальный Funding Rate",
  TAKER_IMBALANCE: "Перекос агрессивных сделок",
};

export const TF_NAMES: Record<Timeframe, string> = { "1h": "1 час", "4h": "4 часа" };
export const DIRECTION_NAMES: Record<Direction, string> = { BULLISH: "бычий", BEARISH: "медвежий" };

export function explainFactor(f: FactorResult, tf: Timeframe): string {
  const m = f.metrics;
  switch (f.id) {
    case "PRICE_MOVE":
      return `Цена за ${TF_NAMES[tf]}: ${signed(m.returnPct ?? 0)} — это ${num(Math.abs(m.z ?? 0))}σ при обычном колебании ${pct(m.sigmaPct)} (порог ${num(f.threshold)}σ, выборка ${m.samples ?? 0} окон).`;
    case "VOLUME_SPIKE":
      return `Объём за ${TF_NAMES[tf]} в ${num(m.ratio)} раза выше медианы собственных ${m.samples ?? 0} предыдущих окон (порог ×${num(f.threshold)}).`;
    case "OI_CHANGE": {
      const reading: Record<string, string> = {
        new_longs: "цена растёт вместе с OI — открываются новые длинные позиции",
        new_shorts: "цена падает при росте OI — открываются новые короткие позиции",
        flat_price: "OI растёт без заметного движения цены — направление не определено",
        short_covering: "цена растёт при снижении OI — закрытие шортов, сигнал ослаблен",
        long_liquidation: "цена падает при снижении OI — закрытие лонгов, сигнал ослаблен",
        deleveraging: "OI снижается без заметного движения цены",
      };
      return `Open Interest за ${TF_NAMES[tf]}: ${signed(m.changePct ?? 0)} (порог ${pct(f.threshold, 1)}); ${reading[f.note ?? ""] ?? "направление не определено"}.`;
    }
    case "FUNDING_EXTREME":
      return f.direction === -1
        ? `Funding Rate ${pct(m.rate8h, 4)} за 8 ч: лонги переполнены и платят шортам — давление вниз (контрарный фактор).`
        : f.direction === 1
          ? `Funding Rate ${pct(m.rate8h, 4)} за 8 ч: шорты переполнены — риск сквиза вверх (контрарный фактор).`
          : `Funding Rate ${pct(m.rate8h, 4)} за 8 ч.`;
    case "TAKER_IMBALANCE":
      return `Доля агрессивных покупок ${pct(m.takerBuyShare, 1)} объёма (норма 50%, порог отклонения ${pct(f.threshold, 0)}).`;
  }
}

export function summaryLine(asset: string, direction: Direction, tf: Timeframe, supporting: number, score: number): string {
  const n = supporting % 10 === 1 && supporting % 100 !== 11 ? "фактор" : [2, 3, 4].includes(supporting % 10) && ![12, 13, 14].includes(supporting % 100) ? "фактора" : "факторов";
  const verb = supporting % 10 === 1 && supporting % 100 !== 11 ? "совпал" : "совпали";
  return `${asset}: ${DIRECTION_NAMES[direction]} сигнал на интервале ${TF_NAMES[tf]} — ${verb} ${supporting} ${n}, оценка ${Math.round(score)} из 100.`;
}

export const UNAVAILABLE_LINE = (names: string[]): string => `Нет актуальных данных для: ${names.join(", ")} — эти факторы не учтены, максимальная оценка снижена.`;
export const AGAINST_LINE = (names: string[]): string => `Против сигнала: ${names.join(", ")} — их вклад вычтен с коэффициентом 0,5.`;
