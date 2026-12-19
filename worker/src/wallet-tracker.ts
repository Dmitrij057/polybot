import type { Config } from "./config.js";
import { HEDGE_SHARE } from "./consensus.js";
import type { MarketDataProvider } from "./polymarket.js";
import { mergeFills } from "./polymarket.js";
import { computeWalletStats, scoreWallet } from "./scoring.js";
import type {
  GlobalBacklogSegment,
  GlobalFeedStats,
  LeaderboardEntry,
  MarketInfo,
  NormalizedTrade,
  WalletProfile,
  WalletsFile,
  WalletTradeSummary,
  WorkerState,
} from "./types.js";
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
  /** Diagnostics of the global feed read (also persisted as state.globalFeedStats). */
  globalStats: GlobalFeedStats;
  errors: string[];
}

/** Rows per /v2/trades page: the API maximum (`limit` must be 0..1000). */
export const GLOBAL_TRADES_PAGE_SIZE = 1000;
/**
 * Unread gaps older than this are given up: their trades would fall out of the
 * 48 h recentTrades window (consensus / hedge history) and are far past the alert age.
 */
export const GLOBAL_BACKLOG_MAX_AGE_SEC = 48 * 3600;
/** At most this many unread gaps are kept; older ones are given up (and reported). */
export const GLOBAL_BACKLOG_MAX_SEGMENTS = 8;

const iso = (ts: number) => new Date(ts * 1000).toISOString();

interface FeedWalk {
  pages: number;
  /** Cursor of the next unread page (null when the walk is finished). */
  cursor: string | null;
  /** Oldest row timestamp read (Infinity when nothing was read). */
  oldest: number;
  /** True when the walk reached `untilTs` or the end of the feed. */
  done: boolean;
  endOfFeed: boolean;
  error: unknown;
}

/**
 * Walks the global large-trade feed from `cursor` (null = newest trade) towards older
 * trades until a row older than `untilTs` is seen, the feed ends, `maxPages` pages were
 * read, or a request fails. On failure `cursor` still names the first unread page.
 */
async function walkGlobalFeed(
  provider: MarketDataProvider,
  minCash: number,
  start: string | null,
  untilTs: number,
  maxPages: number,
  onRows: (rows: readonly NormalizedTrade[]) => void,
): Promise<FeedWalk> {
  const walk: FeedWalk = { pages: 0, cursor: start, oldest: Number.POSITIVE_INFINITY, done: false, endOfFeed: false, error: null };
  while (walk.pages < maxPages) {
    let res: Awaited<ReturnType<MarketDataProvider["recentLargeTrades"]>>;
    try {
      res = await provider.recentLargeTrades(minCash, GLOBAL_TRADES_PAGE_SIZE, walk.cursor);
    } catch (err) {
      walk.error = err;
      return walk;
    }
    walk.pages++;
    onRows(res.rows);
    for (const t of res.rows) walk.oldest = Math.min(walk.oldest, t.timestamp);
    walk.cursor = res.nextCursor;
    if (walk.oldest < untilTs) {
      walk.done = true;
      return walk;
    }
    // has_more / next_cursor is exact: an empty or short page does not end the walk.
    if (!res.nextCursor) {
      walk.done = true;
      walk.endOfFeed = true;
      return walk;
    }
  }
  return walk;
}

const isCursorRejected = (err: unknown) => err instanceof HttpError && err.status === 400;

