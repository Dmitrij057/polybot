import { z } from "zod";

/**
 * Crypto module configuration. Fully separate from the Polymarket `Config`:
 * every threshold can be overridden through an environment variable (GitHub
 * repository variables in production). Crypto is OFF unless CRYPTO_ENABLED=true.
 */

const num = (def: number) => z.preprocess((v) => (v === undefined || v === "" ? def : Number(v)), z.number().finite());
const int = (def: number) => z.preprocess((v) => (v === undefined || v === "" ? def : Number(v)), z.number().int());
const bool = (def: boolean) =>
  z.preprocess((v) => {
    if (v === undefined || v === "") return def;
    if (typeof v === "boolean") return v;
    return ["1", "true", "yes", "on"].includes(String(v).trim().toLowerCase());
  }, z.boolean());
const str = (def = "") => z.preprocess((v) => (v === undefined || v === "" ? def : String(v).trim()), z.string());
const list = (def: string) =>
  z.preprocess(
    (v) =>
      (v === undefined || v === "" ? def : String(v))
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    z.array(z.string()),
  );

export const FACTOR_IDS = ["PRICE_MOVE", "VOLUME_SPIKE", "OI_CHANGE", "FUNDING_EXTREME", "TAKER_IMBALANCE"] as const;
export type FactorId = (typeof FACTOR_IDS)[number];
export const DEFAULT_FACTOR_WEIGHTS: Record<FactorId, number> = {
  PRICE_MOVE: 20,
  VOLUME_SPIKE: 25,
  OI_CHANGE: 25,
  FUNDING_EXTREME: 15,
  TAKER_IMBALANCE: 15,
};

const factorWeights = z.preprocess((v) => {
  const out: Record<string, number> = { ...DEFAULT_FACTOR_WEIGHTS };
  if (typeof v === "string" && v.trim() !== "") {
    for (const pair of v.split(",")) {
      const [k, val] = pair.split("=").map((s) => s.trim());
      if (k && val !== undefined && (FACTOR_IDS as readonly string[]).includes(k) && Number.isFinite(Number(val)) && Number(val) >= 0) out[k] = Number(val);
    }
  }
  return out;
}, z.record(z.string(), z.number().nonnegative()));

