import { createHash } from "node:crypto";
import { alertCategories, type Config } from "./config.js";
import { type computeConsensus, levelRank, type WalletQuality } from "./consensus.js";
import { leaderboardIsStale, refreshLeaderboard } from "./leaderboard.js";
import { awaitingResolution, createPerformanceRecord, summarizePerformance, updatePerformance } from "./performance.js";
import type { MarketDataProvider } from "./polymarket.js";
import { writePublicData } from "./publish.js";
import { defaultScoringEngine, type ScoringEngine } from "./scoring.js";
import { type DataBundle, type DataFileName, loadAll, saveAll, type StorageAdapter } from "./storage.js";
import { t } from "./i18n/index.js";
import { handleCommands, polymarketUrl, type NotificationProvider, type TelegramClient } from "./telegram.js";
import type { BookSnapshot, GlobalFeedStats, MarketInfo, MarketSportsData, NormalizedTrade, Signal, SignalPresentation, WalletProfile, WorkerState } from "./types.js";
import { buildLeagueTable, buildPresentation, buildTeamNames, resolveLeague, TEAM_NAME_LEAGUES } from "./sports.js";
import { mapLimit } from "./utils/concurrency.js";
import { createLogger, errorMessage } from "./utils/logger.js";
import { collectTrades, filterTrade, isHedged, isProcessed, markProcessed, pruneProcessed, refreshWalletProfiles } from "./wallet-tracker.js";

const log = createLogger("engine");
const MARKET_TTL_MS = 30 * 60_000;
const RECENT_TRADES_WINDOW_SEC = 48 * 3600;
const RECENT_TRADES_CAP = 5000;

export interface EngineDeps {
  cfg: Config;
  provider: MarketDataProvider;
  storage: StorageAdapter;
  /** null → notifications disabled (no token configured). */
  notifier: NotificationProvider | null;
  telegram: TelegramClient | null;
  /** Directory of the Mini App public data (null to skip). */
  publicDir: string | null;
  dryRun: boolean;
  /** Write data files (default true). Dry runs are read-only unless --persist is passed. */
  persist?: boolean;
  /** Scoring models (defaults to the built-in deterministic engine). */
  scoring?: ScoringEngine;
  now?: () => number;
}

export interface RunReport {
  baseline: boolean;
  leaderboardRefreshed: boolean;
  walletsRefreshed: number;
  tradesCollected: number;
  newTrades: number;
  candidates: number;
  signalsCreated: number;
  alertsSent: number;
  performanceUpdates: number;
  /** Why new trades did not become candidates (diagnostics). */
  filtered: Record<string, number>;
  errors: string[];
  sources: Record<DataFileName, string>;
  requests?: number;
}

export function signalIdFor(tradeKey: string): string {
  return `sig_${createHash("sha1").update(tradeKey).digest("hex").slice(0, 16)}`;
}

function qualityMap(wallets: Record<string, WalletProfile>): Map<string, WalletQuality> {
  const map = new Map<string, WalletQuality>();
  for (const [addr, p] of Object.entries(wallets)) map.set(addr, { score: p.score.score, category: p.score.category, name: p.name });
  return map;
}

function mergeRecentTrades(state: WorkerState, trades: readonly NormalizedTrade[], nowSec: number): void {
  const byKey = new Map(state.recentTrades.map((t) => [t.key, t]));
  for (const t of trades) byKey.set(t.key, t);
  state.recentTrades = [...byKey.values()]
    .filter((t) => t.timestamp >= nowSec - RECENT_TRADES_WINDOW_SEC)
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, RECENT_TRADES_CAP);
}

/** One line per run: pages, rows, time range and whether unread gaps remain. */
function logGlobalFeed(g: GlobalFeedStats): void {
  const ts = (v: number | null) => (v === null ? "-" : new Date(v * 1000).toISOString());
  const line =
    `global trades: ${g.pages} page(s) (head ${g.headPages}, backlog ${g.backlogPages}), ${g.rows} rows, ${g.trackedRows} of tracked wallets, ` +
    `range ${ts(g.oldestTs)} … ${ts(g.newestTs)}, head stop: ${g.headStop}`;
  if (g.backlogSegments === 0 && g.lostSegments === 0 && g.headStop !== "error") {
    log.info(`${line}; collection complete back to ${ts(g.sinceTs)}`);
  } else {
    log.warn(
      `${line}; INCOMPLETE: ${g.backlogSegments} unread gap(s)` +
        (g.backlogSegments > 0 ? ` (${ts(g.backlogUnreadFromTs)} … ${ts(g.backlogUnreadToTs)}), resumed next run` : "") +
        (g.lostSegments > 0 ? `, ${g.lostSegments} gap(s) given up` : ""),
    );
  }
}

