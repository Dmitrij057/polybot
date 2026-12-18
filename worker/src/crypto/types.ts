import type { FactorId } from "./config.js";

/* ------------------------------------------------------------------ */
/* Market data                                                         */
/* ------------------------------------------------------------------ */

export type Timeframe = "1h" | "4h";
export type CandleInterval = "5m" | "1h";

export interface Candle {
  openTime: number; // ms
  closeTime: number; // ms (inclusive end, Binance style)
  open: number;
  high: number;
  low: number;
  close: number;
  /** Base-asset volume. */
  volume: number;
  quoteVolume: number | null;
  /** Taker buy base volume (Binance only). */
  takerBuyVolume: number | null;
  /** Number of trades in the candle (Binance only). */
  trades?: number | null;
}

export interface FundingPoint {
  ts: number;
  /** Rate normalised to an 8h funding period. */
  rate8h: number;
}

export interface OiPoint {
  ts: number;
  /** Open interest in base-asset units. */
  oi: number;
}

export interface DerivativesSnapshot {
  ts: number;
  markPrice: number | null;
  indexPrice: number | null;
  /** Current / predicted funding rate normalised to 8h. */
  fundingRate8h: number | null;
  /** Native funding interval of the venue (8 on Binance, 1 on Hyperliquid). */
  fundingIntervalHours: number;
  nextFundingTime: number | null;
  openInterest: number | null;
}

/** A value plus the source it came from and when it was fetched. */
export interface Sourced<T> {
  value: T;
  source: string;
  fetchedAt: number;
}

export interface AssetMarketData {
  asset: string;
  candles: Partial<Record<CandleInterval, Sourced<Candle[]>>>;
  derivatives: Sourced<DerivativesSnapshot> | null;
  fundingHistory: Sourced<FundingPoint[]> | null;
  oiHistory: Sourced<OiPoint[]> | null;
  errors: string[];
}

/* ------------------------------------------------------------------ */
/* Factors and signals                                                 */
/* ------------------------------------------------------------------ */

export type Direction = "BULLISH" | "BEARISH";
export type Vote = -1 | 0 | 1;

export interface FactorResult {
  id: FactorId;
  /** false → data missing or stale; the factor neither helps nor hurts but lowers the max score. */
  available: boolean;
  triggered: boolean;
  direction: Vote;
  /** 0..1, 0.5 at the threshold, 1 at CRYPTO_FACTOR_CAP_MULT × threshold. 0 if not triggered. */
  strength: number;
  value: number | null;
  threshold: number;
  metrics: Record<string, number | null>;
  /** Machine reason when unavailable / special case (e.g. "no_data", "stale", "closing_positions"). */
  note: string | null;
  source: string | null;
}

export interface FactorContribution {
  id: FactorId;
  direction: Vote;
  strength: number;
  points: number;
  role: "support" | "neutral" | "against";
  value: number | null;
  threshold: number;
  metrics: Record<string, number | null>;
  note: string | null;
  source: string | null;
  explanation: string;
}

export type SignalStrength = "WEAK" | "MODERATE" | "STRONG";
export type SignalStatus = "ACTIVE" | "EXPIRED" | "INVALIDATED";

export interface SignalOutcome {
  horizon: "1h" | "4h" | "24h";
  price: number | null;
  measuredAt: number | null;
  /** Direction-adjusted change: >0 means the move went the signal's way. */
  changePct: number | null;
  missed: boolean;
}