const CryptoConfigSchema = z.object({
  CRYPTO_ENABLED: bool(false),
  CRYPTO_ASSETS: list("BTC,ETH,SOL"),
  /** Order = priority. Known: binance-futures, binance-spot, binance-vision, hyperliquid. */
  CRYPTO_CANDLE_SOURCES: list("binance-futures,binance-spot,binance-vision,hyperliquid"),
  /** Funding / open interest / mark price. Known: binance-futures, hyperliquid. */
  CRYPTO_DERIVATIVES_SOURCES: list("binance-futures,hyperliquid"),
  BINANCE_FUTURES_URL: str("https://fapi.binance.com"),
  BINANCE_SPOT_URL: str("https://api.binance.com"),
  BINANCE_VISION_URL: str("https://data-api.binance.vision"),
  HYPERLIQUID_API_URL: str("https://api.hyperliquid.xyz"),
  CRYPTO_HTTP_TIMEOUT_MS: int(12000),
  CRYPTO_HTTP_RETRIES: int(2),
  CRYPTO_HTTP_CONCURRENCY: int(4),
  /** Hard time budget of one crypto run (GitHub Actions runs every ~5 minutes). */
  CRYPTO_TIME_BUDGET_MS: int(120_000),

  /* ---- Forecast engine ---- */
  /** Price forecasts for 5m…7d (needs data/crypto-models.json from `npm run crypto:train`). */
  CRYPTO_FORECAST_ENABLED: bool(true),
  /** Derivatives / order flow / macro / on-chain / news context modules. */
  CRYPTO_CONTEXT_ENABLED: bool(true),
  CRYPTO_MODELS_FILE: str("crypto-models.json"),

  /* ---- Market signals ---- */
  CRYPTO_TIMEFRAMES: list("1h,4h"),
  /** Return z-score (vs. the asset's own history of same-length windows). */
  CRYPTO_PRICE_Z: num(2),
  /** Window volume / median volume of past windows. */
  CRYPTO_VOLUME_RATIO: num(2.5),
  /** |ΔOI| over the window, as a fraction, per timeframe. */
  CRYPTO_OI_CHANGE_1H: num(0.02),
  CRYPTO_OI_CHANGE_4H: num(0.04),
  /** Funding normalised to an 8h period. */
  CRYPTO_FUNDING_HIGH: num(0.0005),
  CRYPTO_FUNDING_LOW: num(-0.0003),
  /** Funding z-score vs. its own 30d history (needs |rate| ≥ CRYPTO_FUNDING_Z_MIN_ABS too). */
  CRYPTO_FUNDING_Z: num(3),
  CRYPTO_FUNDING_Z_MIN_ABS: num(0.0002),
  /** |taker buy share − 0.5| over the window. */
  CRYPTO_TAKER_IMBALANCE: num(0.08),
  CRYPTO_FACTOR_WEIGHTS: factorWeights,
  /** At this multiple of the threshold a factor reaches full strength. */
  CRYPTO_FACTOR_CAP_MULT: num(2.5),
  CRYPTO_MIN_FACTORS: int(2),
  CRYPTO_MIN_AGREEMENT: num(0.65),
  CRYPTO_MIN_SIGNAL_SCORE: num(30),
  CRYPTO_MODERATE_SCORE: num(45),
  CRYPTO_STRONG_SCORE: num(60),
  /** Signal stays ACTIVE for mult × timeframe; re-confirmation extends it up to MAX_LIFETIME_MULT × timeframe. */
  CRYPTO_SIGNAL_VALIDITY_MULT: num(2),
  CRYPTO_SIGNAL_MAX_LIFETIME_MULT: num(4),
  /** After a signal ends, the same asset/timeframe/direction is muted for mult × timeframe. */
  CRYPTO_SIGNAL_COOLDOWN_MULT: num(1),
  /** Invalidation distance = k × σ(window return), at least CRYPTO_INVALIDATION_MIN_PCT. */
  CRYPTO_INVALIDATION_SIGMA: num(2),
  CRYPTO_INVALIDATION_MIN_PCT: num(0.005),
  CRYPTO_MAX_SIGNALS: int(500),
  /** Ignore the latest closed candle if older than mult × candle interval. */
  CRYPTO_STALE_MULT: num(2.5),

  /* ---- Smart money (Hyperliquid) ---- */
  /** Comma separated public addresses (optional; the watchlist file is the main list). */
  CRYPTO_WATCH_WALLETS: str(""),
  CRYPTO_WATCHLIST_FILE: str("crypto-watchlist.json"),
  SM_MAX_WALLETS: int(40),
  SM_STATS_PER_RUN: int(4),
  SM_STATS_TTL_HOURS: num(6),
  SM_FILL_LOOKBACK_DAYS: int(180),
  SM_FILL_MAX_PAGES: int(5),
  SM_MIN_CLOSED_TRADES: int(30),
  SM_MIN_HISTORY_DAYS: int(90),
  /** Days actually covered by the fetched fills (Hyperliquid serves only the last 10 000 fills). */
  SM_MIN_FILL_COVERAGE_DAYS: int(30),
  SM_MIN_MONTHS: int(3),
  SM_MIN_REALIZED_PNL: num(10_000),
  SM_MIN_PROFIT_FACTOR: num(1.3),
  SM_MAX_DRAWDOWN: num(0.5),
  SM_MIN_POSITIVE_MONTH_SHARE: num(0.5),
  /** Position size change (fraction) that counts as an increase / reduction. */
  SM_POSITION_CHANGE_MIN: num(0.1),
  SM_PATTERN_WINDOW_HOURS: num(72),
  SM_PATTERN_MIN_ORDERS: int(3),
  SM_MAX_EVENTS: int(500),

  /* ---- Consensus ---- */
  CONSENSUS_MIN_PARTICIPANTS: int(3),
  CONSENSUS_MIN_AGREEMENT: num(0.7),
  CONSENSUS_FRESH_HOURS: num(24),
  /** Position notional / account value below this is too small to be a vote. */
  CONSENSUS_MIN_POSITION_SHARE: num(0.05),
  /** Net/gross exposure of one entity on a coin below this → treated as hedged. */
  CONSENSUS_HEDGE_NET_RATIO: num(0.5),
  /** Also let "watch" (not yet qualified) wallets vote. Off: only qualified smart money votes. */
  CONSENSUS_INCLUDE_UNQUALIFIED: bool(false),
});

export type CryptoConfig = z.infer<typeof CryptoConfigSchema> & { CRYPTO_FACTOR_WEIGHTS: Record<FactorId, number> };

export function loadCryptoConfig(env: Record<string, string | undefined> = process.env, overrides: Partial<CryptoConfig> = {}): CryptoConfig {
  const parsed = CryptoConfigSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid crypto configuration: ${issues}`);
  }
  const cfg = { ...(parsed.data as CryptoConfig), ...overrides };
  cfg.CRYPTO_ASSETS = [...new Set(cfg.CRYPTO_ASSETS.map((a) => a.toUpperCase()).filter((a) => /^[A-Z0-9]{2,12}$/.test(a)))];
  cfg.CRYPTO_TIMEFRAMES = cfg.CRYPTO_TIMEFRAMES.filter((tf) => tf === "1h" || tf === "4h");
  if (cfg.CRYPTO_FUNDING_LOW >= cfg.CRYPTO_FUNDING_HIGH) throw new Error("CRYPTO_FUNDING_LOW must be lower than CRYPTO_FUNDING_HIGH");
  return cfg;
}
