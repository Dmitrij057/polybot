/* Shared domain types. Public JSON files are derived from these types. */

export type TradeSide = "BUY" | "SELL";
export type WalletCategory = "ELITE" | "EXPERT" | "PROFESSIONAL" | "UNVERIFIED";
export type Period = "30d" | "90d" | "365d" | "all";
export const PERIODS: readonly Period[] = ["30d", "90d", "365d", "all"];
export const PERIOD_DAYS: Record<Period, number | null> = { "30d": 30, "90d": 90, "365d": 365, all: null };

export type MarketCategory = "Politics" | "Crypto" | "Sports" | "Macro / Finance" | "Culture" | "Other";

/** A trade normalized from either /trades or /activity of the Data API. */
export interface NormalizedTrade {
  /** Deduplication key (trade id, or transactionHash-based composite). */
  key: string;
  tradeId: string | null;
  txHash: string | null;
  /** Normalized proxy/profile wallet (the address that holds positions). */
  wallet: string;
  walletName: string | null;
  conditionId: string;
  /** Outcome token id (CLOB asset id). */
  asset: string;
  side: TradeSide;
  outcome: string | null;
  outcomeIndex: number | null;
  /** Number of outcome shares. */
  size: number;
  /** Price per share in USDC (0..1). */
  price: number;
  /** Cash notional in USD (usdcSize when provided, otherwise size × price). */
  usd: number;
  /** Unix seconds. */
  timestamp: number;
  title: string | null;
  slug: string | null;
  eventSlug: string | null;
  source: "trades" | "activity";
}

export interface MarketInfo {
  conditionId: string;
  marketId: string | null;
  question: string;
  slug: string | null;
  eventSlug: string | null;
  category: MarketCategory;
  tags: string[];
  outcomes: string[];
  outcomePrices: number[] | null;
  clobTokenIds: string[];
  active: boolean;
  closed: boolean;
  acceptingOrders: boolean | null;
  endDate: string | null;
  volume: number | null;
  liquidity: number | null;
  image: string | null;
  fetchedAt: number;
}

export interface MarketEvent {
  id: string;
  title: string;
  slug: string | null;
  tags: string[];
  closed: boolean;
  marketCount: number;
}

export interface MarketTag {
  id: string;
  label: string;
  slug: string | null;
}

export interface BookSnapshot {
  tokenId: string;
  bestBid: number | null;
  bestAsk: number | null;
  midpoint: number | null;
  spread: number | null;
  /** USD resting within ±5¢ of the midpoint, both sides. */
  liquidityUsd: number | null;
  lastTradePrice: number | null;
  fetchedAt: number;
}

export interface LeaderboardEntry {
  wallet: string;
  name: string | null;
  profileImage: string | null;
  pnl: number | null;
  volume: number | null;
  pnlRank: number | null;
  volumeRank: number | null;
  verified: boolean;
}

export interface ClosedPosition {
  wallet: string;
  conditionId: string;
  asset: string;
  outcome: string | null;
  avgPrice: number;
  totalBought: number;
  realizedPnl: number;
  /** Unix seconds when the position was closed/settled (or market end). */
  timestamp: number | null;
  title: string | null;
}

export interface OpenPosition {
  wallet: string;
  conditionId: string;
  asset: string;
  outcome: string | null;
  size: number;
  avgPrice: number;
  initialValue: number | null;
  currentValue: number | null;
  cashPnl: number | null;
  realizedPnl: number | null;
}

export interface PeriodStats {
  period: Period;
  closedMarkets: number;
  wins: number;
  losses: number;
  winRate: number | null;
  realizedPnl: number;
  costBasis: number;
  roi: number | null;
  /** True when fetched history may not cover the whole period. */
  limited: boolean;
}

export interface ScoreComponent {
  /** Raw metric (null = unavailable). */
  value: number | null;
  /** 0..1 normalized score (null = unavailable). */
  normalized: number | null;
  weight: number;
}

export interface WalletScore {
  score: number;
  category: WalletCategory;
  components: Record<string, ScoreComponent>;
  /** Share of total weight that had real data (0..1). */
  dataCompleteness: number;
  reasons: string[];
}

export interface WalletTradeSummary {
  ts: number;
  side: TradeSide;
  outcome: string | null;
  title: string | null;
  slug: string | null;
  eventSlug: string | null;
  price: number;
  usd: number;
}