/** Fetches market metadata for condition ids, using the persisted cache. Failed ids are simply absent. */
async function ensureMarkets(provider: MarketDataProvider, state: WorkerState, ids: readonly string[], nowMs: number, errors: string[]): Promise<void> {
  const stale = [...new Set(ids)].filter((id) => {
    const m = state.marketCache[id];
    // Open markets and closed ones still awaiting final prices are re-read after the TTL.
    // Entries cached before sports data was parsed (m.sports undefined) are re-read once.
    return !m || m.sports === undefined || ((!m.closed || awaitingResolution(m)) && nowMs - m.fetchedAt > MARKET_TTL_MS);
  });
  if (stale.length === 0) return;
  try {
    const markets = await provider.markets(stale);
    for (const m of markets) state.marketCache[m.conditionId] = m;
  } catch (err) {
    errors.push(`markets: ${errorMessage(err)}`);
  }
}

const SPORTS_LEAGUES_TTL_SEC = 86400;
const SPORTS_TEAMS_TTL_SEC = 7 * 86400;
/** Markets of older signals re-read per run to backfill their presentation. */
const PRESENTATION_BACKFILL_MARKETS = 60;

/** Loads /sports and /teams reference data needed by these markets (cached in state). */
async function refreshSportsRef(provider: MarketDataProvider, state: WorkerState, markets: readonly MarketInfo[], nowSec: number): Promise<void> {
  const ref = state.sportsRef;
  const sports = markets.map((m) => m.sports).filter((sd): sd is MarketSportsData => !!sd);
  if (sports.length === 0) return;
  const unresolved = sports.some((sd) => !resolveLeague(sd, ref.leagues));
  const stale = ref.leaguesFetchedAt === null || nowSec - ref.leaguesFetchedAt > SPORTS_LEAGUES_TTL_SEC;
  if (Object.keys(ref.leagues).length === 0 || (unresolved && stale)) {
    try {
      const rows = await provider.sportsLeagues();
      if (rows.length > 0) ref.leagues = buildLeagueTable(rows);
      ref.leaguesFetchedAt = nowSec;
    } catch (err) {
      log.warn(`sports leagues unavailable: ${errorMessage(err)}`);
    }
  }
  const codes = new Set(sports.map((sd) => resolveLeague(sd, ref.leagues)?.[0]).filter((c): c is string => !!c && TEAM_NAME_LEAGUES.has(c)));
  for (const code of codes) {
    const cached = ref.teams[code];
    if (cached && nowSec - cached.fetchedAt <= SPORTS_TEAMS_TTL_SEC) continue;
    try {
      const rows = await provider.teams(code);
      ref.teams[code] = { fetchedAt: nowSec, names: rows.length > 0 ? buildTeamNames(rows) : (cached?.names ?? {}) };
    } catch (err) {
      log.warn(`teams of ${code} unavailable: ${errorMessage(err)}`);
    }
  }
}

/**
 * Builds (or refreshes) the readable market/outcome presentation of signals from Gamma data.
 * Signals without one get their market re-read (bounded per run), so history is backfilled.
 * A presentation is replaced only when its content changed (no churn in the data files).
 */
async function presentSignals(provider: MarketDataProvider, state: WorkerState, signals: readonly Signal[], nowSec: number, nowMs: number, errors: string[]): Promise<void> {
  const need = [
    ...new Set(
      signals
        .filter((s) => {
          const m = state.marketCache[s.market.conditionId];
          return !s.presentation && (!m || m.sports === undefined);
        })
        .map((s) => s.market.conditionId),
    ),
  ].slice(0, PRESENTATION_BACKFILL_MARKETS);
  if (need.length > 0) await ensureMarkets(provider, state, need, nowMs, errors);
  const markets = [...new Set(signals.map((s) => s.market.conditionId))].map((id) => state.marketCache[id]).filter((m): m is MarketInfo => !!m);
  await refreshSportsRef(provider, state, markets, nowSec);
  const content = (p: SignalPresentation) => JSON.stringify({ ...p, builtAt: 0 });
  for (const s of signals) {
    const p = buildPresentation(s, state.marketCache[s.market.conditionId], state.sportsRef, nowSec);
    if (p && (!s.presentation || content(s.presentation) !== content(p))) s.presentation = p;
  }
}