/**
 * Collects recent trades of tracked wallets from two sources:
 * 1) the global /trades feed filtered by cash size (one cheap request per page);
 * 2) a rotating per-wallet /activity sweep as a safety net for trades the feed missed.
 * Both re-scan an overlap window before the last checkpoint; dedup removes repeats.
 *
 * Completeness of the global feed: the head pass reads from the newest trade back to the
 * previous checkpoint. When the page budget runs out first, the cursor of the next unread
 * page is saved as a backlog segment and later runs resume it with the pages the head
 * pass leaves over, until the gap is closed. A segment is given up (and reported as an
 * error with its time range) only when its cursor is rejected, it ages past the
 * recentTrades window, or too many gaps pile up.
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
  const maxPages = Math.max(1, cfg.GLOBAL_TRADES_MAX_PAGES);
  const horizon = nowSec - GLOBAL_BACKLOG_MAX_AGE_SEC;
  let newestGlobalTs: number | null = null;
  let globalFeedOk = false;
  const silentKeys = new Set<string>();
  const globalKeys = new Set<string>();
  let rowsSeen = 0;
  let trackedRows = 0;
  let oldestRow: number | null = null;
  let lostSegments = 0;

  const take = (rows: readonly NormalizedTrade[], sinceTs: number, silent: boolean) => {
    globalFeedOk = true;
    rowsSeen += rows.length;
    for (const t of rows) {
      newestGlobalTs = Math.max(newestGlobalTs ?? 0, t.timestamp);
      oldestRow = Math.min(oldestRow ?? t.timestamp, t.timestamp);
      if (t.timestamp >= sinceTs && trackedSet.has(t.wallet)) {
        collected.push(t);
        globalKeys.add(t.key);
        trackedRows++;
        if (silent) silentKeys.add(t.key);
      }
    }
  };
  const lose = (seg: Pick<GlobalBacklogSegment, "untilTs" | "readToTs">, why: string) => {
    lostSegments++;
    errors.push(`global trades: gap ${iso(seg.untilTs)} … ${iso(seg.readToTs)} given up (${why}); trades in it may be missed`);
  };

  // 1a) Head pass: newest trades back to the previous checkpoint (keyset walk, newest first).
  const head = await walkGlobalFeed(provider, cfg.MIN_TRADE_USD, null, globalSince, maxPages, (rows) => take(rows, globalSince, false));
  const headNewest: number | null = newestGlobalTs;
  let headStop: GlobalFeedStats["headStop"];
  const backlog: GlobalBacklogSegment[] = [];
  if (head.error !== null) {
    headStop = "error";
    errors.push(`global trades: ${errorMessage(head.error)}`);
    if (head.pages > 0 && Number.isFinite(head.oldest)) {
      // Transient API error mid-pagination: re-read from the old checkpoint next run.
      errors.push(`global trades: feed read only back to ${iso(head.oldest)}, checkpoint kept`);
    }
    newestGlobalTs = null;
  } else if (head.done) {
    headStop = head.endOfFeed ? "end_of_feed" : "reached_checkpoint";
  } else {
    headStop = "page_limit";
    // Page budget exhausted before the checkpoint: the checkpoint advances to the newest
    // trade and the unread rest [globalSince, oldest read] is saved to resume later.
    const readTo = Number.isFinite(head.oldest) ? head.oldest : (headNewest ?? nowSec);
    const seg: GlobalBacklogSegment = { cursor: head.cursor as string, untilTs: globalSince, readToTs: readTo, createdAt: nowSec, silent: baseline };
    if (readTo < horizon) lose(seg, "older than the 48 h trade window");
    else backlog.push({ ...seg, untilTs: Math.max(seg.untilTs, horizon) });
  }

  // 1b) Resume unread gaps saved by earlier runs (newest gap first) with the pages left.
  let budget = maxPages - head.pages;
  let backlogPages = 0;
  let backlogBroken = head.error !== null; // feed down: do not hammer it, keep every gap
  for (const saved of state.checkpoints.globalBacklog) {
    const seg = { ...saved };
    if (seg.readToTs < horizon) {
      lose(seg, "older than the 48 h trade window");
      continue;
    }
    seg.untilTs = Math.max(seg.untilTs, horizon);
    if (backlogBroken || budget <= 0) {
      backlog.push(seg);
      continue;
    }
    const walk = await walkGlobalFeed(provider, cfg.MIN_TRADE_USD, seg.cursor, seg.untilTs, budget, (rows) => {
      // Rows newer than the gap were already covered by the run that saved it.
      take(
        rows.filter((t) => t.timestamp <= seg.readToTs),
        seg.untilTs,
        seg.silent,
      );
    });
    budget -= walk.pages;
    backlogPages += walk.pages;
    if (walk.error !== null) {
      if (isCursorRejected(walk.error)) {
        lose(seg, `cursor rejected: ${errorMessage(walk.error)}`);
      } else {
        backlogBroken = true;
        errors.push(`global trades backlog: ${errorMessage(walk.error)}; gap ${iso(seg.untilTs)} … ${iso(seg.readToTs)} will be resumed next run`);
        backlog.push({ ...seg, cursor: walk.cursor ?? seg.cursor, readToTs: Math.min(seg.readToTs, walk.oldest) });
      }
      continue;
    }
    if (walk.done) continue; // gap closed
    backlog.push({ ...seg, cursor: walk.cursor as string, readToTs: Math.min(seg.readToTs, walk.oldest) });
  }
  // Too many gaps: keep the newest ones (they matter most for alerts and consensus).
  for (const seg of backlog.splice(GLOBAL_BACKLOG_MAX_SEGMENTS)) lose(seg, `more than ${GLOBAL_BACKLOG_MAX_SEGMENTS} unread gaps`);
  state.checkpoints.globalBacklog = backlog;

  const globalStats: GlobalFeedStats = {
    at: nowSec,
    pages: head.pages + backlogPages,
    headPages: head.pages,
    backlogPages,
    rows: rowsSeen,
    trackedRows,
    newestTs: headNewest ?? (rowsSeen > 0 ? newestGlobalTs : null),
    oldestTs: oldestRow,
    sinceTs: globalSince,
    headStop,
    backlogSegments: backlog.length,
    backlogUnreadFromTs: backlog.length > 0 ? Math.min(...backlog.map((s) => s.untilTs)) : null,
    backlogUnreadToTs: backlog.length > 0 ? Math.max(...backlog.map((s) => s.readToTs)) : null,
    lostSegments,
  };
  // Only the head pass may move the checkpoint (backlog rows are older than it anyway).
  if (head.error === null) newestGlobalTs = headNewest;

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

  return { trades: mergeFills(collected), newestGlobalTs, globalFeedOk, silentKeys, globalStats, errors };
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