export interface WalletProfile {
  address: string;
  name: string | null;
  profileImage: string | null;
  leaderboard: { pnl: number | null; volume: number | null; pnlRank: number | null; volumeRank: number | null };
  stats: Record<Period, PeriodStats>;
  stability: number | null;
  positiveMonthsRatio: number | null;
  topMarketShare: number | null;
  monthlyPnl: Array<{ month: string; pnl: number }>;
  medianPositionUsd: number | null;
  openPositions: number | null;
  lastActivityTs: number | null;
  /** Latest trades of this wallet (from /activity), newest first. */
  recentTrades: WalletTradeSummary[];
  historyTruncated: boolean;
  score: WalletScore;
  statsUpdatedAt: number | null;
  statsError: string | null;
}

export type ConsensusLevel = "NONE" | "EMERGING" | "STRONG" | "VERY_STRONG";

export interface ConsensusParticipant {
  wallet: string;
  name: string | null;
  category: WalletCategory;
  walletScore: number;
  usd: number;
  trades: number;
  avgPrice: number;
  firstTs: number;
  lastTs: number;
}

export interface ConsensusResult {
  groupKey: string;
  conditionId: string;
  outcomeIndex: number | null;
  outcome: string | null;
  participants: ConsensusParticipant[];
  uniqueWallets: number;
  combinedUsd: number;
  avgWalletScore: number;
  spanSec: number;
  opposing: { uniqueWallets: number; combinedUsd: number; qualitySum: number };
  score: number;
  level: ConsensusLevel;
  components: Record<string, number>;
}

export type SignalTier = "MODERATE" | "STRONG" | "VERY_STRONG";

export interface SignalScoreResult {
  score: number;
  tier: SignalTier | null;
  components: Record<string, ScoreComponent>;
  dataCompleteness: number;
}

export interface Signal {
  id: string;
  kind: "TRADE" | "CONSENSUS";
  createdAt: number;
  tradeKey: string;
  txHash: string | null;
  wallet: string;
  walletName: string | null;
  walletCategory: WalletCategory;
  walletScore: number;
  walletStats: { realizedPnl: number; winRate: number | null; closedMarkets: number; roi: number | null; leaderboardPnl: number | null };
  market: {
    conditionId: string;
    marketId: string | null;
    question: string;
    slug: string | null;
    eventSlug: string | null;
    category: MarketCategory;
    endDate: string | null;
    url: string;
  };
  outcome: string | null;
  outcomeIndex: number | null;
  tokenId: string;
  side: TradeSide;
  entryPrice: number;
  sizeShares: number;
  usd: number;
  tradeTimestamp: number;
  context: { midpoint: number | null; bestBid: number | null; bestAsk: number | null; spread: number | null; liquidityUsd: number | null };
  score: number;
  tier: SignalTier;
  components: Record<string, ScoreComponent>;
  consensus: ConsensusResult | null;
  /** Other trades merged into this alert (consensus alerts). */
  relatedTradeKeys: string[];
  notified: boolean;
}

export type ObservationStatus = "OK" | "UNAVAILABLE" | "NO_LIQUIDITY";
export type Horizon = "h1" | "h6" | "h24" | "close";
export const HORIZON_SECONDS: Record<Exclude<Horizon, "close">, number> = { h1: 3600, h6: 21600, h24: 86400 };

export interface Observation {
  status: ObservationStatus;
  observedAt: number;
  price: number | null;
  /** Price change in percentage points vs reference price (×100). */
  changePp: number | null;
  /** Relative mark-to-market return of holding the outcome token, before fees. */
  returnPct: number | null;
  source: "midpoint" | "last_trade" | "resolution" | "none";
}

export interface PerformanceRecord {
  signalId: string;
  conditionId: string;
  tokenId: string;
  outcome: string | null;
  outcomeIndex: number | null;
  side: TradeSide;
  /** Price the tracked wallet paid. */
  walletEntryPrice: number;
  /** Market midpoint when the signal was produced (what a follower could see). */
  referencePrice: number;
  entryTs: number;
  tradeTs: number;
  wallet: string;
  usd: number;
  signalScore: number;
  signalTier: SignalTier;
  consensusScore: number | null;
  consensusLevel: ConsensusLevel;
  walletCategory: WalletCategory;
  marketCategory: MarketCategory;
  observations: Partial<Record<Horizon, Observation>>;
  status: "OPEN" | "RESOLVED";
}