function buildSignal(
  trade: NormalizedTrade,
  market: MarketInfo,
  wallet: WalletProfile,
  book: BookSnapshot | null,
  consensus: ReturnType<typeof computeConsensus>,
  scored: ReturnType<ScoringEngine["scoreSignal"]>,
  nowMs: number,
): Signal | null {
  if (!scored.tier) return null;
  return {
    id: signalIdFor(trade.key),
    kind: "TRADE",
    createdAt: Math.floor(nowMs / 1000),
    tradeKey: trade.key,
    txHash: trade.txHash,
    wallet: trade.wallet,
    walletName: wallet.name ?? trade.walletName,
    walletCategory: wallet.score.category,
    walletScore: wallet.score.score,
    walletStats: {
      realizedPnl: wallet.stats.all.realizedPnl,
      winRate: wallet.stats.all.winRate,
      closedMarkets: wallet.stats.all.closedMarkets,
      roi: wallet.stats.all.roi,
      leaderboardPnl: wallet.leaderboard.pnl,
    },
    market: {
      conditionId: market.conditionId,
      marketId: market.marketId,
      question: market.question,
      slug: market.slug ?? trade.slug,
      eventSlug: market.eventSlug ?? trade.eventSlug,
      category: market.category,
      endDate: market.endDate,
      url: polymarketUrl({ eventSlug: market.eventSlug ?? trade.eventSlug, slug: market.slug ?? trade.slug, conditionId: market.conditionId }),
    },
    outcome: trade.outcome ?? market.outcomes[trade.outcomeIndex ?? -1] ?? null,
    outcomeIndex: trade.outcomeIndex,
    tokenId: trade.asset,
    side: trade.side,
    entryPrice: trade.price,
    sizeShares: trade.size,
    usd: Math.round(trade.usd * 100) / 100,
    tradeTimestamp: trade.timestamp,
    context: {
      midpoint: book?.midpoint ?? null,
      bestBid: book?.bestBid ?? null,
      bestAsk: book?.bestAsk ?? null,
      spread: book?.spread ?? null,
      liquidityUsd: book?.liquidityUsd ?? null,
    },
    score: scored.score,
    tier: scored.tier,
    components: scored.components,
    consensus: consensus.uniqueWallets >= 1 ? consensus : null,
    relatedTradeKeys: [],
    notified: false,
  };
}

/**
 * Collapses several new signals of the same market direction found in one run
 * into a single consensus alert (strongest trade as primary). Independent
 * signals in other markets are untouched.
 */
export function collapseSignals(signals: Signal[]): Signal[] {
  const groups = new Map<string, Signal[]>();
  const out: Signal[] = [];
  for (const s of signals) {
    const key = s.consensus?.groupKey;
    if (!key || !s.consensus || s.consensus.level === "NONE") {
      out.push(s);
      continue;
    }
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.push(group[0] as Signal);
      continue;
    }
    const sorted = [...group].sort((a, b) => b.score - a.score || b.usd - a.usd);
    const primary = sorted[0] as Signal;
    out.push({ ...primary, kind: "CONSENSUS", relatedTradeKeys: sorted.slice(1).map((s) => s.tradeKey) });
  }
  return out;
}

