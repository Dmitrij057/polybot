import type { AppData, Signal } from "../types";

/**
 * Read-only summaries of the worker's published data for the overview.
 * Nothing here is estimated or generated: every number is a count, sum or
 * pick over the real signals, leaderboard, status and performance files.
 */
export interface Overview {
  recent: Signal[]; // last 24 hours
  hourly: number[]; // 24 buckets, oldest → newest
  volume24h: number;
  top: Signal | null;
  topIsRecent: boolean;
  consensusCount: number;
  elite: number;
  expert: number;
}

const DAY = 86_400;

export function hasConsensus(s: Signal): boolean {
  return s.consensus !== null && s.consensus.level !== "NONE";
}

export function overview(data: AppData, nowMs = Date.now()): Overview {
  const now = Math.floor(nowMs / 1000);
  const recent = data.signals.filter((s) => now - s.tradeTimestamp <= DAY);
  const hourly = Array.from({ length: 24 }, () => 0);
  for (const s of recent) {
    const hoursAgo = Math.min(23, Math.max(0, Math.floor((now - s.tradeTimestamp) / 3600)));
    hourly[23 - hoursAgo]! += 1;
  }
  const byScore = (a: Signal, b: Signal) => b.score - a.score || b.tradeTimestamp - a.tradeTimestamp;
  const topRecent = [...recent].sort(byScore)[0] ?? null;
  const top = topRecent ?? [...data.signals].sort(byScore)[0] ?? null;
  return {
    recent,
    hourly,
    volume24h: recent.reduce((sum, s) => sum + s.usd, 0),
    top,
    topIsRecent: topRecent !== null,
    consensusCount: data.signals.filter(hasConsensus).length,
    elite: data.wallets.filter((w) => w.category === "ELITE").length,
    expert: data.wallets.filter((w) => w.category === "EXPERT").length,
  };
}
