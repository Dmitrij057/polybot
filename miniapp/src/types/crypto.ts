import type { ForecastFile } from "./crypto-forecast";
/* Types of the public crypto files written by the worker (miniapp/public/data/crypto-*.json). */

export type FactorId = "PRICE_MOVE" | "VOLUME_SPIKE" | "OI_CHANGE" | "FUNDING_EXTREME" | "TAKER_IMBALANCE";
export type CryptoDirection = "BULLISH" | "BEARISH";
export type SignalStrength = "WEAK" | "MODERATE" | "STRONG";
export type SignalStatus = "ACTIVE" | "EXPIRED" | "INVALIDATED";

export interface FactorContribution {
  id: FactorId;
  direction: -1 | 0 | 1;
  strength: number;
  points: number;
  role: "support" | "neutral" | "against";
  value: number | null;
  threshold: number;
  note: string | null;
  source: string | null;
  explanation: string;
}

export interface SignalOutcome {
  horizon: "1h" | "4h" | "24h";
  price: number | null;
  measuredAt: number | null;
  changePct: number | null;
  missed: boolean;
}

export interface CryptoSignal {
  id: string;
  key: string;
  asset: string;
  direction: CryptoDirection;
  timeframe: "1h" | "4h";
  detectedAt: number;
  detectedPrice: number;
  priceSource: string;
  factors: FactorContribution[];
  unavailableFactors: FactorId[];
  score: number;
  strength: SignalStrength;
  explanation: string[];
  status: SignalStatus;
  statusReason: string | null;
  validUntil: number;
  endedAt: number | null;
  lastConfirmedAt: number;
  confirmations: number;
  invalidationPrice: number;
  outcomes: SignalOutcome[];
  sources: string[];
}

export interface AssetOverview {
  asset: string;
  price: number | null;
  priceSource: string | null;
  change24h: number | null;
  volume24hUsd: number | null;
  candleSource: string | null;
  lastCandleAt: number | null;
  fundingRate8h: number | null;
  fundingIntervalHours: number | null;
  nextFundingTime: number | null;
  fundingAvg30d: number | null;
  derivativesSource: string | null;
  openInterest: number | null;
  openInterestUsd: number | null;
  oiChange1h: number | null;
  oiChange24h: number | null;
  oiSource: string | null;
  evaluations: Array<{
    timeframe: string;
    stale: boolean;
    decision: string;
    factors: Array<{ id: FactorId; available: boolean; triggered: boolean; direction: number; value: number | null; threshold: number; note: string | null }>;
  }>;
  errors: string[];
}

export interface SourceStatus {
  id: string;
  lastOkAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
  okThisRun: boolean | null;
}

export interface CryptoMarketFile {
  generatedAt: number;
  assets: AssetOverview[];
  sources: SourceStatus[];
  limitations: string[];
  config: { minFactors: number; minScore: number; moderateScore: number; strongScore: number; weights: Record<string, number> };
}

export interface PerpPosition {
  coin: string;
  size: number;
  entryPx: number | null;
  positionValue: number;
  unrealizedPnl: number | null;
  returnOnEquity: number | null;
  leverage: number | null;
  liquidationPx: number | null;
}

export type QualificationStatus = "SMART_MONEY" | "NOT_QUALIFIED" | "INSUFFICIENT_HISTORY" | "NO_DATA";

export interface CriterionCheck {
  code: "closedTrades" | "fillCoverageDays" | "historyDays" | "months" | "realizedPnl" | "profitFactor" | "maxDrawdown" | "positiveMonths";
  kind: "sample" | "performance";
  ok: boolean;
  value: number | null;
  threshold: number;
  op: "min" | "max";
}

export interface TraderStats {
  computedAt: number;
  lookbackDays: number;
  fillsAnalyzed: number;
  fillsTruncated: boolean;
  fillCoverageDays?: number;
  closedTrades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  realizedPnl: number;
  profitFactor: number | null;
  fees: number;
  firstFillAt: number | null;
  lastFillAt: number | null;
  historyDays: number | null;
  allTimePnl: number | null;
  maxDrawdown: number | null;
  months: Array<{ month: string; pnl: number }>;
  positiveMonths: number;
  accountValue: number | null;
  coins: string[];
}

export interface TradingPattern {
  coin: string;
  kind: "ACCUMULATING_LONG" | "ACCUMULATING_SHORT" | "REDUCING_LONG" | "REDUCING_SHORT";
  orders: number;
  notionalUsd: number;
  firstAt: number;
  lastAt: number;
}

export interface CryptoWallet {
  address: string;
  label: string | null;
  group: string | null;
  note: string | null;
  stats: TraderStats | null;
  statsUpdatedAt: number | null;
  qualification: { status: QualificationStatus; score: number; checks: CriterionCheck[] };
  account: { time: number; accountValue: number; totalNotional: number; positions: PerpPosition[]; positionsTotal?: number } | null;
  accountUpdatedAt: number | null;
  openedAt: Record<string, number | null>;
  patterns: TradingPattern[];
  error: string | null;
}

export interface PositionEvent {
  id: string;
  wallet: string;
  coin: string;
  type: "OPEN" | "INCREASE" | "REDUCE" | "CLOSE" | "FLIP";
  side: "LONG" | "SHORT";
  sizeBefore: number;
  sizeAfter: number;
  price: number | null;
  notionalUsd: number;
  detectedAt: number;
}

export interface ConsensusParticipant {
  entity: string;
  wallets: string[];
  label: string | null;
  side: "LONG" | "SHORT";
  notionalUsd: number;
  conviction: number | null;
  openedAt: number | null;
  score: number;
}

export interface ConsensusEntry {
  coin: string;
  side: "LONG" | "SHORT";
  status: "CONSENSUS" | "MIXED";
  participants: ConsensusParticipant[];
  opposing: ConsensusParticipant[];
  excluded: Array<{ entity: string; label: string | null; reason: "hedged" | "cross_hedge" | "small_position" }>;
  agreement: number;
  freshParticipants: number;
  combinedNotionalUsd: number;
  score: number;
  firstDetectedAt: number | null;
}

export interface CryptoSmartMoneyFile {
  generatedAt: number;
  watchlistSize: number;
  wallets: CryptoWallet[];
  events: PositionEvent[];
  consensus: ConsensusEntry[];
  criteria: Record<string, number>;
}

export interface CryptoData {
  forecast: ForecastFile | null;
  market: CryptoMarketFile | null;
  signals: CryptoSignal[];
  signalsUpdatedAt: number | null;
  smartMoney: CryptoSmartMoneyFile | null;
  /** true when none of the files exist: the module is not enabled yet. */
  disabled: boolean;
}