export interface PerformanceGroupStats {
  count: number;
  avgChangePp: number | null;
  medianChangePp: number | null;
  avgReturnPct: number | null;
  positiveShare: number | null;
  sufficient: boolean;
}

export interface PerformanceSummary {
  minSample: number;
  horizons: Record<Horizon, PerformanceGroupStats>;
  byTier: Record<string, Record<Horizon, PerformanceGroupStats>>;
  byWalletCategory: Record<string, Record<Horizon, PerformanceGroupStats>>;
  byMarketCategory: Record<string, Record<Horizon, PerformanceGroupStats>>;
  consensus: Record<Horizon, PerformanceGroupStats>;
  nonConsensus: Record<Horizon, PerformanceGroupStats>;
  unavailableObservations: number;
  resolvedSignals: number;
}

export interface RunError {
  at: number;
  scope: string;
  message: string;
}

/**
 * An unread stretch of the global /v2/trades feed left by a run that hit its page budget.
 * The feed is a keyset walk (block_timestamp + sequence_id), so the saved cursor stays
 * valid across runs and new trades arriving at the head do not shift it.
 */
export interface GlobalBacklogSegment {
  /** Cursor of the next unread page. */
  cursor: string;
  /** Read down to this timestamp (inclusive); older trades were covered by an earlier run. */
  untilTs: number;
  /** Oldest trade timestamp already read in this gap: the unread range is [untilTs, readToTs]. */
  readToTs: number;
  /** Unix seconds when the gap was first recorded. */
  createdAt: number;
  /** Gap left by the baseline run: its trades are history, recorded but never alerted. */
  silent: boolean;
}

/** Per-run diagnostics of the global trade feed (persisted for inspection). */
export interface GlobalFeedStats {
  at: number;
  /** Pages read this run: head pass + backlog. */
  pages: number;
  headPages: number;
  backlogPages: number;
  /** Rows received from the feed (all wallets) and rows of tracked wallets kept. */
  rows: number;
  trackedRows: number;
  /** Timestamp range of the rows received this run. */
  newestTs: number | null;
  oldestTs: number | null;
  /** The head pass read target (previous checkpoint minus overlap). */
  sinceTs: number;
  /** Why the head pass stopped. */
  headStop: "reached_checkpoint" | "end_of_feed" | "page_limit" | "error";
  /** Unread gaps left after this run (0 = collection complete). */
  backlogSegments: number;
  backlogUnreadFromTs: number | null;
  backlogUnreadToTs: number | null;
  /** Gaps given up this run (trades in them are missed); see errors for the ranges. */
  lostSegments: number;
}

export interface WorkerState {
  version: 1;
  baselineCompleted: boolean;
  baselineAt: number | null;
  lastRunAt: number | null;
  lastSuccessAt: number | null;
  checkpoints: {
    globalTradesTs: number | null;
    /** Unread gaps of the global feed, newest first; resumed by the next runs. */
    globalBacklog: GlobalBacklogSegment[];
    leaderboardAt: number | null;
    walletActivity: Record<string, number>;
  };
  /** Diagnostics of the last global-feed read (absent before the first run). */
  globalFeedStats: GlobalFeedStats | null;
  processedTrades: Record<string, number>;
  sentSignals: Record<string, number>;
  consensusAlerts: Record<string, { level: ConsensusLevel; at: number }>;
  recentTrades: NormalizedTrade[];
  marketCache: Record<string, MarketInfo>;
  telegram: { updateOffset: number; subscribers: string[]; adminAlertAt: number | null };
  walletRefreshCursor: number;
  activitySweepCursor: number;
  errors: RunError[];
  counters: { runs: number; signalsCreated: number; alertsSent: number; tradesSeen: number };
}

export interface LeaderboardFile {
  updatedAt: number | null;
  entries: LeaderboardEntry[];
}

export interface WalletsFile {
  updatedAt: number | null;
  wallets: Record<string, WalletProfile>;
}

export interface SignalsFile {
  updatedAt: number | null;
  signals: Signal[];
}

export interface PerformanceFile {
  updatedAt: number | null;
  records: PerformanceRecord[];
  summary: PerformanceSummary | null;
}
