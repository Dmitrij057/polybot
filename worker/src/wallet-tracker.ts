import type { Config } from "./config.js";
import { HEDGE_SHARE } from "./consensus.js";
import type { MarketDataProvider } from "./polymarket.js";
import { mergeFills } from "./polymarket.js";
import { computeWalletStats, scoreWallet } from "./scoring.js";
import type { GlobalTradesGap, LeaderboardEntry, MarketInfo, NormalizedTrade, WalletProfile, WalletsFile, WalletTradeSummary, WorkerState } from "./types.js";
import { mapLimit } from "./utils/concurrency.js";
import { HttpError } from "./utils/http.js";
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

/** What one run read from the global trade feed (logged every run, see docs/global-trades.md). */
export interface GlobalFeedStats {
  /** Pages requested (head + resumed gaps). */
  pages: number;
  headPages: number;
  backfillPages: number;
  /** Rows received (all wallets) and rows kept (tracked wallets, inside the read window). */
  rows: number;
  trackedRows: number;
  /** Timestamp range of the rows received (epoch s), null when nothing was read. */
  newestTs: number | null;
  oldestTs: number | null;
  /** The head read reached the previous checkpoint (minus overlap). */
  headComplete: boolean;
  /** Why reading stopped: everything read, page budget, time budget or API error. */
  stoppedBy: "complete" | "page_limit" | "time_budget" | "error";
  gapsClosed: number;
  gapsDropped: number;
  /** Gaps left for the next run, with the total unread range. */
  gapsPending: number;
  pendingFromTs: number | null;
  pendingToTs: number | null;
  durationMs: number;
}

export interface CollectResult {
  trades: NormalizedTrade[];
  newestGlobalTs: number | null;
  /** True when the global feed answered (even with zero rows). */
  globalFeedOk: boolean;
  /**
   * Keys of trades that are recorded as history and never alerted: trades seen for the first
   * time only because a wallet was swept for the first time (they predate the global
   * checkpoint), and trades backfilled from a gap opened during baseline.
   */
  silentKeys: Set<string>;
  globalFeed: GlobalFeedStats;
  errors: string[];
}

type SegmentEnd = "complete" | "page_limit" | "time_budget" | "error" | "cursor_rejected";

interface FeedBudget {
  pagesLeft: number;
  deadlineMs: number;
  clock: () => number;
}

