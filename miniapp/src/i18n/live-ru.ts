import type { FactorKey } from "../live/factors";
import type { Totals } from "../live/journal";
import { isModelTf, setupOf, SETUPS, type Direction, type ModelTf, type Reason, type TfSignal } from "../live/signal";
import type { StatLine } from "../live/stats";
import type { Tf } from "../live/types";

const p1 = (v: number, d = 1) => v.toLocaleString("ru-RU", { maximumFractionDigits: d });
const fundPct = (v: number) => `${(v * 100).toLocaleString("ru-RU", { maximumFractionDigits: 4 })}%`;

const pct1 = (v: number) => `${(v * 100).toLocaleString("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
const signed = (v: number, d = 1) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${p1(Math.abs(v), d)}`;
/** Buying and selling on an exchange, both sides. */
const FEE_PCT = 0.15;
function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
const cases = (n: number) => `${n.toLocaleString("ru-RU")} ${plural(n, "случай", "случая", "случаев")}`;
const HORIZON: Record<string, string> = { "4h": "4 ч", "24h": "24 ч" };
const hz = (h: string) => HORIZON[h] ?? h;
/** Chance it takes to enter, %, by horizon. */
const entry = (h: string) => p1(50 + (Object.values(SETUPS).find((s) => s.label === h)?.enterAt ?? 0) / 10);
const TF_GENITIVE: Record<ModelTf, string> = { "15m": "15 минут", "1h": "1 часа", "4h": "4 часов" };
const day = (t: number) => new Date(t).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });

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
    titleFor: (tf: Tf) => (isModelTf(tf) && setupOf(tf) === "day" ? "Сигнал на сутки: 1 час + 4 часа" : `Сигнал, ${liveRu.tf[tf]}`),
    direction: { LONG: "Лонг", SHORT: "Шорт", NEUTRAL: "Вне позиции" } satisfies Record<Direction, string>,
    directionShort: { LONG: "Лонг", SHORT: "Шорт", NEUTRAL: "вне поз." } satisfies Record<Direction, string>,
    chance: (p: number, d: Direction, h: string) => (d === "NEUTRAL" ? `Шанс роста за ${hz(h)}: ${p} %. Для входа нужно от ${entry(h)} % в одну из сторон` : `Шанс ${d === "LONG" ? "роста" : "падения"} за ${hz(h)}: ${p} %`),
    noModel: "На дневном графике ни один индикатор не прошёл проверку, поэтому сигнала здесь нет. Смотрите 15 минут, 1 час или 4 часа.",
    scaleShort: "Шорт",
    scaleLong: "Лонг",
    perTf: "По таймфреймам",
    noReasons: "Индикаторы не дают перевеса ни в одну сторону.",
    unavailable: "Недостаточно свечей для сигнала.",
  },

  reason: (r: Reason) => `${liveRu.factor.fact(r.key, r.value)}. После такого цена чуть чаще ${r.points > 0 ? "росла" : "падала"}`,

  other: (o: NonNullable<TfSignal["other"]>) => `Индикаторы ${TF_GENITIVE[o.tf]} вместе: ${liveRu.factor.effect(o.points)} к шансу роста`,

  journal: {
    title: "Проверка вживую",
    empty: (since: number, h: string) => `Веду с ${day(since)}. Первые итоги появятся, когда у сигналов выйдет срок ${hz(h)}.`,
    since: (since: number) => `с ${day(since)}`,
    result: (t: Totals) =>
      `${plural(t.closed, "Закрыт", "Закрыто", "Закрыто")} ${t.closed.toLocaleString("ru-RU")} ${plural(t.closed, "сигнал", "сигнала", "сигналов")}, верных ${pct1(t.wins / t.closed)}. Обещанный шанс был ${p1(t.chance)} %. Средний ход ${signed(t.avgMovePct, 2)} % до комиссии.`,
    early: (n: number, h: string) =>
      `Выводы делать рано: ${h === "24h" ? `${plural(n, "накоплены", "накоплено", "накоплено")} ${n} ${plural(n, "сутки", "разных суток", "разных суток")}` : `${plural(n, "накоплен", "накоплено", "накоплено")} ${n} ${plural(n, "отрезок", "отрезка", "отрезков")} по 4 часа`} из 30 нужных.`,
    weak: "Вживую сигнал пока хуже монетки: входить по нему не стоит.",
    coin: (coin: string) => `Последние по ${coin}`,
    none: (coin: string) => `По ${coin} сигналов ещё не было.`,
    open: "ещё открыт",
    move: (v: number) => `${signed(v, 2)} %`,
    won: "верно",
    lost: "мимо",
    note: "Сервер записывает сигналы раз в несколько часов по закрытым свечам: цена входа — закрытие свечи. У монеты открыт только один сигнал за раз.",
  },

  stat: {
    edge: (s: StatLine, coin: string) =>
      `На истории такой сигнал верен в ${pct1(s.bucket.hit)} случаев, рынок сам — ${pct1(s.bucket.base)}. Срок ${hz(s.horizon)}, ${cases(s.bucket.n)} по всем монетам.${s.coin ? ` По ${coin}: ${pct1(s.coin.hit)} против ${pct1(s.coin.base)}.` : ""}`,
    none: (s: StatLine, coin: string) => {
      const own = s.bucket.verdict !== "none" && s.coin;
      const r = own ? s.coin! : s.bucket;
      return `Индикаторы дают ${s.dir === "LONG" ? "лонг" : "шорт"}, но на истории за ${hz(s.horizon)} он ${own ? `по ${coin} ` : ""}не лучше рынка: ${pct1(r.hit)} против ${pct1(r.base)}, ${cases(r.n)}.`;
    },
    few: "Мало истории для оценки",
    fee: (avg: number, h: string) => (avg >= FEE_PCT ? null : `Средний ход ${signed(avg, 2)} % за ${hz(h)} меньше комиссии (около ${p1(FEE_PCT, 2)} %): входить по каждому сигналу подряд невыгодно.`),
    noEdge: "Нет преимущества",
    noEdgeShort: "нет преим.",
  },

  factor: {
    title: "Что влияет на сигнал",
    name: { run: "Перегрев монеты", btcStretch: "Перегрев BTC", calm: "Спокойствие монеты", shake: "Встряска рынка", ethBtc: "ETH против BTC" } satisfies Record<FactorKey, string>,
    fact(key: FactorKey, v: number): string {
      switch (key) {
        case "run":
          return `Монета ${v >= 0 ? "выросла" : "упала"} на ${p1(Math.abs(v))} % за 120 свечей`;
        case "btcStretch":
          return `BTC ${v >= 0 ? "выше" : "ниже"} своей средней на ${p1(Math.abs(v))} σ`;
        case "calm":
          return `Монета ${v <= 10 ? "спокойнее" : "беспокойнее"} большинства: ${v}-е место по спокойствию`;
        case "shake":
          return `Рынок ${v >= 1 ? "встряхнуло" : "затих"}: волатильность ×${p1(v)} к обычной`;
        case "ethBtc":
          return `ETH ${v >= 0 ? "обгоняет" : "отстаёт от"} BTC на ${p1(Math.abs(v))} п. п. за 24 свечи`;
      }
    },
    /** Contribution in percentage points of the chance. */
    effect: (points: number) => `${signed(points / 10)} п. п.`,
    unit: "вклад в шанс роста",
    note: "Веса подобраны на истории с 2021 года. RSI, MACD, тренд и объём сверх этих пяти ничего не добавили, фандинг и открытый интерес устойчивого эффекта не дали, поэтому на сигнал они не влияют.",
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

  disclaimer: "Это аналитика по публичным данным бирж, а не инвестиционный совет. Веса индикаторов подобраны на истории, сигнал ошибается почти так же часто, как угадывает.",
};
