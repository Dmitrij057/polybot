import { loadConfig, type Config } from "../../src/config.js";
import type { LeaderboardOrder, LeaderboardPeriod, MarketDataProvider, SportsLeagueRow, TeamRow } from "../../src/polymarket.js";
import { normalizeMarket, normalizeTrade } from "../../src/polymarket.js";
import { HttpError } from "../../src/utils/http.js";
import type { BookSnapshot, ClosedPosition, MarketInfo, NormalizedTrade, OpenPosition } from "../../src/types.js";

export const NOW_MS = Date.UTC(2026, 11, 18, 12, 0, 0);
export const NOW_SEC = Math.floor(NOW_MS / 1000);

export const W = {
  a: "0x1111111111111111111111111111111111111111",
  b: "0x2222222222222222222222222222222222222222",
  c: "0x3333333333333333333333333333333333333333",
  d: "0x4444444444444444444444444444444444444444",
  e: "0x5555555555555555555555555555555555555555",
  noob: "0x9999999999999999999999999999999999999999",
};
export const COND = "0xabc0000000000000000000000000000000000000000000000000000000000001";
export const TOKEN_YES = "1001";
export const TOKEN_NO = "1002";

export function testConfig(overrides: Partial<Config> = {}): Config {
  return loadConfig({ TOP_WALLETS_LIMIT: "50", WALLET_REFRESH_PER_RUN: "50" }, overrides);
}

/** Raw Data API v2 /v2/trades row (snake_case, as returned by the public API). */
export function rawTrade(p: {
  wallet: string;
  side?: "BUY" | "SELL";
  asset?: string;
  outcome?: string;
  outcomeIndex?: number;
  size: number;
  price: number;
  ts: number;
  tx?: string;
  conditionId?: string;
}): Record<string, unknown> {
  return {
    proxy_wallet: p.wallet,
    side: p.side ?? "BUY",
    token_id: p.asset ?? TOKEN_YES,
    condition_id: p.conditionId ?? COND,
    size: p.size,
    price: p.price,
    timestamp: p.ts,
    title: "Will Bitcoin reach $150,000?",
    slug: "will-bitcoin-reach-150k",
    event_slug: "bitcoin-150k",
    outcome: p.outcome ?? "Yes",
    outcome_index: p.outcomeIndex ?? 0,
    name: "",
    pseudonym: "Whale",
    transaction_hash: p.tx ?? `0x${p.wallet.slice(2, 10)}${p.ts.toString(16)}${p.asset ?? TOKEN_YES}`,
  };
}

export function trade(p: Parameters<typeof rawTrade>[0]): NormalizedTrade {
  const t = normalizeTrade(rawTrade(p), "trades");
  if (!t) throw new Error("fixture trade invalid");
  return t;
}

export const rawMarket = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "512345",
  question: "Will Bitcoin reach $150,000?",
  conditionId: COND,
  slug: "will-bitcoin-reach-150k",
  outcomes: '["Yes", "No"]',
  outcomePrices: '["0.64", "0.36"]',
  clobTokenIds: `["${TOKEN_YES}", "${TOKEN_NO}"]`,
  active: true,
  closed: false,
  acceptingOrders: true,
  endDate: "2027-01-01T00:00:00Z",
  volumeNum: 1500000,
  liquidityNum: 85000,
  events: [{ id: "77", slug: "bitcoin-150k", title: "Bitcoin $150k", tags: [{ id: "21", label: "Crypto", slug: "crypto" }] }],
  ...overrides,
});

export function market(overrides: Record<string, unknown> = {}): MarketInfo {
  const m = normalizeMarket(rawMarket(overrides), NOW_MS);
  if (!m) throw new Error("fixture market invalid");
  return m;
}

/** A profitable, consistent history: `n` closed markets spread over 12 months. */
export function closedHistory(wallet: string, n: number, opts: { winEvery?: number; win?: number; loss?: number } = {}): ClosedPosition[] {
  const winEvery = opts.winEvery ?? 3; // 2 of 3 win
  return Array.from({ length: n }, (_, i) => {
    const won = i % winEvery !== 0;
    return {
      wallet,
      conditionId: `0xm${i.toString().padStart(4, "0")}`,
      asset: `t${i}`,
      outcome: "Yes",
      avgPrice: 0.5,
      totalBought: 10000,
      realizedPnl: won ? (opts.win ?? 3000) : -(opts.loss ?? 2000),
      timestamp: NOW_SEC - Math.floor((i / n) * 360) * 86400 - 3600,
      title: `Market ${i}`,
    };
  });
}

export function book(overrides: Partial<BookSnapshot> = {}): BookSnapshot {
  return { tokenId: TOKEN_YES, bestBid: 0.63, bestAsk: 0.65, midpoint: 0.64, spread: 0.02, liquidityUsd: 40000, lastTradePrice: 0.64, fetchedAt: NOW_MS, ...overrides };
}