/** 4xx other than 408/429 on a resumed cursor: the API will not accept it again (expired / invalid). */
function isCursorRejection(err: unknown): boolean {
  return err instanceof HttpError && err.status !== null && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

const iso = (ts: number | null) => (ts === null ? "-" : new Date(ts * 1000).toISOString());

/**
 * Reads the newest-first feed from `cursor` (null = newest trade) until a row older than
 * `lowerTs`, the end of the feed, or the budget. Returns the cursor to resume from.
 */
async function readFeedSegment(
  provider: MarketDataProvider,
  cfg: Config,
  pageSize: number,
  startCursor: string | null,
  lowerTs: number,
  budget: FeedBudget,
  onRows: (rows: NormalizedTrade[]) => void,
): Promise<{ end: SegmentEnd; cursor: string | null; oldestTs: number | null; pages: number; error: unknown }> {
  let cursor = startCursor;
  let oldestTs: number | null = null;
  let pages = 0;
  while (true) {
    if (budget.pagesLeft <= 0) return { end: "page_limit", cursor, oldestTs, pages, error: null };
    // At least one page per started segment, so the head of the feed is always read.
    if (pages > 0 && budget.clock() >= budget.deadlineMs) return { end: "time_budget", cursor, oldestTs, pages, error: null };
    let res: Awaited<ReturnType<MarketDataProvider["recentLargeTrades"]>>;
    try {
      res = await provider.recentLargeTrades(cfg.MIN_TRADE_USD, pageSize, cursor);
    } catch (err) {
      return { end: cursor !== null && isCursorRejection(err) ? "cursor_rejected" : "error", cursor, oldestTs, pages, error: err };
    }
    budget.pagesLeft--;
    pages++;
    const rows = res.rows;
    if (rows.length === 0) return { end: "complete", cursor: null, oldestTs, pages, error: null };
    onRows(rows);
    const oldest = Math.min(...rows.map((t) => t.timestamp));
    oldestTs = oldestTs === null ? oldest : Math.min(oldestTs, oldest);
    cursor = res.nextCursor;
    if (oldest < lowerTs || !cursor) return { end: "complete", cursor: null, oldestTs, pages, error: null };
  }
}

/**
 * Collects recent trades of tracked wallets from two sources:
 * 1) the global /trades feed filtered by cash size (one cheap request per page);
 * 2) a rotating per-wallet /activity sweep as a safety net for trades the feed missed.
 * Both re-scan an overlap window before the last checkpoint; dedup removes repeats.
 *
 * The feed only pages newest → oldest and ignores time filters, so when a run cannot read
 * back to the previous checkpoint within its page/time budget, the unread stretch is saved
 * as a gap with its keyset cursor and resumed by later runs until it is closed.
 */
export async function collectTrades(
  provider: MarketDataProvider,
  state: WorkerState,
  tracked: readonly string[],
  cfg: Config,
  nowSec: number,
  baseline: boolean,
  clock: () => number = Date.now,
): Promise<CollectResult> {
  const trackedSet = new Set(tracked);
  const errors: string[] = [];
  const collected: NormalizedTrade[] = [];
  const overlap = cfg.TRADE_LOOKBACK_OVERLAP_SEC;
  const defaultSince = nowSec - Math.max(cfg.CONSENSUS_WINDOW_HOURS * 3600, 2 * 3600);
  const horizonTs = nowSec - cfg.GLOBAL_TRADES_BACKFILL_MAX_HOURS * 3600;
  const checkpointSince = baseline || state.checkpoints.globalTradesTs === null ? defaultSince : state.checkpoints.globalTradesTs - overlap;
  // Nothing older than the backfill horizon is read (e.g. after a multi-day Actions outage).
  const globalSince = Math.max(checkpointSince, horizonTs);
  let newestGlobalTs: number | null = null;
  let globalFeedOk = false;
  const silentKeys = new Set<string>();
  const globalKeys = new Set<string>();
  const startedMs = clock();
  const budget: FeedBudget = {
    pagesLeft: Math.max(1, cfg.GLOBAL_TRADES_MAX_PAGES),
    deadlineMs: startedMs + cfg.GLOBAL_TRADES_TIME_BUDGET_SEC * 1000,
    clock,
  };
  const pageSize = Math.min(1000, Math.max(1, cfg.GLOBAL_TRADES_PAGE_SIZE));
  const stats: GlobalFeedStats = {
    pages: 0,
    headPages: 0,
    backfillPages: 0,
    rows: 0,
    trackedRows: 0,
    newestTs: null,
    oldestTs: null,
    headComplete: false,
    stoppedBy: "complete",
    gapsClosed: 0,
    gapsDropped: 0,
    gapsPending: 0,
    pendingFromTs: null,
    pendingToTs: null,
    durationMs: 0,
  };
  const keep = (rows: NormalizedTrade[], lowerTs: number, silent: boolean, head: boolean) => {
    stats.rows += rows.length;
    for (const t of rows) {
      stats.newestTs = Math.max(stats.newestTs ?? t.timestamp, t.timestamp);
      stats.oldestTs = Math.min(stats.oldestTs ?? t.timestamp, t.timestamp);
      if (head) newestGlobalTs = Math.max(newestGlobalTs ?? 0, t.timestamp);
      if (t.timestamp >= lowerTs && trackedSet.has(t.wallet)) {
        collected.push(t);
        globalKeys.add(t.key);
        stats.trackedRows++;
        if (silent) silentKeys.add(t.key);
      }
    }
  };
  const dropGap = (g: GlobalTradesGap, why: string) => {
    stats.gapsDropped++;
    errors.push(`global trades: unread gap ${iso(g.lowerTs)}..${iso(g.upperTs)} dropped (${why}); trades in it may be missed`);
  };

  // Gaps saved by earlier runs; parts older than the horizon can no longer matter.
  const gaps: GlobalTradesGap[] = [];
  for (const g of baseline ? [] : state.checkpoints.globalTradesGaps) {
    if (g.upperTs < horizonTs) dropGap(g, `older than ${cfg.GLOBAL_TRADES_BACKFILL_MAX_HOURS}h`);
    else gaps.push({ ...g, lowerTs: Math.max(g.lowerTs, horizonTs) });
  }

  // 1a) Head of the feed: newest trades back to the previous checkpoint (minus overlap).
  let headGap: GlobalTradesGap | null = null;
  const head = await readFeedSegment(provider, cfg, pageSize, null, globalSince, budget, (rows) => keep(rows, globalSince, baseline, true));
  stats.headPages = head.pages;
  if (head.pages > 0) globalFeedOk = true;
  if (head.end === "complete") {
    stats.headComplete = true;
  } else if (head.pages === 0) {
    // The feed did not answer at all: keep the checkpoint, the next run re-reads from it.
    errors.push(`global trades: ${errorMessage(head.error)}`);
    stats.stoppedBy = "error";
  } else if (head.cursor !== null && head.oldestTs !== null) {
    // Budget or transient error mid-pagination: the checkpoint advances and the unread
    // stretch below the oldest row read becomes a gap resumed from its cursor.
    const gap: GlobalTradesGap = { cursor: head.cursor, upperTs: head.oldestTs, lowerTs: globalSince, createdAt: nowSec, failures: 0, silent: baseline };
    if (head.end === "cursor_rejected") {
      // A cursor the API minted moments ago and now refuses cannot be resumed later either.
      dropGap(gap, `cursor rejected: ${errorMessage(head.error)}`);
    } else {
      if (head.end === "error") errors.push(`global trades: ${errorMessage(head.error)} (unread part saved for the next run)`);
      headGap = gap;
      gaps.unshift(headGap);
    }
  }

  // 1b) Resume saved gaps, newest first, with the remaining budget.
  const pending: GlobalTradesGap[] = [];
  for (const g of gaps) {
    if (stats.stoppedBy === "error" || budget.pagesLeft <= 0 || clock() >= budget.deadlineMs) {
      pending.push(g);
      continue;
    }
    if (g === headGap) {
      // Opened just now (budget exhausted or the API failed at this cursor): resume next run.
      pending.push(g);
      continue;
    }
    const seg = await readFeedSegment(provider, cfg, pageSize, g.cursor, g.lowerTs, budget, (rows) => keep(rows, g.lowerTs, g.silent, false));
    stats.backfillPages += seg.pages;
    if (seg.pages > 0) globalFeedOk = true;
    if (seg.end === "complete") {
      stats.gapsClosed++;
    } else if (seg.end === "cursor_rejected") {
      dropGap(g, `cursor rejected: ${errorMessage(seg.error)}`);
    } else if (seg.end === "error") {
      const failures = g.failures + 1;
      if (failures >= 3) dropGap(g, `${failures} failed attempts: ${errorMessage(seg.error)}`);
      else {
        errors.push(`global trades: resuming gap failed (${errorMessage(seg.error)}), retried next run`);
        pending.push({ ...g, cursor: seg.cursor ?? g.cursor, upperTs: seg.oldestTs ?? g.upperTs, failures });
      }
    } else {
      pending.push({ ...g, cursor: seg.cursor ?? g.cursor, upperTs: seg.oldestTs ?? g.upperTs, failures: 0 });
    }
  }
  while (pending.length > Math.max(1, cfg.GLOBAL_TRADES_MAX_GAPS)) dropGap(pending.pop() as GlobalTradesGap, `more than ${cfg.GLOBAL_TRADES_MAX_GAPS} unread gaps`);
  // A failed head read changes nothing: the saved gaps are kept as they were.
  state.checkpoints.globalTradesGaps = pending;

  stats.pages = stats.headPages + stats.backfillPages;
  stats.gapsPending = pending.length;
  stats.pendingFromTs = pending.length > 0 ? Math.min(...pending.map((g) => g.lowerTs)) : null;
  stats.pendingToTs = pending.length > 0 ? Math.max(...pending.map((g) => g.upperTs)) : null;
  if (stats.stoppedBy !== "error" && pending.length > 0) stats.stoppedBy = budget.pagesLeft <= 0 ? "page_limit" : clock() >= budget.deadlineMs ? "time_budget" : "error";
  stats.durationMs = clock() - startedMs;
  const summary =
    `global trades: ${stats.pages} pages (head ${stats.headPages}, backfill ${stats.backfillPages}), ` +
    `${stats.rows} rows, ${stats.trackedRows} tracked, range ${iso(stats.oldestTs)}..${iso(stats.newestTs)}, ` +
    `head ${stats.headComplete ? "complete" : "incomplete"}, gaps closed ${stats.gapsClosed}, dropped ${stats.gapsDropped}, ` +
    (pending.length > 0
      ? `INCOMPLETE: ${pending.length} gap(s) ${iso(stats.pendingFromTs)}..${iso(stats.pendingToTs)} pending (${stats.stoppedBy}), resumed next run`
      : "complete") +
    `, ${stats.durationMs}ms`;
  if (pending.length > 0 || stats.gapsDropped > 0) log.warn(summary);
  else log.info(summary);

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

  return { trades: mergeFills(collected), newestGlobalTs, globalFeedOk, silentKeys, globalFeed: stats, errors };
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
