/**
 * User-facing texts of the Telegram bot (signal messages, buttons, command
 * replies, admin notices). Russian only for now; an English dictionary of the
 * same shape (`BotMessages`) can be added later.
 */

/** Russian plural form: plural(5, ["кошелёк", "кошелька", "кошельков"]) → "кошельков". */
export function plural(n: number, forms: readonly [one: string, few: string, many: string]): string {
  const abs = Math.abs(Math.trunc(n));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

const WALLETS = ["кошелёк", "кошелька", "кошельков"] as const;

export const ru = {
  locale: "ru-RU",
  na: "н/д",
  million: "млн",

  marketCategory: {
    Politics: "Политика",
    Crypto: "Криптовалюты",
    Sports: "Спорт",
    "Macro / Finance": "Экономика",
    Culture: "Культура",
    Other: "Другое",
  } as Record<string, string>,
  walletCategory: { ELITE: "Элитный", EXPERT: "Эксперт", PROFESSIONAL: "Профессионал", UNVERIFIED: "Не проверен" } as Record<string, string>,
  consensusLevel: { NONE: "—", EMERGING: "формирующийся", STRONG: "сильный", VERY_STRONG: "очень сильный" } as Record<string, string>,
  tier: { MODERATE: "умеренный", STRONG: "сильный", VERY_STRONG: "очень сильный" } as Record<string, string>,

  signal: {
    headerTrade: "🐋 <b>СИГНАЛ УМНЫХ ДЕНЕГ</b>",
    headerConsensus: "🧠 <b>КОНСЕНСУС УМНЫХ ДЕНЕГ</b>",
    market: "Рынок",
    category: "Категория",
    sport: "Спорт",
    start: "Начало",
    outcome: "Исход",
    outcomeUncertain: "точное значение исхода не определено",
    eventStatus: { upcoming: "предстоящий", live: "идёт сейчас", started: "начался", ended: "завершён" } as Record<string, string>,
    entryPrice: "Цена входа",
    tradeVolume: "Объём сделки",
    now: "Сейчас",
    spread: "спред",
    walletSection: "<b>КОШЕЛЁК</b>",
    wallet: "Кошелёк",
    walletCategory: "Категория",
    walletScore: "Оценка кошелька",
    realizedPnl: "Реализованный PnL",
    winRate: "Доля выигрышей",
    closedMarkets: "Закрытых рынков",
    analysisSection: "<b>АНАЛИЗ СИГНАЛА</b>",
    signalScore: "Оценка сигнала",
    consensus: "Консенсус",
    consensusNone: "Консенсус: нет",
    smartWallets: "Умных кошельков",
    combinedVolume: "Общий объём",
    opposing: "Против",
    opposingValue: (n: number, usd: string) => `${n} ${plural(n, WALLETS)} (${usd})`,
    at: "по",
    footer: "<i>Только аналитика на основе публичных данных. Не является инвестиционной рекомендацией.</i>",
  },

  buttons: {
    polymarket: "Открыть на Polymarket",
    miniApp: "Открыть приложение",
  },

  help: (miniAppConfigured: boolean) =>
    [
      "<b>Сигналы умных денег Polymarket</b>",
      "",
      "Бот следит за прибыльными кошельками Polymarket и присылает качественные сделки и консенсус нескольких кошельков.",
      "",
      "/start — подписаться и открыть приложение",
      "/status — состояние системы",
      "/help — эта справка",
      "/stop — отключить личные уведомления",
      "",
      miniAppConfigured ? "Откройте приложение кнопкой ниже." : "",
      "<i>Только аналитика на основе публичных данных. Не является инвестиционной рекомендацией.</i>",
    ],
  startSubscribed: "\n\nЛичные уведомления <b>включены</b>. Чтобы отключить, отправьте /stop.",
  stopped: "Личные уведомления отключены. Чтобы включить снова, отправьте /start.",

  status: {
    title: "<b>Состояние системы</b>",
    baseline: (done: boolean) => `Начальная загрузка истории: ${done ? "завершена" : "не завершена"}`,
    lastSuccess: (when: string | null) => `Последний успешный запуск: ${when ?? "ещё не было"}`,
    tracked: (n: number) => `Кошельков в отслеживании: ${n}`,
    qualified: (n: number) => `Квалифицированных кошельков: ${n}`,
    signals24h: (n: number) => `Сигналов за 24 ч: ${n}`,
  },

  admin: {
    errorsTitle: "⚠️ <b>Ошибки worker</b> (технические подробности)",
  },
};

export type BotMessages = typeof ru;
