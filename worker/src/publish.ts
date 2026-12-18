import path from "node:path";
import { DEFAULT_SIGNAL_WEIGHTS, DEFAULT_WALLET_WEIGHTS, type Config } from "./config.js";
import { atomicWriteJson, type DataBundle } from "./storage.js";
import type { Period, WalletProfile } from "./types.js";
import { PERIODS } from "./types.js";

/**
 * Public files consumed by the Mini App. They contain ONLY public market data
 * and derived analytics: no tokens, chat ids, subscriber lists or private settings.
 */

export interface PublicWalletRow {
  rank: number;
  address: string;
  name: string | null;
  profileImage: string | null;
  category: WalletProfile["score"]["category"];
  score: number;
  leaderboardPnl: number | null;
  volume: number | null;
  periods: Record<Period, { realizedPnl: number; winRate: number | null; closedMarkets: number; roi: number | null; limited: boolean }>;
  lastActivityTs: number | null;
  historyTruncated: boolean;
}

export function publicWalletRows(bundle: DataBundle, limit: number): PublicWalletRow[] {
  return Object.values(bundle.wallets.wallets)
    .filter((w) => w.statsUpdatedAt !== null)
    .sort((a, b) => b.score.score - a.score.score)
    .slice(0, limit)
    .map((w, i) => ({
      rank: i + 1,
      address: w.address,
      name: w.name,
      profileImage: w.profileImage,
      category: w.score.category,
      score: w.score.score,
      leaderboardPnl: w.leaderboard.pnl,
      volume: w.leaderboard.volume,
      periods: Object.fromEntries(
        PERIODS.map((p) => [p, { realizedPnl: w.stats[p].realizedPnl, winRate: w.stats[p].winRate, closedMarkets: w.stats[p].closedMarkets, roi: w.stats[p].roi, limited: w.stats[p].limited }]),
      ) as PublicWalletRow["periods"],
      lastActivityTs: w.lastActivityTs,
      historyTruncated: w.historyTruncated,
    }));
}

export async function writePublicData(dir: string, bundle: DataBundle, cfg: Config, nowMs: number): Promise<void> {
  const rows = publicWalletRows(bundle, cfg.PUBLIC_TOP_WALLETS);
  const publicAddresses = new Set(rows.map((r) => r.address));
  const walletDetails = Object.fromEntries(
    Object.values(bundle.wallets.wallets)
      .filter((w) => publicAddresses.has(w.address))
      .map((w) => [w.address, { ...w, statsError: null }]),
  );

  await atomicWriteJson(path.join(dir, "signals.json"), { updatedAt: bundle.signals.updatedAt ?? nowMs, signals: bundle.signals.signals });
  await atomicWriteJson(path.join(dir, "leaderboard.json"), { updatedAt: bundle.wallets.updatedAt ?? nowMs, wallets: rows });
  await atomicWriteJson(path.join(dir, "wallets.json"), { updatedAt: bundle.wallets.updatedAt ?? nowMs, wallets: walletDetails });
  await atomicWriteJson(path.join(dir, "performance.json"), {
    updatedAt: bundle.performance.updatedAt ?? nowMs,
    summary: bundle.performance.summary,
    records: bundle.performance.records.slice(-200),
  });
  await atomicWriteJson(path.join(dir, "status.json"), {
    generatedAt: nowMs,
    lastRunAt: bundle.state.lastRunAt,
    lastSuccessAt: bundle.state.lastSuccessAt,
    baselineCompleted: bundle.state.baselineCompleted,
    trackedWallets: bundle.leaderboard.entries.length,
    scoredWallets: Object.keys(bundle.wallets.wallets).length,
    qualifiedWallets: Object.values(bundle.wallets.wallets).filter((w) => w.score.category !== "UNVERIFIED").length,
    totalSignals: bundle.signals.signals.length,
    config: {
      minTradeUsd: cfg.MIN_TRADE_USD,
      minEntryPrice: cfg.MIN_ENTRY_PRICE,
      maxEntryPrice: cfg.MAX_ENTRY_PRICE,
      minSignalScore: cfg.MIN_SIGNAL_SCORE,
      minClosedMarkets: cfg.MIN_CLOSED_MARKETS,
      minConsensusWallets: cfg.MIN_CONSENSUS_WALLETS,
      consensusWindowHours: cfg.CONSENSUS_WINDOW_HOURS,
      walletWeights: { ...DEFAULT_WALLET_WEIGHTS, ...cfg.WALLET_WEIGHTS },
      signalWeights: { ...DEFAULT_SIGNAL_WEIGHTS, ...cfg.SIGNAL_WEIGHTS },
      tiers: { moderate: cfg.STORE_SIGNAL_SCORE, strong: cfg.STRONG_SIGNAL_SCORE, veryStrong: cfg.VERY_STRONG_SIGNAL_SCORE },
    },
  });
}
