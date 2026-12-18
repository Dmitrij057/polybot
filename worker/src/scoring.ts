import { computeConsensus } from "./consensus.js";
import type { Config, SignalScoreKey, WalletScoreKey } from "./config.js";
import type {
  BookSnapshot,
  ClosedPosition,
  ConsensusResult,
  NormalizedTrade,
  Period,
  PeriodStats,
  ScoreComponent,
  SignalScoreResult,
  SignalTier,
  WalletCategory,
  WalletScore,
} from "./types.js";
import { PERIOD_DAYS, PERIODS } from "./types.js";
import { clamp, linearScale, logScale, median, round, wilsonLowerBound, winsorize } from "./utils/math.js";

/* ------------------------------------------------------------------ */
/* Wallet statistics from closed positions (realized results only)    */
/* ------------------------------------------------------------------ */

export interface MarketResult {
  conditionId: string;
  pnl: number;
  cost: number;
  ts: number | null;
}

export interface WalletStatsResult {
  stats: Record<Period, PeriodStats>;
  stability: number | null;
  positiveMonthsRatio: number | null;
  topMarketShare: number | null;
  monthlyPnl: Array<{ month: string; pnl: number }>;
  medianPositionUsd: number | null;
  lastClosedTs: number | null;
}

/** Aggregates closed positions per market (a market may have positions on several outcomes). */
export function aggregateByMarket(positions: readonly ClosedPosition[]): MarketResult[] {
  const map = new Map<string, MarketResult>();
  for (const p of positions) {
    const prev = map.get(p.conditionId) ?? { conditionId: p.conditionId, pnl: 0, cost: 0, ts: null };
    prev.pnl += p.realizedPnl;
    prev.cost += Math.max(0, p.avgPrice * p.totalBought);
    if (p.timestamp !== null) prev.ts = prev.ts === null ? p.timestamp : Math.max(prev.ts, p.timestamp);
    map.set(p.conditionId, prev);
  }
  return [...map.values()];
}

/** Win rate over decided markets (break-even markets are neither wins nor losses). */
export function computeWinRate(markets: readonly { pnl: number }[]): { wins: number; losses: number; winRate: number | null } {
  let wins = 0;
  let losses = 0;
  for (const m of markets) {
    if (m.pnl > 0.01) wins++;
    else if (m.pnl < -0.01) losses++;
  }
  const decided = wins + losses;
  return { wins, losses, winRate: decided > 0 ? wins / decided : null };
}

export function computeWalletStats(positions: readonly ClosedPosition[], nowSec: number, truncated: boolean): WalletStatsResult {
  const markets = aggregateByMarket(positions);
  const oldestTs = markets.reduce<number | null>((acc, m) => (m.ts === null ? acc : acc === null ? m.ts : Math.min(acc, m.ts)), null);
  const stats = {} as Record<Period, PeriodStats>;
  for (const period of PERIODS) {
    const days = PERIOD_DAYS[period];
    const start = days === null ? null : nowSec - days * 86400;
    const subset = start === null ? markets : markets.filter((m) => m.ts !== null && m.ts >= start);
    const { wins, losses, winRate } = computeWinRate(subset);
    const realizedPnl = subset.reduce((s, m) => s + m.pnl, 0);
    const costBasis = subset.reduce((s, m) => s + m.cost, 0);
    stats[period] = {
      period,
      closedMarkets: subset.length,
      wins,
      losses,
      winRate,
      realizedPnl: round(realizedPnl, 2),
      costBasis: round(costBasis, 2),
      roi: costBasis > 0 ? realizedPnl / costBasis : null,
      limited: truncated && (start === null || oldestTs === null || oldestTs > start),
    };
  }

  // Monthly realized PnL (UTC months), last 12 months with data.
  const monthly = new Map<string, number>();
  for (const m of markets) {
    if (m.ts === null) continue;
    const d = new Date(m.ts * 1000);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    monthly.set(key, (monthly.get(key) ?? 0) + m.pnl);
  }
  const monthlyPnl = [...monthly.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([month, pnl]) => ({ month, pnl: round(pnl, 2) }));

  // Stability buckets: months when the history spans ≥3 months, otherwise weeks
  // (active traders' recent positions often cover only a few weeks).
  let positiveMonthsRatio: number | null = null;
  if (monthlyPnl.length >= 3) {
    positiveMonthsRatio = monthlyPnl.filter((m) => m.pnl > 0).length / monthlyPnl.length;
  } else {
    const weekly = new Map<number, number>();
    for (const m of markets) if (m.ts !== null) weekly.set(Math.floor(m.ts / 604800), (weekly.get(Math.floor(m.ts / 604800)) ?? 0) + m.pnl);
    if (weekly.size >= 4) positiveMonthsRatio = [...weekly.values()].filter((v) => v > 0).length / weekly.size;
  }
  const positives = markets.filter((m) => m.pnl > 0);
  const positiveSum = positives.reduce((s, m) => s + m.pnl, 0);
  const topMarketShare = positiveSum > 0 ? Math.max(...positives.map((m) => m.pnl)) / positiveSum : null;
  const stability =
    positiveMonthsRatio !== null && topMarketShare !== null ? 0.6 * positiveMonthsRatio + 0.4 * (1 - topMarketShare) : null;

  return {
    stats,
    stability,
    positiveMonthsRatio,
    topMarketShare,
    monthlyPnl,
    medianPositionUsd: median(markets.map((m) => m.cost).filter((c) => c > 0)),
    lastClosedTs: markets.reduce<number | null>((acc, m) => (m.ts === null ? acc : acc === null ? m.ts : Math.max(acc, m.ts)), null),
  };
}

