import { z } from "zod";

/**
 * All thresholds and weights are configurable through environment variables.
 * Nothing secret is hard-coded; secrets are only read from the environment.
 */

const num = (def: number) =>
  z.preprocess((v) => (v === undefined || v === "" ? def : Number(v)), z.number().finite());
const int = (def: number) =>
  z.preprocess((v) => (v === undefined || v === "" ? def : Number(v)), z.number().int());
const bool = (def: boolean) =>
  z.preprocess((v) => {
    if (v === undefined || v === "") return def;
    if (typeof v === "boolean") return v;
    return ["1", "true", "yes", "on"].includes(String(v).trim().toLowerCase());
  }, z.boolean());
const str = (def = "") => z.preprocess((v) => (v === undefined ? def : String(v).trim()), z.string());
/** Parses "a=1,b=2" style weight maps. */
const weights = <K extends string>(keys: readonly K[], defaults: Record<K, number>) =>
  z.preprocess((v) => {
    const out: Record<string, number> = { ...defaults };
    if (typeof v === "string" && v.trim() !== "") {
      for (const pair of v.split(",")) {
        const [k, val] = pair.split("=").map((s) => s.trim());
        if (k && val !== undefined && (keys as readonly string[]).includes(k) && Number.isFinite(Number(val))) {
          out[k] = Number(val);
        }
      }
    }
    return out;
  }, z.record(z.string(), z.number().nonnegative()));

export const WALLET_SCORE_KEYS = [
  "realizedPnl",
  "winRate",
  "roi",
  "closedMarkets",
  "stability",
  "recent90d",
  "activity",
] as const;
export type WalletScoreKey = (typeof WALLET_SCORE_KEYS)[number];
export const DEFAULT_WALLET_WEIGHTS: Record<WalletScoreKey, number> = {
  realizedPnl: 20,
  winRate: 20,
  roi: 15,
  closedMarkets: 15,
  stability: 15,
  recent90d: 10,
  activity: 5,
};

export const SIGNAL_SCORE_KEYS = [
  "walletQuality",
  "tradeSize",
  "relativeSize",
  "priceZone",
  "spread",
  "liquidity",
  "consensus",
  "freshness",
  "priceDrift",
] as const;
export type SignalScoreKey = (typeof SIGNAL_SCORE_KEYS)[number];
export const DEFAULT_SIGNAL_WEIGHTS: Record<SignalScoreKey, number> = {
  walletQuality: 30,
  tradeSize: 12,
  relativeSize: 8,
  priceZone: 8,
  spread: 8,
  liquidity: 9,
  consensus: 15,
  freshness: 5,
  priceDrift: 5,
};

