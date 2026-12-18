/** Mirrors worker/src/crypto/forecast/* public files (crypto-forecast.json, crypto-forecast-validation.json). */

export type HorizonId = "5m" | "15m" | "1h" | "4h" | "24h" | "7d";
export type Regime = "trend_up" | "trend_down" | "range" | "high_vol";
export type Probs = [number, number, number];

export type LayerId = "derivatives" | "orderflow" | "smartmoney" | "onchain" | "macro" | "derivatives_rt";

export interface FactorContribution {
  id: string;
  /** Base feature group or the additional layer of the feature. */
  group: "structure" | "flow" | "cross" | "time" | LayerId;
  value: number;
  contribution: number;
}

export interface HorizonForecast {
  asset: string;
  horizon: HorizonId;
  status: "ok" | "insufficient_data" | "no_model";
  statusReason: string | null;
  origin: number;
  target: number;
  price: number;
  p: Probs | null;
  pBase: Probs | null;
  basis: "model" | "baseline";
  basisReason: string;
  range: { lo: number; mid: number; hi: number } | null;
  flatBandPct: number | null;
  sigmaHPct: number | null;
  regime: Regime | null;
  factors: FactorContribution[] | null;
  onTime: boolean;
  nextIssueAt: number;
  modelTrainedAt: string | null;
  /** How p was obtained (absent in files written before the multi-source stage). */
  analysis?: ForecastAnalysis;
  quality: {
    backtest: { n: number; directionalAccuracy: number | null; logLossGain: number; pValue: number; rangeCoverage: number } | null;
    live: { n: number; directionalAccuracy: number | null; directionalN: number; rangeCoverage: number | null } | null;
    multiSource?: MultiSourceQuality | null;
  };
}

export type ModuleUse = "used" | "not_selected" | "missing_data" | "research_only" | "no_data";

export interface ForecastAnalysis {
  engine: "model" | "baseline" | "multi_source";
  layers: LayerId[];
  modules: Array<{ id: "structure" | LayerId; use: ModuleUse; reason: string | null }>;
  pCore: Probs | null;
  missing: string[];
}

export interface MultiSourceQuality {
  decision: "multi_source" | "unchanged";
  reason: string;
  layers: Array<{
    id: LayerId;
    status: string;
    deployable: boolean;
    selected: boolean;
    verdict: "improves" | "worsens" | "no_effect" | "no_data";
    testGain: number | null;
    pAdj: number | null;
    reason: string | null;
  }>;
  combined: { layers: LayerId[]; n: number; gain: number; pAdj: number | null; directionalAccuracy: number | null; baseDirectionalAccuracy: number | null } | null;
}

export interface MarketStructure {
  highs: "HH" | "LH" | "EQ" | null;
  lows: "HL" | "LL" | "EQ" | null;
  trend: "bullish" | "bearish" | "mixed";
  event: "bos_up" | "bos_down" | "choch_up" | "choch_down" | null;
  lastSwingHigh: number | null;
  lastSwingLow: number | null;
}

export interface TimeframeSummary {
  tf: "1h" | "4h" | "1d";
  close: number;
  ema20: number | null;
  ema50: number | null;
  rsi14: number | null;
  macdHistPct: number | null;
  bollingerPos: number | null;
  atrPct: number | null;
  structure: MarketStructure;
}

export interface KeyLevel {
  price: number;
  kind: "resistance" | "support";
  source: string;
  distancePct: number;
}

export interface DataQuality {
  status: "ok" | "degraded" | "insufficient";
  lastBarAgeMin: number | null;
  gaps24h: number;
  outliers24h: number;
  venueDivergencePct: number | null;
  issues: string[];
  sources: Record<string, string>;
}

export interface AssetForecast {
  asset: string;
  price: number | null;
  priceTime: number | null;
  change24hPct: number | null;
  dataQuality: DataQuality;
  forecasts: HorizonForecast[];
  timeframes: TimeframeSummary[];
  levels: KeyLevel[];
  volumeProfile7d: { poc: number; valueAreaLow: number; valueAreaHigh: number } | null;
  chart1h: Array<[number, number]>;
  chart5m: Array<[number, number]>;
}

export interface OkxDerivatives {
  oiUsd: number | null;
  oiChange1hPct: number | null;
  oiChange4hPct: number | null;
  funding8h: number | null;
  nextFundingTime: number | null;
  longShortRatio: number | null;
  takerBuyShare1h: number | null;
  liquidations1h: { longUsd: number; shortUsd: number; count: number; coveredMinutes: number } | null;
}

export interface HlDerivatives {
  funding1h: number | null;
  oiUsd: number | null;
  markPx: number | null;
  premium: number | null;
}

