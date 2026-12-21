import type { Bucket, Side } from "../live/backtest";
import type { Direction, Grade, Reason } from "../live/signal";
import type { ToolKey, ToolReading } from "../live/tools";
import type { Tf } from "../live/types";

const p1 = (v: number, d = 1) => v.toLocaleString("ru-RU", { maximumFractionDigits: d });
const fundPct = (v: number) => `${(v * 100).toLocaleString("ru-RU", { maximumFractionDigits: 4 })}%`;

const pct0 = (v: number) => `${Math.round(v * 100)} %`;
const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${p1(Math.abs(v))} %`;
function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
const cases = (n: number) => `${n.toLocaleString("ru-RU")} ${plural(n, "случая", "случаев", "случаев")}`;
const casesNom = (n: number) => `${n.toLocaleString("ru-RU")} ${plural(n, "случай", "случая", "случаев")}`;
const HORIZON: Record<string, string> = { "4h": "4 ч", "24h": "24 ч", "3d": "3 дня", "7d": "7 дней" };
const hz = (h: string) => HORIZON[h] ?? h;
const scopeNote = (scope: "coin" | "pool") => (scope === "pool" ? ", по всем монетам" : "");

export const liveRu = {
  coinsLabel: "Монеты",
  picker: {
    coin: "Монета",
    search: "Найти монету: BTC, Solana…",
    nothing: (q: string) => `Нет монеты «${q}». Доступны 20 монет: попробуйте тикер, например SOL.`,
  },
  names: {
    BTC: "Bitcoin", ETH: "Ethereum", SOL: "Solana", BNB: "BNB", XRP: "XRP", DOGE: "Dogecoin", ADA: "Cardano", AVAX: "Avalanche", LINK: "Chainlink", TRX: "TRON",
    SUI: "Sui", DOT: "Polkadot", LTC: "Litecoin", BCH: "Bitcoin Cash", NEAR: "NEAR", APT: "Aptos", ARB: "Arbitrum", OP: "Optimism", PEPE: "Pepe", WIF: "dogwifhat",
  } as Record<string, string>,
  tf: { "15m": "15 мин", "1h": "1 час", "4h": "4 часа", "1d": "1 день" } satisfies Record<Tf, string>,
  tfLabel: "Таймфрейм",
  updated: (age: string, source: string) => `Обновлено ${age} назад, ${source}`,
  source: { binance: "Binance", okx: "OKX", hyperliquid: "Hyperliquid" } as Record<string, string>,
  refresh: "Обновить",
  loading: "Загружаю данные с бирж…",
  noTickers: "Не удалось получить цены с Binance и OKX. Проверьте интернет и нажмите «Обновить».",

  signal: {
    title: "Сигнал",
    titleFor: (tf: string) => `Сигнал, ${tf}`,
    direction: { LONG: "Лонг", SHORT: "Шорт", NEUTRAL: "Нейтрально" } satisfies Record<Direction, string>,
    grade: { weak: "слабый", moderate: "умеренный", strong: "сильный" } satisfies Record<Grade, string>,
    strength: (s: number, g: Grade) => `Сила ${s} из 100, ${liveRu.signal.grade[g]}`,
    scaleShort: "Шорт",
    scaleLong: "Лонг",
    perTf: "По таймфреймам",
    noReasons: "Индикаторы не дают перевеса ни в одну сторону.",
    unavailable: "Недостаточно свечей для сигнала.",
  },

  reason(r: Reason): string {
    const up = r.vote > 0;
    switch (r.key) {
      case "trend":
        return r.vote === 1 ? "Цена выше EMA20 и EMA50: восходящий тренд" : r.vote === -1 ? "Цена ниже EMA20 и EMA50: нисходящий тренд" : up ? "Цена выше EMA50, но тренд не выражен" : "Цена ниже EMA50, но тренд не выражен";
      case "rsi":
        return r.value >= 70 ? `RSI ${p1(r.value, 0)}: перекупленность, возможен откат` : r.value <= 30 ? `RSI ${p1(r.value, 0)}: перепроданность, возможен отскок` : `RSI ${p1(r.value, 0)}: импульс ${up ? "на стороне покупателей" : "на стороне продавцов"}`;
      case "macd":
        return `MACD ${r.value > 0 ? "выше" : "ниже"} сигнальной линии, импульс ${Math.abs(r.vote) === 1 ? "усиливается" : "слабеет"}`;
      case "volume":
        return `Объём в ${p1(r.value)} раза выше среднего на ${up ? "растущей" : "падающей"} свече`;
      case "bands":
        return up ? "Цена у нижней полосы Боллинджера: возможен отскок" : "Цена у верхней полосы Боллинджера: возможен откат";
      case "funding":
        return up ? `Фандинг ${fundPct(r.value)}: шорты перегреты` : `Фандинг ${fundPct(r.value)}: лонги перегреты`;
      case "oi":
        return r.value > 0 ? `Открытый интерес +${p1(r.value)}% за сутки подтверждает движение` : `Открытый интерес ${p1(r.value)}% за сутки: движение без новых денег`;
      case "htf":
        return up ? "Старший таймфрейм в восходящем тренде" : "Старший таймфрейм в нисходящем тренде";
      case "btc":
        return up ? "BTC на этом таймфрейме тянет вверх" : "BTC на этом таймфрейме тянет вниз";
      case "flow":
        return up ? "Покупатели активнее обычного: доля рыночных покупок выросла" : "Продавцы активнее обычного: доля рыночных продаж выросла";
      case "vprofile":
        return up ? "Цена над объёмным уровнем: он может держать как поддержка" : "Цена под объёмным уровнем: он может держать как сопротивление";
      case "divergence":
        return up ? "Бычья дивергенция RSI: цена ниже, импульс выше" : "Медвежья дивергенция RSI: цена выше, импульс ниже";
    }
  },

  stat: {
    edge: (b: Bucket, _dir: Side, h: string, scope: "coin" | "pool") =>
      `Исторически: верно в ${pct0(b.hit)} из ${cases(b.n)} (рынок сам — ${pct0(b.base)}), в среднем ${signed(b.avgMovePct)} за ${hz(h)}${scopeNote(scope)}`,
    none: (b: Bucket, dir: Side, h: string, scope: "coin" | "pool") =>
      `Правила дают ${dir === "LONG" ? "лонг" : "шорт"}, но на истории за ${hz(h)} он не лучше рынка: ${pct0(b.hit)} против ${pct0(b.base)}, ${casesNom(b.n)}${scopeNote(scope)}`,
    few: "Мало истории для оценки",
    noEdge: "Нет преимущества",
    noEdgeShort: "нет преим.",
  },

  tools: {
    title: "Инструменты",
    name: { htf: "Старший таймфрейм", regime: "Режим рынка", btc: "BTC-поводырь", flow: "Поток сделок", vprofile: "Объёмные уровни", divergence: "Дивергенция RSI" } satisfies Record<ToolKey, string>,
    reading(r: ToolReading, higherTf: string): string {
      switch (r.key) {
        case "htf":
          return r.label === "none" ? `${higherTf}: мало данных` : `${higherTf}: ${r.label === "up" ? "тренд вверх" : r.label === "down" ? "тренд вниз" : "боковик"}`;
        case "regime":
          return r.label === "none" && r.value === 0 ? "нет данных" : `${r.label === "range" ? "боковик" : r.label === "trend" ? "тренд" : "переходный"}, ADX ${p1(r.value, 0)}`;
        case "btc":
          return r.label === "bull" ? "BTC в лонге" : r.label === "bear" ? "BTC в шорте" : r.label === "flat" ? "BTC без направления" : "нет данных";
        case "flow":
          return r.label === "none" ? "нет данных" : `покупки ${pct0(r.value)} объёма${r.label === "bull" ? ", выше обычного" : r.label === "bear" ? ", ниже обычного" : ""}`;
        case "vprofile":
          return r.label === "bull" ? "цена над объёмным уровнем" : r.label === "bear" ? "цена под объёмным уровнем" : "рядом нет уровней";
        case "divergence":
          return r.label === "bull" ? "бычья" : r.label === "bear" ? "медвежья" : "нет";
      }
    },
    agree: "за сигнал",
    against: "против сигнала",
    neutral: "без мнения",
    used: (a: number, d: number) => `Учитывается в сигнале: когда согласен, верно ${pct0(a)} против ${pct0(d)}`,
    usedRegime: (a: number, d: number) => `Учитывается в сигнале: с ним верно ${pct0(a)} против ${pct0(d)}`,
    unused: (a: number, d: number) => `Не подтвердился на истории: когда согласен, ${pct0(a)} против ${pct0(d)}`,
    unusedFew: "Не подтвердился: мало случаев для проверки",
    notTested: "Проверка ещё не проводилась",
    higherTf: { "15m": "1 ч", "1h": "4 ч", "4h": "1 д", "1d": "1 нед" } as Record<string, string>,
  },

  chart: { title: "График", ema: "EMA20 / EMA50", support: "поддержка", resistance: "сопротивление", error: (e: string) => `Свечи не загрузились: ${e}` },

  ind: {
    title: "Индикаторы",
    trend: "Тренд",
    trendV: { up: "Восходящий", down: "Нисходящий", flat: "Боковик" },
    rsi: "RSI (14)",
    rsiV: (v: number) => (v >= 70 ? "перекупленность" : v <= 30 ? "перепроданность" : "нейтрально"),
    macd: "MACD",
    macdV: (h: number, prev: number) => `${h > 0 ? "бычий" : h < 0 ? "медвежий" : "нейтрально"}${h !== 0 ? (Math.abs(h) > Math.abs(prev) ? ", усиливается" : ", слабеет") : ""}`,
    atr: "Волатильность (ATR)",
    atrV: (pct: string) => `${pct} за свечу`,
    vol: "Объём к среднему",
    bb: "Полосы Боллинджера",
    bbV: (pos: number) => (pos >= 0.95 ? "у верхней полосы" : pos <= 0.05 ? "у нижней полосы" : pos > 0.5 ? "в верхней половине" : "в нижней половине"),
    support: "Поддержка",
    resistance: "Сопротивление",
    none: "не найдено",
    away: (pct: string) => `${pct} от цены`,
  },

  deriv: {
    title: "Фьючерсы",
    funding: "Фандинг OKX, за 8 ч",
    hlFunding: "Фандинг Hyperliquid, за 8 ч",
    next: (inText: string) => `следующий через ${inText}`,
    oi: "Открытый интерес",
    oi24: "Изменение OI за сутки",
    ls: "Лонг/шорт аккаунтов OKX",
    lsV: (r: number) => (r > 1 ? `лонгов в ${p1(r, 2)} раза больше` : `шортов в ${p1(1 / r, 2)} раза больше`),
    noData: "нет данных",
    asOf: (time: string) => `данные на ${time}`,
    lsMissing: "сервер ещё не прислал свежие данные",
    oiMissing: "нужна история OI от сервера",
    hot: { long: "лонги перегреты", short: "шорты перегреты" },
    partial: "Часть данных не загрузилась",
  },

  forecast: {
    title: "Прогноз модели",
    note: (at: string) => `ML-модель считается на сервере раз в несколько часов. Расчёт от ${at}.`,
    horizon: { "5m": "5 мин", "15m": "15 мин", "1h": "1 час", "4h": "4 часа", "24h": "24 часа", "7d": "7 дней" } as Record<string, string>,
    down: "вниз",
    flat: "на месте",
    up: "вверх",
    range: "Диапазон",
  },

  disclaimer: "Это аналитика по публичным данным бирж, а не инвестиционный совет. Сигналы считаются по правилам технического анализа и могут ошибаться.",
};