/* ------------------------------------------------------------------ */
/* Wallet score (0..100) + category                                   */
/* ------------------------------------------------------------------ */

export interface WalletScoreInput {
  stats: Record<Period, PeriodStats>;
  stability: number | null;
  topMarketShare: number | null;
  lastActivityTs: number | null;
  /**
   * Lifetime realized PnL from the all-time leaderboard (Data API v2 documents
   * `all` as the realized-only lifetime ledger). Covers history beyond the
   * fetched positions; null when unknown.
   */
  lifetimeRealizedPnl?: number | null;
}

type ScoreCfg = Pick<
  Config,
  | "WALLET_WEIGHTS"
  | "MIN_CLOSED_MARKETS"
  | "PNL_SCALE_LOW"
  | "PNL_SCALE_HIGH"
  | "ROI_SCALE_HIGH"
  | "ELITE_MIN_SCORE"
  | "EXPERT_MIN_SCORE"
  | "PROFESSIONAL_MIN_SCORE"
  | "ELITE_MIN_CLOSED_MULTIPLIER"
>;

function weighted(components: Record<string, ScoreComponent>): { value: number; completeness: number } {
  let total = 0;
  let available = 0;
  let acc = 0;
  for (const c of Object.values(components)) {
    total += c.weight;
    if (c.normalized === null) continue;
    available += c.weight;
    acc += c.weight * c.normalized;
  }
  return { value: available > 0 ? acc / available : 0, completeness: total > 0 ? available / total : 0 };
}

