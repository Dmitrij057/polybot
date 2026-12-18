import type { Config } from "./config.js";
import { HEDGE_SHARE } from "./consensus.js";
import type { MarketDataProvider } from "./polymarket.js";
import { mergeFills } from "./polymarket.js";
import { computeWalletStats, scoreWallet } from "./scoring.js";
import type { LeaderboardEntry, MarketInfo, NormalizedTrade, WalletProfile, WalletsFile, WalletTradeSummary, WorkerState } from "./types.js";
import { mapLimit } from "./utils/concurrency.js";
import { createLogger, errorMessage } from "./utils/logger.js";

const log = createLogger("wallets");

/* ------------------------------------------------------------------ */
/* Wallet profiles                                                     */
/* ------------------------------------------------------------------ */

export function buildProfile(
  entry: LeaderboardEntry,
  closed: Parameters<typeof computeWalletStats>[0],
  truncated: boolean,
  openPositions: number | null,
  lastActivityTs: number | null,
  cfg: Config,
  nowSec: number,
  recentTrades: NormalizedTrade[] = [],
): WalletProfile {
  const s = computeWalletStats(closed, nowSec, truncated);
  const lastActive = Math.max(lastActivityTs ?? 0, s.lastClosedTs ?? 0) || null;
  const score = scoreWallet(
    { stats: s.stats, stability: s.stability, topMarketShare: s.topMarketShare, lastActivityTs: lastActive, lifetimeRealizedPnl: entry.pnl },
    cfg,
    nowSec,
  );
  return {
    address: entry.wallet,
    name: entry.name,
    profileImage: entry.profileImage,
    leaderboard: { pnl: entry.pnl, volume: entry.volume, pnlRank: entry.pnlRank, volumeRank: entry.volumeRank },
    stats: s.stats,
    stability: s.stability,
    positiveMonthsRatio: s.positiveMonthsRatio,
    topMarketShare: s.topMarketShare,
    monthlyPnl: s.monthlyPnl,
    medianPositionUsd: s.medianPositionUsd,
    openPositions,
    lastActivityTs: lastActive,
    recentTrades: summarizeTrades(recentTrades),
    historyTruncated: truncated,
    score,
    statsUpdatedAt: nowSec * 1000,
    statsError: null,
  };
}

export function summarizeTrades(trades: readonly NormalizedTrade[], limit = 20): WalletTradeSummary[] {
  return [...trades]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, limit)
    .map((t) => ({ ts: t.timestamp, side: t.side, outcome: t.outcome, title: t.title, slug: t.slug, eventSlug: t.eventSlug, price: t.price, usd: Math.round(t.usd * 100) / 100 }));
}

/** Wallets whose statistics are missing or stale, oldest first. */
export function walletsToRefresh(entries: readonly LeaderboardEntry[], file: WalletsFile, cfg: Pick<Config, "WALLET_REFRESH_PER_RUN" | "WALLET_STATS_TTL_HOURS">, nowMs: number): LeaderboardEntry[] {
  const ttl = cfg.WALLET_STATS_TTL_HOURS * 3600_000;
  return entries
    .map((e) => ({ e, updated: file.wallets[e.wallet]?.statsUpdatedAt ?? 0 }))
    .filter(({ updated }) => nowMs - updated > ttl)
    .sort((a, b) => a.updated - b.updated)
    .slice(0, cfg.WALLET_REFRESH_PER_RUN)
    .map(({ e }) => e);
}

export async function refreshWalletProfiles(
  provider: MarketDataProvider,
  entries: readonly LeaderboardEntry[],
  file: WalletsFile,
  cfg: Config,
  nowMs: number,
  limitOverride?: number,
): Promise<{ refreshed: number; failed: number }> {
  const targets = walletsToRefresh(entries, file, { ...cfg, WALLET_REFRESH_PER_RUN: limitOverride ?? cfg.WALLET_REFRESH_PER_RUN }, nowMs);
  const nowSec = Math.floor(nowMs / 1000);
  let refreshed = 0;
  let failed = 0;
  await mapLimit(targets, 4, async (entry) => {
    try {
      const [closed, open, activity] = await Promise.all([
        provider.closedPositions(entry.wallet, cfg.WALLET_HISTORY_MAX_POSITIONS),
        provider.openPositions(entry.wallet).catch(() => null),
        provider.walletActivity(entry.wallet, undefined, 20).catch(() => [] as NormalizedTrade[]),
      ]);
      const lastActivity = activity[0]?.timestamp ?? file.wallets[entry.wallet]?.lastActivityTs ?? null;
      file.wallets[entry.wallet] = buildProfile(entry, closed.positions, closed.truncated, open ? open.length : null, lastActivity, cfg, nowSec, activity);
      refreshed++;
    } catch (err) {
      failed++;
      const prev = file.wallets[entry.wallet];
      if (prev) prev.statsError = errorMessage(err); // keep previous stats
      log.warn(`wallet ${entry.wallet} refresh failed: ${errorMessage(err)}`);
    }
  });
  // Keep leaderboard metadata in sync and drop wallets that left the universe.
  const universe = new Set(entries.map((e) => e.wallet));
  for (const e of entries) {
    const p = file.wallets[e.wallet];
    if (p) {
      p.name = p.name ?? e.name;
      p.leaderboard = { pnl: e.pnl, volume: e.volume, pnlRank: e.pnlRank, volumeRank: e.volumeRank };
    }
  }
  for (const addr of Object.keys(file.wallets)) if (!universe.has(addr)) delete file.wallets[addr];
  if (refreshed > 0) file.updatedAt = nowMs;
  return { refreshed, failed };
}

