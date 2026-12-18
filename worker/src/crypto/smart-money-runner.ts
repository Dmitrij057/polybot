import { mapLimit } from "../utils/concurrency.js";
import { errorMessage } from "../utils/logger.js";
import type { CryptoConfig } from "./config.js";
import { parseFundingPayments, parseLedger, tradingPerformance, walletRole } from "./forecast/ext/smartmoney.js";
import { computeTraderStats, detectPatterns, diffPositions, positionOpenedAt, qualify } from "./smart-money.js";
import type { HyperliquidClient } from "./sources/hyperliquid.js";
import type { CryptoState, CryptoWalletsFile, PerpFill, PositionEvent, WalletRecord, WatchedWallet } from "./types.js";

export interface SmartMoneyRunReport {
  wallets: number;
  positionsRefreshed: number;
  statsRefreshed: number;
  events: number;
  errors: string[];
}

function emptyRecord(w: WatchedWallet): WalletRecord {
  return {
    address: w.address,
    label: w.label,
    group: w.group,
    note: w.note,
    stats: null,
    statsUpdatedAt: null,
    qualification: { status: "NO_DATA", score: 0, checks: [], components: {} },
    account: null,
    accountUpdatedAt: null,
    openedAt: {},
    patterns: [],
    patternsUpdatedAt: null,
    error: null,
  };
}

/**
 * One pass over the watchlist:
 *  1. positions of every wallet (cheap, every run) → position change events;
 *  2. full history stats for a few wallets per run (round robin, TTL);
 *  3. recent fills for wallets whose positions changed → opening time + repeated actions.
 * Wallets removed from the watchlist are dropped from the file; their events stay in history.
 */
export async function refreshSmartMoney(
  client: HyperliquidClient,
  watchlist: readonly WatchedWallet[],
  file: CryptoWalletsFile,
  state: CryptoState,
  nowMs: number,
  cfg: CryptoConfig,
  deadline: number,
): Promise<SmartMoneyRunReport> {
  const report: SmartMoneyRunReport = { wallets: watchlist.length, positionsRefreshed: 0, statsRefreshed: 0, events: 0, errors: [] };
  const records: Record<string, WalletRecord> = {};
  for (const w of watchlist) records[w.address] = { ...(file.wallets[w.address] ?? emptyRecord(w)), label: w.label, group: w.group, note: w.note };

  const newEvents: PositionEvent[] = [];
  const changed = new Set<string>();

  // 1. Positions.
  await mapLimit(Object.values(records), 3, async (rec) => {
    if (Date.now() > deadline) return;
    try {
      const snap = await client.clearinghouseState(rec.address);
      const events = diffPositions(rec.address, rec.account, snap, nowMs, cfg.SM_POSITION_CHANGE_MIN);
      if (events.length) {
        newEvents.push(...events);
        changed.add(rec.address);
      }
      // Coins without a known opening time also need fills.
      if (snap.positions.some((p) => !(p.coin in rec.openedAt))) changed.add(rec.address);
      rec.account = snap;
      rec.accountUpdatedAt = nowMs;
      rec.error = null;
      report.positionsRefreshed++;
    } catch (err) {
      rec.error = errorMessage(err).slice(0, 200);
      report.errors.push(`positions ${rec.address}: ${rec.error}`);
    }
  });

  // 2. Stats (round robin over stale wallets).
  const ttl = cfg.SM_STATS_TTL_HOURS * 3_600_000;
  const addrs = Object.keys(records).sort();
  const stale = addrs.filter((a) => {
    const r = records[a] as WalletRecord;
    return r.statsUpdatedAt === null || nowMs - r.statsUpdatedAt > ttl;
  });
  const start = stale.length ? state.statsCursor % stale.length : 0;
  const batch = [...stale.slice(start), ...stale.slice(0, start)].slice(0, cfg.SM_STATS_PER_RUN);
  state.statsCursor = stale.length ? (start + batch.length) % stale.length : 0;
  const fillCache = new Map<string, PerpFill[]>();
  for (const addr of batch) {
    if (Date.now() > deadline) break;
    const rec = records[addr] as WalletRecord;
    try {
      const since = nowMs - cfg.SM_FILL_LOOKBACK_DAYS * 86_400_000;
      const [{ fills, truncated }, portfolio, ledgerRaw, fundingRaw] = await Promise.all([
        client.fillsSince(addr, since, cfg.SM_FILL_MAX_PAGES),
        client.portfolio(addr),
        client.ledgerUpdates(addr, since).catch(() => null),
        client.fundingPayments(addr, since).catch(() => null),
      ]);
      rec.stats = computeTraderStats(fills, truncated, portfolio, rec.account, nowMs, cfg.SM_FILL_LOOKBACK_DAYS);
      rec.statsUpdatedAt = nowMs;
      // Trading-only performance needs both funding and ledger flows; otherwise it stays unknown.
      if (ledgerRaw && fundingRaw) {
        const p = tradingPerformance(fills, parseFundingPayments(fundingRaw), parseLedger(ledgerRaw, addr), rec.account, nowMs);
        rec.performance = {
          realizedPnl: p.realizedPnl,
          fees: p.fees,
          funding: p.funding,
          unrealizedPnl: p.unrealizedPnl,
          netTradingPnl: p.netTradingPnl,
          deposits: p.deposits,
          withdrawals: p.withdrawals,
          tradingDrawdown: p.tradingDrawdown,
        };
      }
      const role = walletRole(fills);
      rec.role = { role: role.role, reasons: role.reasons };
      rec.qualification = qualify(rec.stats, cfg, { performance: rec.performance ?? null, role: rec.role });
      fillCache.set(addr, fills);
      report.statsRefreshed++;
    } catch (err) {
      rec.error = errorMessage(err).slice(0, 200);
      report.errors.push(`stats ${addr}: ${rec.error}`);
    }
  }

  // 3. Opening times + repeated actions for wallets with changes (or fresh stats).
  for (const addr of new Set([...changed, ...fillCache.keys()])) {
    if (Date.now() > deadline) break;
    const rec = records[addr] as WalletRecord;
    try {
      let fills = fillCache.get(addr);
      if (!fills) fills = (await client.fillsSince(addr, nowMs - 14 * 86_400_000, 1)).fills;
      const opened: Record<string, number | null> = {};
      for (const p of rec.account?.positions ?? []) opened[p.coin] = positionOpenedAt(fills, p.coin, p.size) ?? rec.openedAt[p.coin] ?? null;
      rec.openedAt = opened;
      rec.patterns = detectPatterns(fills, nowMs, cfg.SM_PATTERN_WINDOW_HOURS, cfg.SM_PATTERN_MIN_ORDERS);
      rec.patternsUpdatedAt = nowMs;
    } catch (err) {
      report.errors.push(`fills ${addr}: ${errorMessage(err).slice(0, 200)}`);
    }
  }

  // Re-qualify everyone (config may have changed) without refetching.
  for (const rec of Object.values(records)) if (rec.stats) rec.qualification = qualify(rec.stats, cfg, { performance: rec.performance ?? null, role: rec.role ?? null });

  file.wallets = records;
  file.events = [...newEvents, ...file.events].slice(0, cfg.SM_MAX_EVENTS);
  file.updatedAt = nowMs;
  report.events = newEvents.length;
  return report;
}
