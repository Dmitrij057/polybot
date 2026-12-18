import type { Config } from "./config.js";
import type { LeaderboardOrder, LeaderboardPeriod, LeaderboardRow, MarketDataProvider } from "./polymarket.js";
import type { LeaderboardEntry, LeaderboardFile } from "./types.js";
import { createLogger, errorMessage } from "./utils/logger.js";

const log = createLogger("leaderboard");
type Row = LeaderboardRow;

/** Reads `count` rows of one board, following v2 cursors (max 1000 rows per page). */
async function fetchRanking(
  provider: MarketDataProvider,
  orderBy: LeaderboardOrder,
  period: LeaderboardPeriod,
  count: number,
): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<MarketDataProvider["leaderboardPage"]>> = await provider.leaderboardPage(orderBy, period, Math.min(1000, count), cursor);
    rows.push(...page.rows);
    cursor = page.rows.length > 0 ? page.nextCursor : null;
  } while (cursor && rows.length < count);
  return rows.slice(0, count);
}

/**
 * Merges leaderboard rankings (all-time realized PNL, all-time VOLUME, monthly PNL) into a
 * deduplicated wallet universe. Wallets are keyed by normalized proxy address.
 */
export function mergeLeaderboards(
  rankings: { pnl: Row[]; volume: Row[]; monthlyPnl: Row[] },
  limit: number,
): LeaderboardEntry[] {
  const map = new Map<string, LeaderboardEntry & { best: number }>();
  const upsert = (row: Row, index: number, kind: "pnl" | "volume" | "monthly") => {
    const rank = row.rank ?? index + 1;
    const prev = map.get(row.wallet);
    const entry =
      prev ??
      ({
        wallet: row.wallet,
        name: row.name,
        profileImage: row.profileImage,
        pnl: null,
        volume: null,
        pnlRank: null,
        volumeRank: null,
        verified: row.verified,
        best: Number.POSITIVE_INFINITY,
      } satisfies LeaderboardEntry & { best: number });
    entry.name = entry.name ?? row.name;
    entry.profileImage = entry.profileImage ?? row.profileImage;
    entry.verified = entry.verified || row.verified;
    if (kind === "pnl") {
      entry.pnl = row.pnl;
      entry.pnlRank = rank;
      entry.volume = entry.volume ?? row.volume;
    } else if (kind === "volume") {
      entry.volume = row.volume;
      entry.volumeRank = rank;
      entry.pnl = entry.pnl ?? row.pnl;
    }
    // Monthly PnL ranks are slightly de-prioritised vs all-time ranks.
    entry.best = Math.min(entry.best, kind === "monthly" ? rank * 1.5 : rank);
    map.set(row.wallet, entry);
  };
  rankings.pnl.forEach((r, i) => upsert(r, i, "pnl"));
  rankings.volume.forEach((r, i) => upsert(r, i, "volume"));
  rankings.monthlyPnl.forEach((r, i) => upsert(r, i, "monthly"));
  return [...map.values()]
    .sort((a, b) => a.best - b.best)
    .slice(0, limit)
    .map(({ best: _best, ...rest }) => rest);
}

export function leaderboardIsStale(file: LeaderboardFile, cfg: Pick<Config, "LEADERBOARD_REFRESH_HOURS">, nowMs: number): boolean {
  return file.entries.length === 0 || file.updatedAt === null || nowMs - file.updatedAt > cfg.LEADERBOARD_REFRESH_HOURS * 3600_000;
}

/** Refreshes the leaderboard. On failure the previous leaderboard is kept untouched. */
export async function refreshLeaderboard(
  provider: MarketDataProvider,
  current: LeaderboardFile,
  cfg: Pick<Config, "TOP_WALLETS_LIMIT">,
  nowMs: number,
): Promise<{ file: LeaderboardFile; refreshed: boolean; error: string | null }> {
  try {
    const limit = cfg.TOP_WALLETS_LIMIT;
    const [pnl, volume, monthlyPnl] = await Promise.all([
      fetchRanking(provider, "PNL", "all", limit),
      fetchRanking(provider, "VOLUME", "all", Math.ceil(limit * 0.67)),
      fetchRanking(provider, "PNL", "month", Math.ceil(limit * 0.34)),
    ]);
    const entries = mergeLeaderboards({ pnl, volume, monthlyPnl }, limit);
    if (entries.length === 0) throw new Error("leaderboard returned no wallets");
    log.info(`leaderboard refreshed: ${entries.length} wallets (pnl=${pnl.length}, vol=${volume.length}, month=${monthlyPnl.length})`);
    return { file: { updatedAt: nowMs, entries }, refreshed: true, error: null };
  } catch (err) {
    log.error(`leaderboard refresh failed, keeping previous: ${errorMessage(err)}`);
    return { file: current, refreshed: false, error: errorMessage(err) };
  }
}