export interface CryptoSignal {
  id: string;
  key: string; // asset:timeframe:direction
  asset: string;
  direction: Direction;
  timeframe: Timeframe;
  detectedAt: number;
  detectedPrice: number;
  priceSource: string;
  /** Close time of the candle window that produced the signal (dedup anchor). */
  windowEnd: number;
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

export interface SignalCandidate {
  asset: string;
  timeframe: Timeframe;
  direction: Direction;
  score: number;
  strength: SignalStrength;
  price: number;
  priceSource: string;
  windowEnd: number;
  /** σ of the window return (fraction) used for invalidation. */
  windowSigma: number | null;
  factors: FactorContribution[];
  unavailableFactors: FactorId[];
  sources: string[];
}

export interface CandidateRejection {
  asset: string;
  timeframe: Timeframe;
  reason: "stale" | "no_data" | "not_enough_factors" | "price_only" | "no_direction" | "conflict" | "low_score";
  triggered: FactorId[];
}

/* ------------------------------------------------------------------ */
/* Smart money (Hyperliquid)                                           */
/* ------------------------------------------------------------------ */

export interface WatchedWallet {
  address: string;
  label: string | null;
  /** Addresses of the same owner share a group → one consensus vote. */
  group: string | null;
  note: string | null;
}

export interface PerpFill {
  coin: string;
  px: number;
  sz: number;
  side: "B" | "A";
  time: number;
  dir: string;
  startPosition: number;
  closedPnl: number;
  fee: number;
  oid: number;
  tid: number;
  /** true = taker (crossed the spread), false = maker; undefined when not reported. */
  crossed?: boolean;
}

export interface PerpPosition {
  coin: string;
  /** Signed size in coins: >0 long, <0 short. */
  size: number;
  entryPx: number | null;
  positionValue: number;
  unrealizedPnl: number | null;
  returnOnEquity: number | null;
  leverage: number | null;
  liquidationPx: number | null;
  marginUsed: number | null;
}

export interface AccountSnapshot {
  time: number;
  accountValue: number;
  totalNotional: number;
  positions: PerpPosition[];
}

export type SeriesPoint = [ts: number, value: number];
export interface PortfolioSeries {
  accountValue: SeriesPoint[];
  pnl: SeriesPoint[];
  volume: number | null;
}
export type Portfolio = Partial<Record<"day" | "week" | "month" | "allTime" | "perpDay" | "perpWeek" | "perpMonth" | "perpAllTime", PortfolioSeries>>;

export interface TraderStats {
  computedAt: number;
  lookbackDays: number;
  fillsAnalyzed: number;
  fillsTruncated: boolean;
  /** Days covered by the analysed fills: the lookback, or less when the API cut the history. */
  fillCoverageDays: number;
  closedTrades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  realizedPnl: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number | null;
  fees: number;
  firstFillAt: number | null;
  lastFillAt: number | null;
  activeDays: number;
  coins: string[];
  historyDays: number | null;
  allTimePnl: number | null;
  maxDrawdown: number | null;
  months: Array<{ month: string; pnl: number }>;
  positiveMonths: number;
  accountValue: number | null;
}

export type QualificationStatus = "SMART_MONEY" | "NOT_QUALIFIED" | "INSUFFICIENT_HISTORY" | "NO_DATA";

export interface CriterionCheck {
  code: "closedTrades" | "fillCoverageDays" | "historyDays" | "months" | "realizedPnl" | "profitFactor" | "maxDrawdown" | "positiveMonths" | "netTradingPnl" | "role";
  kind: "sample" | "performance";
  ok: boolean;
  value: number | null;
  threshold: number;
  /** "min" → value must be ≥ threshold, "max" → ≤ threshold. */
  op: "min" | "max";
}

export interface Qualification {
  status: QualificationStatus;
  score: number;
  checks: CriterionCheck[];
  components: Record<string, number>;
}

export type PositionEventType = "OPEN" | "INCREASE" | "REDUCE" | "CLOSE" | "FLIP";
export interface PositionEvent {
  id: string;
  wallet: string;
  coin: string;
  type: PositionEventType;
  side: "LONG" | "SHORT";
  sizeBefore: number;
  sizeAfter: number;
  price: number | null;
  notionalUsd: number;
  detectedAt: number;
}

export type PatternKind = "ACCUMULATING_LONG" | "ACCUMULATING_SHORT" | "REDUCING_LONG" | "REDUCING_SHORT";
export interface TradingPattern {
  coin: string;
  kind: PatternKind;
  orders: number;
  notionalUsd: number;
  firstAt: number;
  lastAt: number;
}

export interface WalletRecord {
  address: string;
  label: string | null;
  group: string | null;
  note: string | null;
  stats: TraderStats | null;
  statsUpdatedAt: number | null;
  qualification: Qualification;
  account: AccountSnapshot | null;
  accountUpdatedAt: number | null;
  /** coin → time the current position was opened (from fills), null = unknown. */
  openedAt: Record<string, number | null>;
  patterns: TradingPattern[];
  patternsUpdatedAt: number | null;
  error: string | null;
  /** Trading-only performance (PnL without deposits/withdrawals, fees and funding separated). */
  performance?: WalletPerformance | null;
  /** Market-maker / technical-account screen. */
  role?: { role: "trader" | "market_maker" | "unknown"; reasons: string[] } | null;
}

export interface WalletPerformance {
  realizedPnl: number;
  fees: number;
  funding: number;
  unrealizedPnl: number | null;
  netTradingPnl: number;
  deposits: number;
  withdrawals: number;
  tradingDrawdown: number | null;
}

export type ConsensusSide = "LONG" | "SHORT";
export interface ConsensusParticipant {
  entity: string;
  wallets: string[];
  label: string | null;
  side: ConsensusSide;
  notionalUsd: number;
  conviction: number | null;
  openedAt: number | null;
  score: number;
}
export interface ExcludedParticipant {
  entity: string;
  label: string | null;
  reason: "hedged" | "cross_hedge" | "small_position";
}
export interface ConsensusEntry {
  coin: string;
  side: ConsensusSide;
  status: "CONSENSUS" | "MIXED";
  participants: ConsensusParticipant[];
  opposing: ConsensusParticipant[];
  excluded: ExcludedParticipant[];
  agreement: number;
  freshParticipants: number;
  combinedNotionalUsd: number;
  score: number;
  firstDetectedAt: number | null;
}

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

export interface SourceHealthRecord {
  lastOkAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
}

export interface CryptoState {
  version: 1;
  lastRunAt: number | null;
  lastSuccessAt: number | null;
  /** Own OI snapshots, used when a venue has no OI history endpoint. */
  oiSnapshots: Record<string, Array<{ ts: number; oi: number; source: string }>>;
  sources: Record<string, SourceHealthRecord>;
  consensusSeen: Record<string, number>;
  statsCursor: number;
  counters: { runs: number; signalsCreated: number };
}

export interface CryptoSignalsFile {
  updatedAt: number | null;
  signals: CryptoSignal[];
}

export interface CryptoWalletsFile {
  updatedAt: number | null;
  wallets: Record<string, WalletRecord>;
  events: PositionEvent[];
}
