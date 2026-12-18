import type { Config } from "./config.js";
import type { LeaderboardOrder, LeaderboardPeriod, MarketDataProvider } from "./polymarket.js";
import type { LeaderboardEntry, LeaderboardFile } from "./types.js";
import { createLogger, errorMessage } from "./utils/logger.js";

const log = createLogger("leaderboard");
const PAGE = 50;

type Row = Awaited<ReturnType<MarketDataProvider["leaderboardPage"]>>[number];

async function fetchRanking(
  provider: MarketDataProvider,
  orderBy: LeaderboardOrder,
  period: LeaderboardPeriod,
  count: number,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let offset = 0; offset < count; offset += PAGE) {
    const page = await provider.leaderboardPage(orderBy, period, Math.min(PAGE, count - offset), offset);
    rows.push(...page);
    if (page.length < Math.min(PAGE, count - offset)) break;
  }
  return rows;
}

/**
 * Merges leaderboard rankings (all-time PNL, all-time VOLUME, monthly PNL) into a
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
      fetchRanking(provider, "PNL", "ALL", limit),
      fetchRanking(provider, "VOL", "ALL", Math.ceil(limit * 0.67)),
      fetchRanking(provider, "PNL", "MONTH", Math.ceil(limit * 0.34)),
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