export async function runOnce(deps: EngineDeps): Promise<RunReport> {
  const { cfg, provider, storage } = deps;
  const scoring = deps.scoring ?? defaultScoringEngine;
  const now = deps.now ?? Date.now;
  const nowMs = now();
  const nowSec = Math.floor(nowMs / 1000);
  const errors: string[] = [];

  const { data, sources } = await loadAll(storage);
  const { state } = data;
  const baseline = !state.baselineCompleted;
  state.lastRunAt = nowMs;
  state.counters.runs++;
  log.info(`run start (baseline=${baseline}, dryRun=${deps.dryRun}, storage=${storage.kind})`);

  // 1. Smart money universe.
  let leaderboardRefreshed = false;
  if (leaderboardIsStale(data.leaderboard, cfg, nowMs)) {
    const res = await refreshLeaderboard(provider, data.leaderboard, cfg, nowMs);
    data.leaderboard = res.file;
    leaderboardRefreshed = res.refreshed;
    if (res.error) errors.push(`leaderboard: ${res.error}`);
    else state.checkpoints.leaderboardAt = nowMs;
  }
  const entries = data.leaderboard.entries;
  const wr = await refreshWalletProfiles(provider, entries, data.wallets, cfg, nowMs, baseline ? cfg.WALLET_REFRESH_PER_RUN * 3 : undefined);
  if (wr.failed > 0) errors.push(`wallet profiles: ${wr.failed} failed`);
  const tracked = entries.map((e) => e.wallet);
  const trackedSet = new Set(tracked);
  const qualities = qualityMap(data.wallets.wallets);

  // 2. Trades.
  const collected = await collectTrades(provider, state, tracked, cfg, nowSec, baseline);
  errors.push(...collected.errors);
  state.globalFeedStats = collected.globalStats;
  logGlobalFeed(collected.globalStats);
  mergeRecentTrades(state, collected.trades, nowSec);
  state.counters.tradesSeen += collected.trades.length;
  for (const t of collected.trades) {
    const p = data.wallets.wallets[t.wallet];
    if (p && (p.lastActivityTs ?? 0) < t.timestamp) p.lastActivityTs = t.timestamp;
  }

  let newTrades = 0;
  let candidates: NormalizedTrade[] = [];
  const filtered: Record<string, number> = {};
  const countReason = (r: string) => {
    filtered[r] = (filtered[r] ?? 0) + 1;
  };
  const allowed = alertCategories(cfg);
  // Trades deferred by an earlier run (market metadata unavailable) stay unprocessed in
  // recentTrades; re-evaluate them even if they have left the API overlap window.
  const collectedKeys = new Set(collected.trades.map((t) => t.key));
  const deferred = baseline ? [] : state.recentTrades.filter((t) => !collectedKeys.has(t.key) && trackedSet.has(t.wallet) && !isProcessed(state, t));
  for (const t of [...collected.trades, ...deferred]) {
    const reason = filterTrade(t, { tracked: trackedSet, state, nowSec }, cfg);
    if (reason === "duplicate") continue;
    newTrades++;
    const wallet = data.wallets.wallets[t.wallet];
    if (baseline || reason !== null || !wallet || !allowed.has(wallet.score.category) || collected.silentKeys.has(t.key)) {
      countReason(baseline ? "baseline" : (reason ?? (!wallet ? "wallet_not_scored_yet" : collected.silentKeys.has(t.key) ? "history_of_new_wallet" : `wallet_${wallet.score.category.toLowerCase()}`)));
      // Baseline: history is recorded but never alerted. Non-qualifying trades are done.
      markProcessed(state, t, nowSec);
      continue;
    }
    candidates.push(t);
  }

  // 3. Market context + scoring for candidates.
  await ensureMarkets(provider, state, candidates.map((t) => t.conditionId), nowMs, errors);
  const books = new Map<string, BookSnapshot | null>();
  await mapLimit([...new Set(candidates.map((t) => t.asset))], 4, async (token) => {
    try {
      books.set(token, await provider.book(token));
    } catch (err) {
      errors.push(`book ${token}: ${errorMessage(err)}`);
      books.set(token, null);
    }
  });

  const fresh: Signal[] = [];
  const scoredCandidates = candidates;
  candidates = [];
  for (const t of scoredCandidates) {
    const market = state.marketCache[t.conditionId];
    const reason = filterTrade(t, { tracked: trackedSet, state, nowSec, market: market ?? null }, cfg);
    if (reason === "missing_context" && nowSec - t.timestamp < cfg.MAX_TRADE_AGE_MINUTES * 60) {
      // Market metadata unavailable (API error): retry on the next run instead of losing the trade.
      continue;
    }
    markProcessed(state, t, nowSec);
    if (reason !== null || !market) {
      countReason(reason ?? "missing_context");
      continue;
    }
    if (isHedged(t, state.recentTrades, cfg.CONSENSUS_WINDOW_HOURS * 3600)) {
      countReason("wallet_hedged");
      continue;
    }
    candidates.push(t);
    const wallet = data.wallets.wallets[t.wallet] as WalletProfile;
    const consensus = scoring.computeConsensus(t, state.recentTrades, qualities, cfg, nowSec);
    const book = books.get(t.asset) ?? null;
    const scored = scoring.scoreSignal(
      { trade: t, walletScore: wallet.score.score, walletMedianPositionUsd: wallet.medianPositionUsd, book, consensus },
      cfg,
      nowSec,
    );
    const signal = buildSignal(t, market, wallet, book, consensus, scored, nowMs);
    if (signal) fresh.push(signal);
    else countReason("score_below_store_threshold");
  }

  // 4. Collapse same-market bursts into consensus alerts and decide notifications.
  const signals = collapseSignals(fresh).sort((a, b) => b.score - a.score);
  for (const s of signals) {
    const c = s.consensus;
    if (c && c.level !== "NONE") {
      // A consensus alert only when the level is new or higher than the last one sent for
      // this market direction; otherwise it is an ordinary trade alert (with per-wallet dedup).
      const prev = state.consensusAlerts[c.groupKey];
      s.kind = !prev || levelRank(c.level) > levelRank(prev.level) ? "CONSENSUS" : "TRADE";
    }
  }

  // Readable sport / league / outcome for new and stored signals (shared by Telegram and the Mini App).
  const newIds = new Set(signals.map((s) => s.id));
  await presentSignals(provider, state, [...signals, ...data.signals.signals.filter((s) => !newIds.has(s.id))], nowSec, nowMs, errors);

  let alertsSent = 0;
  const dmTargets = new Set([
    ...cfg.TELEGRAM_DM_CHAT_IDS.split(",").map((s) => s.trim()).filter(Boolean),
    ...(cfg.ALLOW_SUBSCRIBERS_IN_STORAGE ? state.telegram.subscribers : []),
  ]);
  deps.notifier?.setDmRecipients?.([...dmTargets]);
  // Alerts that could not be delivered earlier (Telegram error, per-run cap) are retried
  // while the underlying trade is still fresh.
  const retry = data.signals.signals.filter(
    (s) => !newIds.has(s.id) && !s.notified && s.score >= cfg.MIN_SIGNAL_SCORE && state.sentSignals[s.id] === undefined && nowSec - s.tradeTimestamp <= cfg.MAX_TRADE_AGE_MINUTES * 60,
  );
  for (const s of [...signals, ...retry].sort((a, b) => b.score - a.score)) {
    if (deps.notifier === null) break;
    if (s.score < cfg.MIN_SIGNAL_SCORE) continue;
    if (alertsSent >= cfg.TELEGRAM_MAX_ALERTS_PER_RUN) break;
    if (state.sentSignals[s.id] !== undefined) continue;
    // A wallet re-buying the same direction does not trigger a new alert within the window.
    const walletGroupKey = `wg:${s.consensus?.groupKey ?? s.market.conditionId}:${s.wallet}`;
    const lastWalletAlert = state.sentSignals[walletGroupKey];
    if (s.kind === "TRADE" && lastWalletAlert !== undefined && nowSec - lastWalletAlert < cfg.CONSENSUS_WINDOW_HOURS * 3600) continue;
    const res = await deps.notifier.sendSignal(s);
    if (res.delivered > 0) {
      s.notified = true;
      state.sentSignals[s.id] = nowSec;
      state.sentSignals[walletGroupKey] = nowSec;
      if (s.consensus && s.consensus.level !== "NONE") state.consensusAlerts[s.consensus.groupKey] = { level: s.consensus.level, at: nowSec };
      alertsSent++;
    } else {
      errors.push(`notification for ${s.id} failed`);
    }
  }
  const persist = deps.persist ?? !deps.dryRun;
  if (alertsSent > 0 && persist) {
    // Persist dedup state right after sending so a later crash cannot cause re-sends.
    await storage.save("state", state).catch((err: unknown) => errors.push(`state checkpoint: ${errorMessage(err)}`));
  }
  state.counters.alertsSent += alertsSent;
  state.counters.signalsCreated += signals.length;

  // 5. Persist signals + performance snapshots.
  data.signals.signals = [...signals, ...data.signals.signals.filter((s) => !signals.some((n) => n.id === s.id))]
    .sort((a, b) => b.createdAt - a.createdAt || b.score - a.score)
    .slice(0, cfg.MAX_SIGNALS);
  if (signals.length > 0) data.signals.updatedAt = nowMs;
  const known = new Set(data.performance.records.map((r) => r.signalId));
  for (const s of signals) if (!known.has(s.id)) data.performance.records.push(createPerformanceRecord(s));
  data.performance.records = data.performance.records.slice(-cfg.MAX_PERFORMANCE_RECORDS);

  // 6. Performance tracking.
  let performanceUpdates = 0;
  try {
    const openIds = data.performance.records.filter((r) => r.status === "OPEN").map((r) => r.conditionId);
    await ensureMarkets(provider, state, [...new Set(openIds)].slice(0, 200), nowMs, errors);
    performanceUpdates = await updatePerformance(data.performance.records, { provider, getMarket: (id) => state.marketCache[id] }, nowSec);
    data.performance.summary = summarizePerformance(data.performance.records);
    data.performance.updatedAt = nowMs;
  } catch (err) {
    errors.push(`performance: ${errorMessage(err)}`);
  }

  // 7. Telegram commands (skipped in dry-run so updates are not consumed).
  if (deps.telegram && deps.notifier && !deps.dryRun) {
    try {
      const qualified = Object.values(data.wallets.wallets).filter((w) => w.score.category !== "UNVERIFIED").length;
      await handleCommands(
        deps.telegram,
        deps.notifier,
        state,
        {
          trackedWallets: tracked.length,
          qualifiedWallets: qualified,
          signals24h: data.signals.signals.filter((s) => s.createdAt >= nowSec - 86400).length,
          lastSuccessAt: state.lastSuccessAt,
          baselineCompleted: state.baselineCompleted || baseline,
        },
        { miniAppUrl: cfg.MINIAPP_URL, allowSubscribers: cfg.ALLOW_SUBSCRIBERS_IN_STORAGE },
      );
    } catch (err) {
      errors.push(`telegram commands: ${errorMessage(err)}`);
    }
  }

  // 8. Checkpoints + housekeeping.
  if (collected.newestGlobalTs !== null) {
    state.checkpoints.globalTradesTs = Math.max(state.checkpoints.globalTradesTs ?? 0, collected.newestGlobalTs);
  }
  if (baseline) {
    // Baseline is complete only when the universe and the trade feed were actually loaded;
    // otherwise the next run must repeat it (never alert history after an outage).
    if (entries.length > 0 && collected.globalFeedOk) {
      state.baselineCompleted = true;
      state.baselineAt = nowMs;
      log.info(`baseline complete: ${newTrades} historical trades recorded, no alerts sent`);
    } else {
      log.warn("baseline incomplete (API data unavailable); it will be retried on the next run");
    }
  }
  pruneProcessed(state, cfg.PROCESSED_TRADES_RETENTION_DAYS, nowSec);
  for (const [k, ts] of Object.entries(state.sentSignals)) if (ts < nowSec - cfg.PROCESSED_TRADES_RETENTION_DAYS * 86400) delete state.sentSignals[k];
  for (const [k, v] of Object.entries(state.consensusAlerts)) if (v.at < nowSec - cfg.CONSENSUS_WINDOW_HOURS * 3600) delete state.consensusAlerts[k];
  const referenced = new Set([...data.performance.records.filter((r) => r.status === "OPEN").map((r) => r.conditionId), ...state.recentTrades.map((t) => t.conditionId)]);
  for (const [id, m] of Object.entries(state.marketCache)) if (!referenced.has(id) && nowMs - m.fetchedAt > 2 * 86400_000) delete state.marketCache[id];
  for (const e of errors) state.errors.push({ at: nowMs, scope: e.split(":")[0] ?? "run", message: e.slice(0, 300) });
  state.errors = state.errors.slice(-20);
  if (errors.length === 0 || collected.trades.length > 0 || collected.newestGlobalTs !== null) state.lastSuccessAt = nowMs;

  // Admin alert on errors (at most every 6 hours).
  if (errors.length > 0 && deps.notifier && cfg.TELEGRAM_ADMIN_CHAT_ID && !deps.dryRun) {
    const last = state.telegram.adminAlertAt ?? 0;
    if (nowMs - last > 6 * 3600_000) {
      const ok = await deps.notifier.sendText(cfg.TELEGRAM_ADMIN_CHAT_ID, `${t.admin.errorsTitle}\n${errors.slice(0, 8).map((e) => `• ${e.replace(/[<>&]/g, "")}`).join("\n")}`);
      if (ok) state.telegram.adminAlertAt = nowMs;
    }
  }

  const bundle: DataBundle = data;
  if (persist) {
    await saveAll(storage, bundle);
    if (deps.publicDir) await writePublicData(deps.publicDir, bundle, cfg, nowMs);
  } else {
    log.info("dry run: data files were not modified (pass --persist to write them)");
  }

  const report: RunReport = {
    baseline,
    leaderboardRefreshed,
    walletsRefreshed: wr.refreshed,
    tradesCollected: collected.trades.length,
    newTrades,
    candidates: candidates.length,
    signalsCreated: signals.length,
    alertsSent,
    performanceUpdates,
    filtered,
    errors,
    sources,
  };
  log.info("run complete", { ...report, sources: undefined, errors: errors.length });
  return report;
}