export function scoreWallet(input: WalletScoreInput, cfg: ScoreCfg, nowSec: number): WalletScore {
  const all = input.stats.all;
  const r90 = input.stats["90d"];
  const w = cfg.WALLET_WEIGHTS as Record<WalletScoreKey, number>;
  const decided = all.wins + all.losses;
  const wilson = decided > 0 ? wilsonLowerBound(all.wins, decided) : null;

  let recent: number | null;
  if (r90.closedMarkets === 0) recent = 0; // inactive in the last 90 days is real information
  else {
    const d90 = r90.wins + r90.losses;
    const pnlPart = r90.realizedPnl > 0 ? logScale(r90.realizedPnl, cfg.PNL_SCALE_LOW, cfg.PNL_SCALE_HIGH / 4) : 0;
    const wrPart = d90 > 0 ? linearScale(wilsonLowerBound(r90.wins, d90), 0.3, 0.7) : 0;
    recent = 0.5 * pnlPart + 0.5 * wrPart;
  }

  const daysSinceActive = input.lastActivityTs === null ? null : Math.max(0, (nowSec - input.lastActivityTs) / 86400);

  const lifetime = input.lifetimeRealizedPnl ?? null;
  const pnlValue = lifetime ?? (all.closedMarkets > 0 ? all.realizedPnl : null);
  const components: Record<WalletScoreKey, ScoreComponent> = {
    realizedPnl: {
      value: pnlValue,
      normalized: pnlValue === null ? null : logScale(pnlValue, cfg.PNL_SCALE_LOW, cfg.PNL_SCALE_HIGH),
      weight: w.realizedPnl,
    },
    winRate: {
      value: all.winRate,
      normalized: wilson === null ? null : linearScale(wilson, 0.4, 0.7),
      weight: w.winRate,
    },
    roi: {
      value: all.roi,
      normalized: all.roi === null ? null : linearScale(winsorize(all.roi, -1, cfg.ROI_SCALE_HIGH), 0, cfg.ROI_SCALE_HIGH),
      weight: w.roi,
    },
    closedMarkets: {
      value: all.closedMarkets,
      normalized: clamp(Math.log(all.closedMarkets + 1) / Math.log(301)),
      weight: w.closedMarkets,
    },
    stability: { value: input.stability, normalized: input.stability, weight: w.stability },
    recent90d: { value: r90.closedMarkets > 0 ? r90.realizedPnl : 0, normalized: recent, weight: w.recent90d },
    activity: {
      value: daysSinceActive,
      normalized: daysSinceActive === null ? null : 1 - linearScale(daysSinceActive, 7, 90),
      weight: w.activity,
    },
  };

  const { value, completeness } = weighted(components);
  const sampleConfidence = clamp(all.closedMarkets / Math.max(1, cfg.MIN_CLOSED_MARKETS));
  const score = round(100 * value * (0.6 + 0.4 * completeness) * (0.7 + 0.3 * sampleConfidence), 1);

  const reasons: string[] = [];
  let category: WalletCategory;
  if (all.closedMarkets < cfg.MIN_CLOSED_MARKETS) {
    category = "UNVERIFIED";
    reasons.push(`only ${all.closedMarkets} closed markets (< ${cfg.MIN_CLOSED_MARKETS})`);
  } else if (all.realizedPnl <= 0) {
    category = "UNVERIFIED";
    reasons.push("non-positive realized PnL");
  } else if (lifetime !== null && lifetime <= 0) {
    category = "UNVERIFIED";
    reasons.push("negative lifetime realized PnL on the leaderboard");
  } else if (completeness < 0.6) {
    category = "UNVERIFIED";
    reasons.push("insufficient data");
  } else if (input.topMarketShare !== null && input.topMarketShare > 0.9) {
    category = "UNVERIFIED";
    reasons.push("profit concentrated in a single market");
  } else {
    const eliteOk =
      score >= cfg.ELITE_MIN_SCORE &&
      all.closedMarkets >= cfg.MIN_CLOSED_MARKETS * cfg.ELITE_MIN_CLOSED_MULTIPLIER &&
      wilson !== null &&
      wilson >= 0.5 &&
      input.stability !== null &&
      input.stability >= 0.55 &&
      (input.topMarketShare ?? 1) <= 0.5 &&
      r90.realizedPnl >= 0;
    const concentrated = input.topMarketShare !== null && input.topMarketShare > 0.7;
    if (eliteOk) category = "ELITE";
    else if (score >= cfg.EXPERT_MIN_SCORE && !concentrated) category = "EXPERT";
    else if (score >= cfg.PROFESSIONAL_MIN_SCORE) category = "PROFESSIONAL";
    else category = "UNVERIFIED";
    if (concentrated) reasons.push("profit concentrated in few markets");
  }
  for (const s of Object.values(input.stats)) if (s.limited) { reasons.push("history limited"); break; }

  return { score, category, components, dataCompleteness: round(completeness, 3), reasons };
}

/* ------------------------------------------------------------------ */
/* Signal score (0..100) — quality of an observed trade, NOT a        */
/* probability that the outcome wins.                                  */
/* ------------------------------------------------------------------ */

export interface SignalScoreInput {
  trade: Pick<NormalizedTrade, "usd" | "price" | "side" | "timestamp">;
  walletScore: number;
  walletMedianPositionUsd: number | null;
  book: Pick<BookSnapshot, "midpoint" | "spread" | "liquidityUsd"> | null;
  consensus: Pick<ConsensusResult, "score" | "level"> | null;
}

