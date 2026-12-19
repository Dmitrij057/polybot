/* Types of the public JSON files produced by the worker (miniapp/public/data). */

export type WalletCategory = "ELITE" | "EXPERT" | "PROFESSIONAL" | "UNVERIFIED";
export type Period = "30d" | "90d" | "365d" | "all";
export type MarketCategory = "Politics" | "Crypto" | "Sports" | "Macro / Finance" | "Culture" | "Other";
export type ConsensusLevel = "NONE" | "EMERGING" | "STRONG" | "VERY_STRONG";
export type SignalTier = "MODERATE" | "STRONG" | "VERY_STRONG";
export type Horizon = "h1" | "h6" | "h24" | "close";

export interface ScoreComponent {
  value: number | null;
  normalized: number | null;
  weight: number;
}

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

export interface Consensus {
  groupKey: string;
  outcome: string | null;
  participants: ConsensusParticipant[];
  uniqueWallets: number;
  combinedUsd: number;
  avgWalletScore: number;
  spanSec: number;
  opposing: { uniqueWallets: number; combinedUsd: number };
  score: number;
  level: ConsensusLevel;
}

export type EventStatus = "upcoming" | "live" | "started" | "ended";

/** Readable market/outcome description built by the worker (same text as in Telegram). */
export interface SignalPresentation {
  sport: string | null;
  league: string | null;
  eventTitle: string | null;
  outcomeLabel: string;
  outcomeCertain: boolean;
  outcomeRaw: string | null;
  startTime: string | null;
  status: EventStatus | null;
  score: string | null;
  builtAt: number;
}

export interface Signal {
  id: string;
  kind: "TRADE" | "CONSENSUS";
  createdAt: number;
  txHash: string | null;
  wallet: string;
  walletName: string | null;
  walletCategory: WalletCategory;
  walletScore: number;
  walletStats: { realizedPnl: number; winRate: number | null; closedMarkets: number; roi: number | null; leaderboardPnl: number | null };
  market: { conditionId: string; question: string; slug: string | null; eventSlug: string | null; category: MarketCategory; endDate: string | null; url: string };
  outcome: string | null;
  outcomeIndex: number | null;
  side: "BUY" | "SELL";
  entryPrice: number;
  usd: number;
  tradeTimestamp: number;
  context: { midpoint: number | null; bestBid: number | null; bestAsk: number | null; spread: number | null; liquidityUsd: number | null };
  score: number;
  tier: SignalTier;
  components: Record<string, ScoreComponent>;
  consensus: Consensus | null;
  notified: boolean;
  /** Absent on signals stored before presentations existed. */
  presentation?: SignalPresentation;
}

export interface PeriodRow {
  realizedPnl: number;
  winRate: number | null;
  closedMarkets: number;
  roi: number | null;
  limited: boolean;
}

export interface WalletRow {
  rank: number;
  address: string;
  name: string | null;
  profileImage: string | null;
  category: WalletCategory;
  score: number;
  leaderboardPnl: number | null;
  volume: number | null;
  periods: Record<Period, PeriodRow>;
  lastActivityTs: number | null;
  historyTruncated: boolean;
}

export interface WalletTrade {
  ts: number;
  side: "BUY" | "SELL";
  outcome: string | null;
  title: string | null;
  slug: string | null;
  eventSlug: string | null;
  price: number;
  usd: number;
}

export interface WalletDetail {
  address: string;
  name: string | null;
  leaderboard: { pnl: number | null; volume: number | null; pnlRank: number | null; volumeRank: number | null };
  stats: Record<Period, PeriodRow & { wins: number; losses: number; costBasis: number }>;
  stability: number | null;
  positiveMonthsRatio: number | null;
  topMarketShare: number | null;
  monthlyPnl: Array<{ month: string; pnl: number }>;
  medianPositionUsd: number | null;
  openPositions: number | null;
  lastActivityTs: number | null;
  recentTrades: WalletTrade[];
  historyTruncated: boolean;
  score: { score: number; category: WalletCategory; components: Record<string, ScoreComponent>; dataCompleteness: number; reasons: string[] };
}

export interface GroupStats {
  count: number;
  avgChangePp: number | null;
  medianChangePp: number | null;
  avgReturnPct: number | null;
  positiveShare: number | null;
  sufficient: boolean;
}

export interface PerformanceSummary {
  minSample: number;
  horizons: Record<Horizon, GroupStats>;
  byTier: Record<string, Record<Horizon, GroupStats>>;
  byWalletCategory: Record<string, Record<Horizon, GroupStats>>;
  byMarketCategory: Record<string, Record<Horizon, GroupStats>>;
  consensus: Record<Horizon, GroupStats>;
  nonConsensus: Record<Horizon, GroupStats>;
  unavailableObservations: number;
  resolvedSignals: number;
}

export interface StatusFile {
  generatedAt: number;
  lastRunAt: number | null;
  lastSuccessAt: number | null;
  baselineCompleted: boolean;
  trackedWallets: number;
  scoredWallets: number;
  qualifiedWallets: number;
  totalSignals: number;
  config: {
    minTradeUsd: number;
    minEntryPrice: number;
    maxEntryPrice: number;
    minSignalScore: number;
    minClosedMarkets: number;
    minConsensusWallets: number;
    consensusWindowHours: number;
    walletWeights: Record<string, number>;
    signalWeights: Record<string, number>;
    tiers: { moderate: number; strong: number; veryStrong: number };
  };
}

export interface AppData {
  signals: Signal[];
  wallets: WalletRow[];
  walletDetails: Record<string, WalletDetail>;
  performance: PerformanceSummary | null;
  status: StatusFile | null;
  updatedAt: number | null;
}