/* ------------------------------------------------------------------ */
/* Trade collection                                                    */
/* ------------------------------------------------------------------ */

export interface CollectResult {
  trades: NormalizedTrade[];
  newestGlobalTs: number | null;
  /** True when the global feed answered (even with zero rows). */
  globalFeedOk: boolean;
  /**
   * Keys of trades seen for the first time only because a wallet was swept for
   * the first time (e.g. it just entered the universe). They predate the global
   * checkpoint, so they are recorded as history and never alerted.
   */
  silentKeys: Set<string>;
  errors: string[];
}

/**
 * Collects recent trades of tracked wallets from two sources:
 * 1) the global /trades feed filtered by cash size (one cheap request per page);
 * 2) a rotating per-wallet /activity sweep as a safety net for trades the feed missed.
 * Both re-scan an overlap window before the last checkpoint; dedup removes repeats.
 */
export async function collectTrades(
  provider: MarketDataProvider,
  state: WorkerState,
  tracked: readonly string[],
  cfg: Config,
  nowSec: number,
  baseline: boolean,
): Promise<CollectResult> {
  const trackedSet = new Set(tracked);
  const errors: string[] = [];
  const collected: NormalizedTrade[] = [];
  const overlap = cfg.TRADE_LOOKBACK_OVERLAP_SEC;
  const defaultSince = nowSec - Math.max(cfg.CONSENSUS_WINDOW_HOURS * 3600, 2 * 3600);
  const globalSince = baseline || state.checkpoints.globalTradesTs === null ? defaultSince : state.checkpoints.globalTradesTs - overlap;
  let newestGlobalTs: number | null = null;
  let globalFeedOk = false;
  // The checkpoint may only advance when the feed was read back to the previous checkpoint
  // (or past the alert age limit); otherwise trades in the unread gap would be skipped forever.
  let globalComplete = false;
  let oldestSeen = Number.POSITIVE_INFINITY;
  let feedError = false;
  const silentKeys = new Set<string>();
  const globalKeys = new Set<string>();

  // 1) Global large-trade feed (newest first, cursor pagination).
  const pageSize = 500;
  let cursor: string | null = null;
  for (let page = 0; page < cfg.GLOBAL_TRADES_MAX_PAGES; page++) {
    try {
      const res: Awaited<ReturnType<MarketDataProvider["recentLargeTrades"]>> = await provider.recentLargeTrades(cfg.MIN_TRADE_USD, pageSize, cursor);
      globalFeedOk = true;
      const rows = res.rows;
      if (rows.length === 0) {
        globalComplete = true;
        break;
      }
      for (const t of rows) {
        newestGlobalTs = Math.max(newestGlobalTs ?? 0, t.timestamp);
        if (t.timestamp >= globalSince && trackedSet.has(t.wallet)) {
          collected.push(t);
          globalKeys.add(t.key);
        }
      }
      const oldest = Math.min(...rows.map((t) => t.timestamp));
      oldestSeen = Math.min(oldestSeen, oldest);
      cursor = res.nextCursor;
      if (oldest < globalSince || !cursor) {
        globalComplete = true;
        break;
      }
    } catch (err) {
      errors.push(`global trades: ${errorMessage(err)}`);
      feedError = true;
      break;
    }
  }

  if (globalFeedOk && !globalComplete && oldestSeen > nowSec - cfg.MAX_TRADE_AGE_MINUTES * 60) {
    const readBack = new Date(oldestSeen * 1000).toISOString();
    if (feedError) {
      // Transient API error mid-pagination: re-read from the old checkpoint next run.
      errors.push(`global trades: feed read only back to ${readBack}, checkpoint kept`);
      newestGlobalTs = null;
    } else {
      // Page limit: the gap cannot be read on a later run either (the feed restarts from the
      // newest trade), so the checkpoint advances and the gap is reported.
      errors.push(`global trades: page limit reached, trades before ${readBack} may be missed (raise GLOBAL_TRADES_MAX_PAGES or MIN_TRADE_USD)`);
    }
  }

  // 2) Rotating per-wallet activity sweep.
  const sweepCount = baseline ? tracked.length : Math.min(cfg.WALLET_ACTIVITY_SWEEP_PER_RUN, tracked.length);
  const start = tracked.length > 0 ? state.activitySweepCursor % tracked.length : 0;
  const sweep = Array.from({ length: sweepCount }, (_, i) => tracked[(start + i) % tracked.length] as string);
  state.activitySweepCursor = tracked.length > 0 ? (start + sweepCount) % tracked.length : 0;
  await mapLimit(sweep, 4, async (wallet) => {
    const cp = state.checkpoints.walletActivity[wallet];
    const since = baseline || cp === undefined ? defaultSince : cp - overlap;
    try {
      const rows = (await provider.walletActivity(wallet, since, 100)).filter((t) => t.wallet === wallet && t.timestamp >= since);
      collected.push(...rows);
      if (!baseline && cp === undefined) {
        const covered = state.checkpoints.globalTradesTs ?? nowSec;
        for (const t of rows) if (t.timestamp < covered && !globalKeys.has(t.key)) silentKeys.add(t.key);
      }
      state.checkpoints.walletActivity[wallet] = Math.max(cp ?? 0, nowSec);
    } catch (err) {
      errors.push(`activity ${wallet}: ${errorMessage(err)}`);
    }
  });

  return { trades: mergeFills(collected), newestGlobalTs, globalFeedOk, silentKeys, errors };
}