/** In-memory MarketDataProvider: no network, fully deterministic. */
export class MockProvider implements MarketDataProvider {
  leaderboard: Array<{ wallet: string; name: string | null; pnl: number; volume: number }> = [];
  globalTrades: Array<Record<string, unknown>> = [];
  activity = new Map<string, Array<Record<string, unknown>>>();
  closed = new Map<string, ClosedPosition[]>();
  marketsById = new Map<string, MarketInfo>();
  books = new Map<string, BookSnapshot | null>();
  mids = new Map<string, number>();
  failGlobalTrades = false;
  /** Fail global-trades pages from this page index on (null = never). */
  failGlobalTradesFromPage: number | null = null;
  failMarkets = false;
  /** Server-side page size cap for the global feed (the real API serves up to 1000). */
  maxTradesPageSize = 1000;
  /** Answer HTTP 400 to any global-feed cursor (e.g. an expired or invalid cursor). */
  rejectTradeCursors = false;
  /** Cursor of every global-feed request (null = first page). */
  tradeCursors: Array<string | null> = [];
  calls: string[] = [];

  async leaderboardPage(orderBy: LeaderboardOrder, _period: LeaderboardPeriod, limit: number, cursor: string | null) {
    this.calls.push(`leaderboard:${orderBy}`);
    const offset = cursor ? Number(cursor) : 0;
    const sorted = [...this.leaderboard].sort((a, b) => (orderBy === "PNL" ? b.pnl - a.pnl : b.volume - a.volume));
    const rows = sorted.slice(offset, offset + limit).map((r, i) => ({ ...r, profileImage: null, verified: false, rank: offset + i + 1 }));
    return { rows, nextCursor: offset + limit < sorted.length ? String(offset + limit) : null };
  }
  /**
   * Keyset walk like /v2/trades: newest first by (timestamp, sequence), the cursor carries
   * only the seek anchor and page size, so trades added later do not shift a saved cursor.
   */
  async recentLargeTrades(minCash: number, limit: number, cursor: string | null) {
    this.calls.push("trades");
    this.tradeCursors.push(cursor);
    if (this.failGlobalTrades) throw new Error("HTTP 503: unavailable");
    let page = 0;
    let size = Math.min(limit, this.maxTradesPageSize);
    let anchor: { ts: number; seq: number } | null = null;
    if (cursor) {
      if (this.rejectTradeCursors) throw new HttpError("HTTP 400: invalid cursor", 400, "mock://v2/trades", false);
      const [p, l, ts, seq] = cursor.split(":").map(Number) as [number, number, number, number];
      page = p;
      size = l;
      anchor = { ts, seq };
    }
    if (this.failGlobalTradesFromPage !== null && page >= this.failGlobalTradesFromPage) throw new Error("HTTP 502: bad gateway");
    const all = this.globalTrades
      .map((r, seq) => ({ t: normalizeTrade(r, "trades"), seq }))
      .filter((x): x is { t: NormalizedTrade; seq: number } => x.t !== null && x.t.usd >= minCash)
      .sort((a, b) => b.t.timestamp - a.t.timestamp || b.seq - a.seq)
      .filter((x) => !anchor || x.t.timestamp < anchor.ts || (x.t.timestamp === anchor.ts && x.seq < anchor.seq));
    const rows = all.slice(0, size);
    const last = rows.at(-1);
    return { rows: rows.map((x) => x.t), nextCursor: all.length > size && last ? `${page + 1}:${size}:${last.t.timestamp}:${last.seq}` : null };
  }
  async walletActivity(wallet: string, sinceTs: number | undefined, limit: number) {
    this.calls.push(`activity:${wallet}`);
    return (this.activity.get(wallet) ?? [])
      .map((r) => normalizeTrade(r, "activity"))
      .filter((t): t is NormalizedTrade => t !== null && (sinceTs === undefined || t.timestamp >= sinceTs))
      .slice(0, limit);
  }
  async closedPositions(wallet: string) {
    this.calls.push(`closed:${wallet}`);
    return { positions: this.closed.get(wallet) ?? [], truncated: false };
  }
  async openPositions(): Promise<OpenPosition[]> {
    return [];
  }
  async markets(ids: readonly string[]) {
    this.calls.push(`markets:${ids.length}`);
    if (this.failMarkets) throw new Error("HTTP 500");
    return ids.map((id) => this.marketsById.get(id)).filter((m): m is MarketInfo => m !== undefined);
  }
  async book(tokenId: string) {
    return this.books.get(tokenId) ?? null;
  }
  async midpoints(tokenIds: readonly string[]) {
    return new Map(tokenIds.filter((t) => this.mids.has(t)).map((t) => [t, this.mids.get(t) as number]));
  }
  async lastTradePrice() {
    return null;
  }
  /** Gamma /sports rows and /teams rows by league (empty by default). */
  sports: SportsLeagueRow[] = [];
  teamsByLeague = new Map<string, TeamRow[]>();
  failSports = false;
  async sportsLeagues() {
    this.calls.push("sports");
    if (this.failSports) throw new Error("HTTP 503: unavailable");
    return this.sports;
  }
  async teams(league: string) {
    this.calls.push(`teams:${league}`);
    if (this.failSports) throw new Error("HTTP 503: unavailable");
    return this.teamsByLeague.get(league) ?? [];
  }
}