const ConfigSchema = z.object({
  // Telegram (secrets — only from env / GitHub Secrets)
  TELEGRAM_BOT_TOKEN: str(),
  TELEGRAM_CHANNEL_ID: str(),
  TELEGRAM_ADMIN_CHAT_ID: str(),
  /** Comma separated chat ids that receive personal (DM) notifications. */
  TELEGRAM_DM_CHAT_IDS: str(),
  /** Allow storing chat ids of users who pressed /start. Off by default: the repo may be public. */
  ALLOW_SUBSCRIBERS_IN_STORAGE: bool(false),
  MINIAPP_URL: str(),
  TELEGRAM_MAX_ALERTS_PER_RUN: int(10),

  // API endpoints
  GAMMA_API_URL: str("https://gamma-api.polymarket.com"),
  DATA_API_URL: str("https://data-api.polymarket.com"),
  CLOB_API_URL: str("https://clob.polymarket.com"),
  HTTP_TIMEOUT_MS: int(15000),
  HTTP_RETRIES: int(4),
  HTTP_CONCURRENCY: int(6),

  // Smart money universe
  TOP_WALLETS_LIMIT: int(300),
  MIN_CLOSED_MARKETS: int(20),
  LEADERBOARD_REFRESH_HOURS: num(6),
  WALLET_REFRESH_PER_RUN: int(25),
  WALLET_STATS_TTL_HOURS: num(12),
  WALLET_HISTORY_MAX_POSITIONS: int(1000),
  WALLET_ACTIVITY_SWEEP_PER_RUN: int(40),
  PUBLIC_TOP_WALLETS: int(100),

  // Trade filters
  MIN_TRADE_USD: num(2000),
  MIN_ENTRY_PRICE: num(0.05),
  MAX_ENTRY_PRICE: num(0.95),
  /** Re-scan this many seconds before the last checkpoint to survive API lag. */
  TRADE_LOOKBACK_OVERLAP_SEC: int(1800),
  /** Ignore trades older than this when not in baseline (prevents stale alerts). */
  MAX_TRADE_AGE_MINUTES: int(120),
  /**
   * Global /v2/trades feed budget per run (head + resumed gaps together). 40 pages × 1000 rows
   * covers ~14 h at the observed peak of ~48 trades ≥ $2000 per minute; see docs/global-trades.md.
   */
  GLOBAL_TRADES_MAX_PAGES: int(40),
  /** Rows per page; the API maximum is 1000. */
  GLOBAL_TRADES_PAGE_SIZE: int(1000),
  /** Wall-clock budget for reading the global feed; the rest is resumed on the next run. */
  GLOBAL_TRADES_TIME_BUDGET_SEC: int(240),
  /** Unread feed gaps are resumed while younger than this; older parts are dropped and reported. */
  GLOBAL_TRADES_BACKFILL_MAX_HOURS: num(24),
  /** At most this many unread gaps are kept; the oldest is dropped and reported beyond it. */
  GLOBAL_TRADES_MAX_GAPS: int(5),
  /** Which wallet categories may produce alerts. */
  ALERT_WALLET_CATEGORIES: str("ELITE,EXPERT,PROFESSIONAL"),

  // Wallet categories
  ELITE_MIN_SCORE: num(78),
  EXPERT_MIN_SCORE: num(64),
  PROFESSIONAL_MIN_SCORE: num(50),
  ELITE_MIN_CLOSED_MULTIPLIER: num(2.5),
  WALLET_WEIGHTS: weights(WALLET_SCORE_KEYS, DEFAULT_WALLET_WEIGHTS),
  PNL_SCALE_LOW: num(1000),
  PNL_SCALE_HIGH: num(2_000_000),
  ROI_SCALE_HIGH: num(0.4),

  // Signals
  MIN_SIGNAL_SCORE: num(65),
  STORE_SIGNAL_SCORE: num(50),
  STRONG_SIGNAL_SCORE: num(65),
  VERY_STRONG_SIGNAL_SCORE: num(80),
  SIGNAL_WEIGHTS: weights(SIGNAL_SCORE_KEYS, DEFAULT_SIGNAL_WEIGHTS),
  TRADE_SIZE_SCALE_HIGH: num(150_000),
  MAX_SPREAD: num(0.1),
  LIQUIDITY_SCALE_HIGH: num(100_000),

  // Consensus
  MIN_CONSENSUS_WALLETS: int(2),
  CONSENSUS_WINDOW_HOURS: num(24),
  CONSENSUS_MIN_WALLET_SCORE: num(50),

  // Storage
  DATA_DIR: str(""),
  PUBLIC_DATA_DIR: str(""),
  MAX_SIGNALS: int(200),
  MAX_PERFORMANCE_RECORDS: int(1000),
  PROCESSED_TRADES_RETENTION_DAYS: num(7),
  SUPABASE_URL: str(),
  SUPABASE_KEY: str(),
  SUPABASE_TABLE: str("psm_state"),
  /** Reserved for a future Postgres adapter (VPS). Not used by the MVP. */
  DATABASE_URL: str(),
  /** Optional, unused by the deterministic scoring core. */
  OPENAI_API_KEY: str(),

  DRY_RUN: bool(false),
});

export type Config = z.infer<typeof ConfigSchema> & {
  WALLET_WEIGHTS: Record<WalletScoreKey, number>;
  SIGNAL_WEIGHTS: Record<SignalScoreKey, number>;
};

export function loadConfig(env: Record<string, string | undefined> = process.env, overrides: Partial<Config> = {}): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const cfg = { ...(parsed.data as Config), ...overrides };
  if (cfg.MIN_ENTRY_PRICE >= cfg.MAX_ENTRY_PRICE) {
    throw new Error("MIN_ENTRY_PRICE must be lower than MAX_ENTRY_PRICE");
  }
  return cfg;
}

export function alertCategories(cfg: Config): Set<string> {
  return new Set(
    cfg.ALERT_WALLET_CATEGORIES.split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  );
}
