import { cryptoRu } from "./crypto-ru";
import { count } from "./plural";

const WALLETS = ["кошелёк", "кошелька", "кошельков"] as const;
const MARKETS = ["рынок", "рынка", "рынков"] as const;
const SIGNALS = ["сигнал", "сигнала", "сигналов"] as const;

/**
 * All user-facing texts of the Mini App. Russian is the only language for now;
 * an English dictionary of the same shape (`Messages`) can be added later.
 */
export const ru = {
  locale: "ru-RU",
  appTitle: "Сигналы умных денег",

  nav: { label: "Основная навигация", signals: "Сигналы", wallets: "Умные деньги", crypto: "Крипто", profile: "Профиль", back: "‹ Назад" },

  crypto: cryptoRu,

  header: {
    guest: "Гость",
    openProfile: "Открыть профиль",
    syncing: "Синхронизация",
    offline: "Нет связи с данными",
    waiting: "Ждём первых данных",
    fresh: (ago: string) => `Обновлено ${ago}`,
    stale: (ago: string) => `Данные устарели: ${ago}`,
  },

  hero: {
    title: "Пульс умных денег",
    last24h: (n: number) => `${count(n, SIGNALS)} за 24 часа`,
    volume24h: (v: string) => `${v} объём`,
    topSignal24h: "Сильнейший сигнал за сутки",
    topSignalAll: "Сильнейший сигнал в ленте",
    emptyTitle: "Рынок затих",
    emptyText: "Как только отслеживаемые кошельки откроют подходящие позиции, здесь появится самый сильный сигнал.",
  },

  metrics: {
    signals24h: "Сигналы за 24 ч",
    hourlyAria: "Количество сигналов по часам за последние сутки",
    hoursAgo24: "24 ч назад",
    now: "сейчас",
    qualified: "Квалифицированы",
    ofTracked: (n: number) => `из ${count(n, WALLETS)} в отслеживании`,
    consensus: "С консенсусом",
    consensusHint: (n: number) => `из ${count(n, SIGNALS)} в ленте`,
    topTier: "Элита и эксперты",
    topTierHint: (elite: number, expert: number) => `${elite} элит., ${expert} эксп.`,
    performance: "Сдвиг цены за 24 ч",
    performanceHint: (n: number) => `в среднем по ${count(n, ["замеру", "замерам", "замерам"])}`,
    collecting: "Копим выборку",
    collectingHint: (n: number, min: number) => `${n} из ${min} замеров`,
    volume: "Объём сигналов за 24 ч",
    volumeHint: (n: number) => `${count(n, ["сделка", "сделки", "сделок"])} умных денег`,
  },

  feed: {
    title: "Лента сигналов",
    shown: (n: number) => count(n, SIGNALS),
  },

  sheet: {
    close: "Закрыть",
    signalDetails: "Детали сигнала",
    drag: "Потяните вниз, чтобы закрыть",
  },

  common: {
    na: "н/д",
    reload: "Обновить данные",
    loading: "Загрузка",
    score: "Оценка",
    favorite: "В избранном",
    yes: "Да",
    no: "Нет",
  },

  units: {
    thousand: "тыс.",
    million: "млн",
    pp: "п. п.",
    cent: "¢",
    justNow: "только что",
    minAgo: (n: number) => `${n} мин назад`,
    hoursAgo: (n: number) => `${n} ч назад`,
    daysAgo: (n: number) => `${n} дн. назад`,
  },

  /** Market categories come from the data as English keys. */
  marketCategory: {
    Politics: "Политика",
    Crypto: "Криптовалюты",
    Sports: "Спорт",
    "Macro / Finance": "Экономика",
    Culture: "Культура",
    Other: "Другое",
  } as Record<string, string>,

  walletCategory: { ELITE: "Элитный", EXPERT: "Эксперт", PROFESSIONAL: "Профессионал", UNVERIFIED: "Не проверен" } as Record<string, string>,
  consensusLevel: {
    NONE: "Нет консенсуса",
    EMERGING: "Формирующийся консенсус",
    STRONG: "Сильный консенсус",
    VERY_STRONG: "Очень сильный консенсус",
  } as Record<string, string>,
  tier: { MODERATE: "Умеренный", STRONG: "Сильный", VERY_STRONG: "Очень сильный" } as Record<string, string>,
  side: { BUY: "Покупка", SELL: "Продажа" } as Record<string, string>,

  signals: {
    title: "Сигналы",
    updated: (ago: string) => `Обновлено ${ago}`,
    waiting: "Ждём первого запуска worker",
    filters: "Фильтры",
    closeFilters: "Закрыть фильтры",
    categoryLabel: "Категория рынка",
    allCategories: "Все",
    minTradeSize: "Минимальный размер сделки",
    minSignalScore: "Минимальная оценка сигнала",
    walletCategory: "Категория кошелька",
    anyWallet: "Любая",
    consensusOnly: "Только сигналы с консенсусом",
    sortBy: "Сортировка",
    sort: { new: "Новые", large: "Крупные", strong: "Сильные" },
    clearFilters: "Сбросить фильтры",
    loadFailedTitle: "Не удалось загрузить данные",
    loadFailedText: "Проверьте подключение к интернету. Если приложение только что установлено, worker ещё не опубликовал данные.",
    emptyTitle: "Сигналов пока нет",
    emptyText: "Сигналы появляются, когда отслеживаемые кошельки открывают подходящие позиции. Затишье — это нормально: система никогда не придумывает сигналы.",
    noMatchTitle: "Нет сигналов под эти фильтры",
    noMatchText: "Уменьшите минимальный размер сделки или оценку либо выберите другую категорию.",
  },

  card: {
    signalScore: "Оценка сигнала",
    wallets: (n: number) => count(n, WALLETS),
    walletScore: (n: number) => `кошелёк ${n}`,
  },

  signal: {
    consensusAlert: "Консенсус",
    tradeAlert: "Сделка",
    tierSignal: (tier: string) => `${tier} сигнал`,
    entryPrice: "Цена входа",
    tradeSize: "Размер сделки",
    now: "Сейчас (mid)",
    spread: "Спред",
    depth: "Глубина ±5¢",
    side: "Сторона",
    walletScore: "Оценка кошелька",
    realizedPnl: "Реализованный PnL",
    winRate: "Доля выигрышей",
    closedMarkets: "Закрытых рынков",
    consensusScore: "Оценка консенсуса",
    consensusSummary: (n: number, outcome: string | null, total: string) =>
      `${n === 1 ? "Умный кошелёк купил" : `${count(n, WALLETS)} купили`} ${outcome ? `исход «${outcome}»` : "этот исход"} на ${total}.`,
    opposingSummary: (n: number, total: string) => ` ${n === 1 ? "1 кошелёк занял" : `${count(n, WALLETS)} заняли`} противоположную сторону (${total}).`,
    at: "по",
    whyTitle: "Из чего сложилась оценка",
    whyNote: "Оценка показывает качество наблюдаемой сделки. Это не вероятность того, что исход сыграет.",
    openPolymarket: "Открыть на Polymarket",
    components: {
      walletQuality: "Качество кошелька",
      tradeSize: "Размер сделки",
      relativeSize: "Размер относительно обычного",
      priceZone: "Зона цены входа",
      spread: "Спред",
      liquidity: "Ликвидность",
      consensus: "Консенсус",
      freshness: "Свежесть",
      priceDrift: "Движение цены после входа",
    } as Record<string, string>,
  },

  smartMoney: {
    title: "Умные деньги",
    subtitle: (qualified: number, tracked: number) => `${qualified} квалифицированных из ${count(tracked, WALLETS)} в отслеживании`,
    subtitleFallback: "По оценке кошелька",
    favorites: "Избранное",
    rank: (n: number) => `Место ${n}`,
    periodLabel: "Период",
    periods: { "30d": "30 дней", "90d": "90 дней", "365d": "365 дней", all: "Всё время" } as Record<string, string>,
    emptyFavoritesTitle: "В избранном пока пусто",
    emptyFavoritesText: "Откройте кошелёк и нажмите «В избранное».",
    emptyTitle: "Кошельки ещё не оценены",
    emptyText: "Worker оценивает кошельки постепенно в течение первых запусков.",
    colWallet: "Кошелёк",
    colPnl: "PnL",
    colWin: "Выигр.",
    colScore: "Оценка",
    colClosed: "Рынков",
    closed: (n: number) => count(n, ["закрытый", "закрытых", "закрытых"]),
    footnote: "PnL и доля выигрышей — реализованные результаты по закрытым рынкам. * История за этот период может быть неполной.",
  },

  wallet: {
    inFavorites: "В избранном",
    addFavorite: "В избранное",
    noProfileTitle: "Подробного профиля нет",
    noProfileText: "Подробные профили публикуются для 100 кошельков с наибольшей оценкой.",
    viewPolymarket: "Смотреть на Polymarket",
    score: "Оценка кошелька",
    notes: (reasons: string) => `Примечания: ${reasons}.`,
    periodsShort: { "30d": "30 дн.", "90d": "90 дн.", "365d": "365 дн.", all: "Всё время" } as Record<string, string>,
    realizedPnl: "Реализованный PnL",
    winRate: "Доля выигрышей",
    roi: "ROI",
    closedMarkets: "Закрытых рынков",
    winsLosses: "Выигрыши / проигрыши",
    openPositions: "Открытых позиций",
    leaderboardPnl: "PnL в лидерборде",
    volumeShares: "Объём, акций",
    lastActive: "Активность",
    truncated: "Учтены только последние закрытые позиции; более ранняя история не входит в расчёт.",
    monthlyTitle: "Реализованный PnL по месяцам",
    monthlyAria: "Реализованный PnL по месяцам",
    monthlyEmpty: "Недостаточно закрытых месяцев для графика.",
    chartMonthly: "По месяцам",
    chartCumulative: "Накопленный",
    copyAddress: "Скопировать адрес",
    copied: "Адрес скопирован",
    qualityTitle: "Качество данных",
    stability: "Стабильность",
    positiveMonths: "Прибыльных месяцев",
    topMarketShare: "Доля крупнейшего рынка",
    medianPosition: "Медианная позиция",
    breakdownTitle: "Из чего сложилась оценка",
    completeness: (pct: number) => `Полнота данных: ${pct}%.`,
    recentSignals: "Последние сигналы",
    noSignals: "В текущей ленте нет сигналов этого кошелька.",
    tradeHistory: "История сделок",
    noTrades: "API не вернул недавних сделок.",
    unknownMarket: "Неизвестный рынок",
    bought: "Купил",
    sold: "Продал",
    openProfile: "Открыть профиль на Polymarket",
    components: {
      realizedPnl: "Реализованный PnL",
      winRate: "Доля выигрышей",
      roi: "ROI",
      closedMarkets: "Закрытые рынки",
      stability: "Стабильность",
      recent90d: "Последние 90 дней",
      activity: "Недавняя активность",
    } as Record<string, string>,
  },

  /** Translations of the wallet-score notes produced by the worker (stored in English in the data). */
  reasons: [
    { re: /^only (\d+) closed markets \(< (\d+)\)$/, ru: (m: RegExpMatchArray) => `всего ${count(Number(m[1]), MARKETS)} закрыто (нужно не меньше ${m[2]})` },
    { re: /^non-positive realized PnL$/, ru: () => "реализованный PnL не положительный" },
    { re: /^negative lifetime realized PnL on the leaderboard$/, ru: () => "отрицательный реализованный PnL за всё время по данным лидерборда" },
    { re: /^insufficient data$/, ru: () => "недостаточно данных" },
    { re: /^profit concentrated in a single market$/, ru: () => "почти вся прибыль получена на одном рынке" },
    { re: /^profit concentrated in few markets$/, ru: () => "прибыль сосредоточена на немногих рынках" },
    { re: /^history limited$/, ru: () => "история неполная" },
  ],

  profile: {
    greeting: (name: string) => `Привет, ${name}`,
    title: "Профиль",
    subtitle: "Настройки сохраняются в вашем аккаунте Telegram.",
    feedSettings: "Настройки ленты",
    defaultFilters: "Фильтры ленты по умолчанию",
    theme: "Тема",
    themes: { system: "Как в Telegram", dark: "Тёмная", light: "Светлая" },
    ambient: "Фоновая анимация",
    ambientHint: "Поток символов в верхней части экрана. Не запускается, если в системе включено уменьшение движения.",
    telegramUser: "Аккаунт Telegram",
    browserUser: "Открыто вне Telegram: настройки хранятся в этом браузере.",
    notifications: "Личные уведомления",
    notificationsHint: "Уведомления присылает бот. Отправьте боту /start, чтобы получать их, и /stop, чтобы отключить.",
    favoriteWallets: "Избранные кошельки",
    noFavorites: "Откройте любой кошелёк в разделе «Умные деньги» и добавьте его в избранное.",
    methodology: "Методология",
    engine: (tracked: number, qualified: number, baselineDone: boolean) =>
      `Система: ${count(tracked, WALLETS)} в отслеживании, ${qualified} квалифицированных, начальная загрузка истории ${baselineDone ? "завершена" : "не завершена"}.`,
    pages: {
      "smart-money": "Как отбираются умные деньги",
      consensus: "Как определяется консенсус",
      "signal-score": "Как считается оценка сигнала",
      performance: "Результативность сигналов",
      disclaimer: "Отказ от ответственности",
    },
  },

  info: {
    smartMoney: {
      title: "Как отбираются умные деньги",
      intro:
        "Worker загружает лучшие кошельки Polymarket по прибыли за всё время, объёму за всё время и прибыли за месяц, убирает дубликаты и анализирует закрытые позиции каждого кошелька. Учитываются только реализованные результаты: нереализованная прибыль по открытым позициям никогда не подмешивается.",
      scoreTitle: "Оценка кошелька, 0–100",
      weights: {
        realizedPnl: "Реализованный PnL (логарифмическая шкала)",
        winRate: "Доля выигрышей с поправкой на выборку",
        roi: "ROI на вложенный капитал",
        closedMarkets: "Количество закрытых рынков",
        stability: "Стабильность по месяцам",
        recent90d: "Последние 90 дней",
        activity: "Недавняя активность",
      } as Record<string, string>,
      winRateNote:
        "Для доли выигрышей берётся нижняя граница 95% доверительного интервала, поэтому 9 побед из 10 весят меньше, чем 180 из 200. Если API не отдаёт какую-то метрику, она помечается как недоступная, остальные веса пересчитываются, а за неполноту данных снижается итог.",
      categoriesTitle: "Категории",
      categories: (minClosed: number) => [
        `Элитный: высокая оценка, длинная история (не меньше ${count(Math.round(minClosed * 2.5), MARKETS)}), стабильные месяцы и никакой зависимости от одного крупного выигрыша.`,
        "Эксперт: высокая оценка и положительный реализованный результат.",
        "Профессионал: положительный результат, но с меньшей уверенностью.",
        `Не проверен: меньше ${count(minClosed, MARKETS)}, убытки или прибыль, полученная на одном рынке.`,
      ],
    },
    consensus: {
      title: "Как определяется консенсус",
      intro: (minWallets: number, hours: number) =>
        `Консенсус возникает, когда не меньше ${count(minWallets, ["квалифицированного кошелька", "квалифицированных кошельков", "квалифицированных кошельков"])} покупают один и тот же исход одного рынка в течение ${hours} ч.`,
      rules: [
        "Каждый кошелёк — один голос. Повторные покупки одного кошелька объединяются.",
        "Оценку повышают качество кошельков, общий объём и то, насколько близко по времени были сделки.",
        "Квалифицированные кошельки, купившие противоположный исход или продающие этот, её снижают.",
        "Кошелёк, который заметно вложился в обе стороны, считается хеджем и не голосует ни за одну из них. Если перевес явный — он учитывается только на стороне, где вложил больше.",
      ],
      levelsTitle: "Уровни",
      levels: [
        "Формирующийся: от 2 кошельков, оценка от 40.",
        "Сильный: от 3 кошельков, оценка от 60, слабое противодействие.",
        "Очень сильный: от 4 кошельков, оценка от 75, противодействия почти нет.",
      ],
      volumeNote: "Один только объём не повышает уровень: два кошелька даже с очень крупными сделками остаются на уровне «Формирующийся».",
    },
    signalScore: {
      title: "Как считается оценка сигнала",
      intro: "Каждая подходящая сделка получает детерминированную оценку от 0 до 100 — она показывает качество наблюдаемой сделки.",
      weights: {
        walletQuality: "Оценка кошелька",
        tradeSize: "Размер сделки",
        relativeSize: "Размер относительно обычной позиции кошелька",
        priceZone: "Зона цены входа",
        spread: "Спред между покупкой и продажей",
        liquidity: "Глубина стакана",
        consensus: "Оценка консенсуса",
        freshness: "Свежесть сделки",
        priceDrift: "Движение цены после входа",
      } as Record<string, string>,
      tiers: (moderate: number, strong: number, veryStrong: number) => [
        `${moderate}–${strong - 1}: умеренный (только в приложении)`,
        `${strong}–${veryStrong - 1}: сильный`,
        `${veryStrong}–100: очень сильный`,
      ],
      thresholds: (minScore: number, minUsd: string, minPrice: string, maxPrice: string) =>
        `Уведомления в Telegram отправляются от ${minScore} баллов. Сделка должна быть не меньше ${minUsd} по цене от ${minPrice} до ${maxPrice}.`,
      notProbability: "Оценка — это не вероятность того, что исход сыграет.",
    },
    performance: {
      title: "Результативность сигналов",
      intro: (minSample: number) =>
        `Изменение цены токена того исхода, на который указал сигнал, в процентных пунктах от средней цены рынка в момент сигнала. Это оценка по рыночной цене до комиссий, а не реализованная прибыль. Цифры появляются, когда в группе набирается не меньше ${count(minSample, ["замера", "замеров", "замеров"])}.`,
      empty: "Замеров пока нет. Первые появятся через час после первого сигнала.",
      horizons: { h1: "1 ч", h6: "6 ч", h24: "24 ч", close: "Закрытие" } as Record<string, string>,
      colHorizon: "Горизонт",
      colCount: "n",
      colAvg: "Среднее",
      colMedian: "Медиана",
      colUp: "Рост",
      all: "Все сигналы",
      consensus: "Сигналы с консенсусом",
      single: "Сигналы одного кошелька",
      byTier: (tier: string) => `Уровень сигнала: ${tier}`,
      byWallet: (category: string) => `Категория кошелька: ${category}`,
      byMarket: (category: string) => `Рынок: ${category}`,
      footer: (resolved: number, unavailable: number) =>
        `${count(resolved, SIGNALS)} с закрытым рынком · ${count(unavailable, ["замер", "замера", "замеров"])} недоступно или без ликвидности.`,
    },
    disclaimer: {
      title: "Отказ от ответственности",
      paragraphs: [
        "Приложение предоставляет аналитическую информацию на основе публичных данных Polymarket. Информация не является инвестиционной рекомендацией. Историческая результативность не гарантирует будущих результатов. Пользователь самостоятельно принимает решения.",
        "Сервис никогда не подключается к вашему кошельку, не хранит средства и не совершает сделки.",
      ],
    },
  },
};

export type Messages = typeof ru;