export interface Orderflow {
  bidUsd05: number;
  askUsd05: number;
  bidUsd1: number;
  askUsd1: number;
  imbalance1: number;
  spreadBps: number;
  trades: { windowSec: number; buyShare: number; largeCount: number; largeBuyUsd: number; largeSellUsd: number; largeThresholdUsd: number };
  cvd1hUsd: number | null;
  absorption: "buy_absorbed" | "sell_absorbed" | null;
}

export interface CrossVenue {
  binance: number | null;
  coinbaseUsd: number | null;
  usdtUsd: number | null;
  coinbasePremiumBps: number | null;
  hyperliquidMark: number | null;
  maxDivergencePct: number | null;
}

export interface MacroContext {
  totalMarketCapUsd: number | null;
  marketCapChange24hPct: number | null;
  btcDominance: number | null;
  ethDominance: number | null;
  fearGreed: { value: number; label: string; date: number } | null;
  dollarIndex: { value: number; date: string; change5Pct: number | null } | null;
  us10y: { value: number; date: string; change5: number | null } | null;
  ethBtc: { value: number; change7dPct: number | null } | null;
  correlations: Record<string, number | null>;
}

export interface OnchainContext {
  btcFeeSatVb: number | null;
  ethGasGwei: number | null;
  solTps: number | null;
  stablecoinsUsd: number | null;
  stablecoinsChange1dPct: number | null;
  stablecoinsChange7dPct: number | null;
}

export interface NewsItem {
  title: string;
  link: string;
  source: string;
  publishedAt: number;
  assets: string[];
  tags: string[];
}

export interface ModuleInfo {
  id: string;
  inModel: boolean;
  status: "ok" | "stale" | "error" | "never";
  updatedAt: number | null;
  error: string | null;
}

export interface ForecastFile {
  generatedAt: number;
  engineVersion: string;
  models: { trainedAt: string; engineVersion: string; matches: boolean; flatK: number } | null;
  assets: AssetForecast[];
  context: {
    derivatives: Record<string, { okx: OkxDerivatives | null; hyperliquid: HlDerivatives | null }>;
    orderflow: Record<string, Orderflow>;
    crossVenue: Record<string, CrossVenue>;
    macro: MacroContext | null;
    onchain: OnchainContext | null;
    news: NewsItem[];
    historyHours: number;
  };
  modules: ModuleInfo[];
  limitations: string[];
}

export interface AccumView {
  n: number;
  logLoss: number | null;
  logLossBase: number | null;
  brier: number | null;
  brierBase: number | null;
  accuracy: number | null;
  directionalAccuracy: number | null;
  directionalN: number;
  rangeCoverage: number | null;
  maePct: number | null;
  calibration: Array<{ from: number; n: number; predicted: number; observed: number }>;
}

export interface MetricBrief {
  n: number;
  logLoss: number;
  brier: number;
  accuracy: number;
  directionalAccuracy: number | null;
  directionalN: number;
  rangeCoverage: number;
  maePct: number;
  rangeWidthPct: number;
  ece: number;
  classShare: Probs;
}

export interface TradeSim {
  margin: number;
  trades: number;
  hitRate: number | null;
  avgNetPct: number | null;
  totalNetPct: number;
  maxDrawdownPct: number;
  alwaysLongTotalPct: number;
}

export interface ValidationSeries {
  asset: string;
  horizon: HorizonId;
  live: {
    all: AccumView;
    byRegime: Partial<Record<Regime, AccumView>>;
    byBasis: Partial<Record<"model" | "baseline", AccumView>>;
    expired: number;
    firstResolved: number | null;
    lastResolved: number | null;
  } | null;
  backtest: {
    decision: "model" | "baseline";
    decisionReason: string;
    train: { from: number; to: number; n: number };
    oos: {
      from: number;
      to: number;
      model: MetricBrief;
      baseline: MetricBrief;
      logLossGain: number;
      ci90: [number, number];
      pValue: number;
      holmPass: boolean;
      brierGain: number;
      direction: { gain: number; ci90: [number, number]; pValue: number; n: number };
      byRegime: Partial<Record<Regime, { n: number; model: { logLoss: number; directionalAccuracy: number | null }; baseline: { logLoss: number } }>>;
      calibration: Array<{ from: number; n: number; predicted: number; observed: number }>;
      trading: TradeSim[];
    } | null;
  } | null;
  recent: Array<{
    origin: number;
    target: number;
    price: number;
    p: Probs;
    basis: "model" | "baseline";
    lo: number;
    hi: number;
    regime: Regime;
    outcome: { price: number; r: number; y: 0 | 1 | 2; resolvedAt: number } | null;
    expired: boolean;
  }>;
  pending: number;
}

export interface ValidationFile {
  generatedAt: number;
  pending: number;
  series: ValidationSeries[];
}