/* ------------------------------------------------------------------ */
/* Deduplication                                                       */
/* ------------------------------------------------------------------ */

/** All identifiers under which a trade may have been processed. */
export function dedupKeys(t: Pick<NormalizedTrade, "key" | "tradeId">): string[] {
  return t.tradeId ? [t.key, `id:${t.tradeId}`] : [t.key];
}

export function isProcessed(state: Pick<WorkerState, "processedTrades">, t: Pick<NormalizedTrade, "key" | "tradeId">): boolean {
  return dedupKeys(t).some((k) => state.processedTrades[k] !== undefined);
}

export function markProcessed(state: Pick<WorkerState, "processedTrades">, t: Pick<NormalizedTrade, "key" | "tradeId">, nowSec: number): void {
  for (const k of dedupKeys(t)) state.processedTrades[k] = nowSec;
}

export function pruneProcessed(state: Pick<WorkerState, "processedTrades">, retentionDays: number, nowSec: number): void {
  const cutoff = nowSec - retentionDays * 86400;
  for (const [k, ts] of Object.entries(state.processedTrades)) if (ts < cutoff) delete state.processedTrades[k];
}

/* ------------------------------------------------------------------ */
/* Filtering                                                           */
/* ------------------------------------------------------------------ */

export type FilterReason =
  | "untracked_wallet"
  | "not_buy"
  | "below_min_usd"
  | "price_out_of_range"
  | "duplicate"
  | "too_old"
  | "market_closed"
  | "missing_context"
  | "wallet_hedged";

/**
 * True when the same wallet also took the opposite side of the same market
 * within the window (bought another outcome, or sold this one) for a
 * meaningful amount. That is hedging / market making, not a directional bet.
 */
export function isHedged(t: NormalizedTrade, recent: readonly NormalizedTrade[], windowSec: number, minShare = HEDGE_SHARE): boolean {
  const same = (x: NormalizedTrade) => (t.outcomeIndex !== null && x.outcomeIndex !== null ? x.outcomeIndex === t.outcomeIndex : x.asset === t.asset);
  let opposite = 0;
  for (const x of recent) {
    if (x.wallet !== t.wallet || x.conditionId !== t.conditionId || x.key === t.key) continue;
    if (Math.abs(x.timestamp - t.timestamp) > windowSec) continue;
    if ((x.side === "BUY" && !same(x)) || (x.side === "SELL" && same(x))) opposite += x.usd;
  }
  return opposite >= t.usd * minShare;
}

export function filterTrade(
  t: NormalizedTrade,
  ctx: { tracked: ReadonlySet<string>; state: Pick<WorkerState, "processedTrades">; market?: MarketInfo | null; nowSec: number },
  cfg: Pick<Config, "MIN_TRADE_USD" | "MIN_ENTRY_PRICE" | "MAX_ENTRY_PRICE" | "MAX_TRADE_AGE_MINUTES">,
): FilterReason | null {
  if (!ctx.tracked.has(t.wallet)) return "untracked_wallet";
  if (isProcessed(ctx.state, t)) return "duplicate";
  if (t.side !== "BUY") return "not_buy";
  if (t.usd < cfg.MIN_TRADE_USD) return "below_min_usd";
  if (t.price < cfg.MIN_ENTRY_PRICE || t.price > cfg.MAX_ENTRY_PRICE) return "price_out_of_range";
  if (ctx.nowSec - t.timestamp > cfg.MAX_TRADE_AGE_MINUTES * 60) return "too_old";
  if (ctx.market !== undefined) {
    if (ctx.market === null) return "missing_context";
    if (ctx.market.closed || ctx.market.acceptingOrders === false) return "market_closed";
  }
  return null;
}