type SignalCfg = Pick<
  Config,
  | "SIGNAL_WEIGHTS"
  | "MIN_TRADE_USD"
  | "TRADE_SIZE_SCALE_HIGH"
  | "MAX_SPREAD"
  | "LIQUIDITY_SCALE_HIGH"
  | "STORE_SIGNAL_SCORE"
  | "STRONG_SIGNAL_SCORE"
  | "VERY_STRONG_SIGNAL_SCORE"
>;

export function tierFor(score: number, cfg: Pick<Config, "STORE_SIGNAL_SCORE" | "STRONG_SIGNAL_SCORE" | "VERY_STRONG_SIGNAL_SCORE">): SignalTier | null {
  if (score >= cfg.VERY_STRONG_SIGNAL_SCORE) return "VERY_STRONG";
  if (score >= cfg.STRONG_SIGNAL_SCORE) return "STRONG";
  if (score >= cfg.STORE_SIGNAL_SCORE) return "MODERATE";
  return null;
}

export function scoreSignal(input: SignalScoreInput, cfg: SignalCfg, nowSec: number): SignalScoreResult {
  const w = cfg.SIGNAL_WEIGHTS as Record<SignalScoreKey, number>;
  const { trade, book, consensus } = input;
  const ratio = input.walletMedianPositionUsd && input.walletMedianPositionUsd > 0 ? trade.usd / input.walletMedianPositionUsd : null;
  const ageMin = Math.max(0, (nowSec - trade.timestamp) / 60);
  const drift = book?.midpoint !== null && book?.midpoint !== undefined
    ? (trade.side === "BUY" ? book.midpoint - trade.price : trade.price - book.midpoint)
    : null;

  const components: Record<SignalScoreKey, ScoreComponent> = {
    walletQuality: { value: input.walletScore, normalized: clamp(input.walletScore / 100), weight: w.walletQuality },
    tradeSize: { value: trade.usd, normalized: logScale(trade.usd, cfg.MIN_TRADE_USD * 0.5, cfg.TRADE_SIZE_SCALE_HIGH), weight: w.tradeSize },
    relativeSize: {
      value: ratio,
      normalized: ratio === null ? null : clamp(0.5 + Math.log2(ratio) / 4),
      weight: w.relativeSize,
    },
    priceZone: {
      value: trade.price,
      normalized: 1 - clamp((Math.abs(trade.price - 0.5) - 0.2) / 0.25),
      weight: w.priceZone,
    },
    spread: {
      value: book?.spread ?? null,
      normalized: book?.spread === null || book?.spread === undefined ? null : 1 - clamp(book.spread / cfg.MAX_SPREAD),
      weight: w.spread,
    },
    liquidity: {
      value: book?.liquidityUsd ?? null,
      normalized:
        book?.liquidityUsd === null || book?.liquidityUsd === undefined ? null : logScale(book.liquidityUsd, 500, cfg.LIQUIDITY_SCALE_HIGH),
      weight: w.liquidity,
    },
    consensus: {
      value: consensus?.score ?? 0,
      normalized: consensus && consensus.level !== "NONE" ? clamp(consensus.score / 100) : 0,
      weight: w.consensus,
    },
    freshness: { value: ageMin, normalized: 1 - linearScale(ageMin, 15, 360), weight: w.freshness },
    priceDrift: {
      value: drift,
      normalized: drift === null ? null : 1 - clamp((drift - 0.01) / 0.09),
      weight: w.priceDrift,
    },
  };

  const { value, completeness } = weighted(components);
  const score = round(100 * value * (0.75 + 0.25 * completeness), 1);
  return { score, tier: tierFor(score, cfg), components, dataCompleteness: round(completeness, 3) };
}

/* ------------------------------------------------------------------ */
/* Pluggable scoring engine (swap models without touching the engine) */
/* ------------------------------------------------------------------ */

export interface ScoringEngine {
  scoreWallet: typeof scoreWallet;
  scoreSignal: typeof scoreSignal;
  computeConsensus: typeof computeConsensus;
}

export const defaultScoringEngine: ScoringEngine = { scoreWallet, scoreSignal, computeConsensus };
