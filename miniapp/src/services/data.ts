import type { AppData, PerformanceSummary, Signal, StatusFile, WalletDetail, WalletRow } from "../types";

const BASE = `${import.meta.env.BASE_URL}data/`;

async function getJson<T>(name: string): Promise<T | null> {
  try {
    // Cache-busting: GitHub Pages caches for ~10 minutes.
    const res = await fetch(`${BASE}${name}?t=${Math.floor(Date.now() / 60000)}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Loads the public files written by the worker. Missing files degrade to empty data. */
export async function loadAppData(): Promise<AppData> {
  const [signals, leaderboard, wallets, performance, status] = await Promise.all([
    getJson<{ updatedAt: number | null; signals: Signal[] }>("signals.json"),
    getJson<{ updatedAt: number | null; wallets: WalletRow[] }>("leaderboard.json"),
    getJson<{ updatedAt: number | null; wallets: Record<string, WalletDetail> }>("wallets.json"),
    getJson<{ updatedAt: number | null; summary: PerformanceSummary | null }>("performance.json"),
    getJson<StatusFile>("status.json"),
  ]);
  return {
    signals: Array.isArray(signals?.signals) ? signals.signals : [],
    wallets: Array.isArray(leaderboard?.wallets) ? leaderboard.wallets : [],
    walletDetails: wallets?.wallets ?? {},
    performance: performance?.summary ?? null,
    status: status ?? null,
    updatedAt: status?.lastSuccessAt ?? signals?.updatedAt ?? null,
  };
}
