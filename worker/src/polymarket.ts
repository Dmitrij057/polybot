import { z } from "zod";
import type { Config } from "./config.js";
import type {
  BookSnapshot,
  ClosedPosition,
  LeaderboardEntry,
  MarketEvent,
  MarketInfo,
  MarketTag,
  NormalizedTrade,
  OpenPosition,
  TradeSide,
} from "./types.js";
import { normalizeAddress } from "./utils/address.js";
import { TtlCache } from "./utils/cache.js";
import { classifyMarket } from "./utils/category.js";
import { HttpError, type HttpClient } from "./utils/http.js";
import { parseNumberArray, parseStringArray, toNumber } from "./utils/json.js";
import { createLogger } from "./utils/logger.js";

const log = createLogger("polymarket");

/* ------------------------------------------------------------------ */
/* Zod schemas. All are permissive (loose objects, optional fields):   */
/* the APIs evolve and we must not crash on extra/missing fields.     */
/* ------------------------------------------------------------------ */

const numLike = z.union([z.number(), z.string()]).nullish();
const strLike = z.union([z.string(), z.number()]).nullish();

export const GammaTagSchema = z.looseObject({
  id: strLike,
  label: z.string().nullish(),
  slug: z.string().nullish(),
});

export const GammaEventRefSchema = z.looseObject({
  id: strLike,
  slug: z.string().nullish(),
  title: z.string().nullish(),
  tags: z.array(GammaTagSchema).nullish(),
});

export const GammaMarketSchema = z.looseObject({
  id: strLike,
  question: z.string().nullish(),
  conditionId: z.string().nullish(),
  slug: z.string().nullish(),
  category: z.string().nullish(),
  endDate: z.string().nullish(),
  image: z.string().nullish(),
  outcomes: z.unknown().optional(),
  outcomePrices: z.unknown().optional(),
  clobTokenIds: z.unknown().optional(),
  active: z.boolean().nullish(),
  closed: z.boolean().nullish(),
  acceptingOrders: z.boolean().nullish(),
  volumeNum: numLike,
  volume: numLike,
  liquidityNum: numLike,
  liquidity: numLike,
  events: z.array(GammaEventRefSchema).nullish(),
  tags: z.array(GammaTagSchema).nullish(),
});
export type GammaMarket = z.infer<typeof GammaMarketSchema>;

export const GammaEventSchema = z.looseObject({
  id: strLike,
  title: z.string().nullish(),
  slug: z.string().nullish(),
  closed: z.boolean().nullish(),
  tags: z.array(GammaTagSchema).nullish(),
  markets: z.array(z.unknown()).nullish(),
});

export const DataTradeSchema = z.looseObject({
  id: strLike,
  proxyWallet: z.string().nullish(),
  side: z.string().nullish(),
  asset: strLike,
  conditionId: z.string().nullish(),
  size: numLike,
  usdcSize: numLike,
  price: numLike,
  timestamp: numLike,
  title: z.string().nullish(),
  slug: z.string().nullish(),
  eventSlug: z.string().nullish(),
  outcome: z.string().nullish(),
  outcomeIndex: numLike,
  name: z.string().nullish(),
  pseudonym: z.string().nullish(),
  transactionHash: z.string().nullish(),
  type: z.string().nullish(),
});
export type DataTrade = z.infer<typeof DataTradeSchema>;

export const LeaderboardRowSchema = z.looseObject({
  rank: strLike,
  proxyWallet: z.string().nullish(),
  address: z.string().nullish(),
  wallet: z.string().nullish(),
  userName: z.string().nullish(),
  name: z.string().nullish(),
  pseudonym: z.string().nullish(),
  profileImage: z.string().nullish(),
  pnl: numLike,
  amount: numLike,
  vol: numLike,
  volume: numLike,
  verifiedBadge: z.boolean().nullish(),
});

export const ClosedPositionSchema = z.looseObject({
  proxyWallet: z.string().nullish(),
  asset: strLike,
  conditionId: z.string().nullish(),
  avgPrice: numLike,
  totalBought: numLike,
  realizedPnl: numLike,
  curPrice: numLike,
  timestamp: numLike,
  endDate: z.string().nullish(),
  title: z.string().nullish(),
  outcome: z.string().nullish(),
});

export const OpenPositionSchema = z.looseObject({
  proxyWallet: z.string().nullish(),
  asset: strLike,
  conditionId: z.string().nullish(),
  size: numLike,
  avgPrice: numLike,
  initialValue: numLike,
  currentValue: numLike,
  cashPnl: numLike,
  realizedPnl: numLike,
  outcome: z.string().nullish(),
});

const BookLevelSchema = z.looseObject({ price: numLike, size: numLike });
export const OrderBookSchema = z.looseObject({
  market: z.string().nullish(),
  asset_id: z.string().nullish(),
  bids: z.array(BookLevelSchema).nullish(),
  asks: z.array(BookLevelSchema).nullish(),
  last_trade_price: numLike,
});

/* ------------------------------------------------------------------ */
/* Normalizers                                                         */
/* ------------------------------------------------------------------ */

export function normalizeTimestamp(value: unknown): number | null {
  const n = toNumber(value);
  if (n === null || n <= 0) {
    if (typeof value === "string") {
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
    }
    return null;
  }
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

function parseSide(value: unknown): TradeSide | null {
  const s = typeof value === "string" ? value.trim().toUpperCase() : "";
  return s === "BUY" || s === "SELL" ? s : null;
}

/**
 * Builds the deduplication key of a trade. Prefers a real trade id; falls back
 * to transactionHash + wallet + asset + side, which is stable across runs and
 * across the /trades and /activity sources. Without a transaction hash the
 * timestamp is included, but never size/price fuzzy matching.
 */
export function tradeKey(t: {
  tradeId: string | null;
  txHash: string | null;
  wallet: string;
  asset: string;
  side: TradeSide;
  timestamp: number;
}): string {
  if (t.txHash) return `tx:${t.txHash.toLowerCase()}:${t.wallet}:${t.asset}:${t.side}`;
  if (t.tradeId) return `id:${t.tradeId}`;
  return `ts:${t.timestamp}:${t.wallet}:${t.asset}:${t.side}`;
}

/** Converts a raw Data API trade/activity row into a NormalizedTrade (or null if unusable). */
export function normalizeTrade(raw: unknown, source: NormalizedTrade["source"]): NormalizedTrade | null {
  const parsed = DataTradeSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  if (r.type && r.type.toUpperCase() !== "TRADE") return null;
  const wallet = normalizeAddress(r.proxyWallet);
  const side = parseSide(r.side);
  const size = toNumber(r.size);
  const price = toNumber(r.price);
  const timestamp = normalizeTimestamp(r.timestamp);
  const asset = r.asset === null || r.asset === undefined ? null : String(r.asset);
  const conditionId = r.conditionId?.toLowerCase() ?? null;
  if (!wallet || !side || size === null || price === null || timestamp === null || !asset || !conditionId) return null;
  if (size <= 0 || price <= 0 || price >= 1.000001) return null;
  const usdcSize = toNumber(r.usdcSize);
  const usd = usdcSize !== null && usdcSize > 0 ? usdcSize : size * price;
  const txHash = r.transactionHash ? r.transactionHash.toLowerCase() : null;
  const tradeId = r.id === null || r.id === undefined || r.id === "" ? null : String(r.id);
  const outcomeIndex = toNumber(r.outcomeIndex);
  return {
    key: tradeKey({ tradeId, txHash, wallet, asset, side, timestamp }),
    tradeId,
    txHash,
    wallet,
    walletName: r.name || r.pseudonym || null,
    conditionId,
    asset,
    side,
    outcome: r.outcome ?? null,
    outcomeIndex: outcomeIndex === null ? null : Math.trunc(outcomeIndex),
    size,
    price,
    usd,
    timestamp,
    title: r.title ?? null,
    slug: r.slug ?? null,
    eventSlug: r.eventSlug ?? null,
    source,
  };
}

/**
 * Merges fills of the same order that share a dedup key (same tx, wallet,
 * token and side) into one trade with summed size/USD and VWAP price.
 */
export function mergeFills(trades: readonly NormalizedTrade[]): NormalizedTrade[] {
  const byKey = new Map<string, NormalizedTrade>();
  const seenRows = new Set<string>();
  for (const t of trades) {
    // Identical row returned twice (pagination overlap) must not be double counted.
    const rowId = `${t.key}|${t.size}|${t.price}|${t.timestamp}|${t.tradeId ?? ""}`;
    if (seenRows.has(rowId)) continue;
    seenRows.add(rowId);
    const prev = byKey.get(t.key);
    if (!prev) {
      byKey.set(t.key, { ...t });
      continue;
    }
    const size = prev.size + t.size;
    const usd = prev.usd + t.usd;
    byKey.set(t.key, {
      ...prev,
      size,
      usd,
      price: size > 0 ? (prev.price * prev.size + t.price * t.size) / size : prev.price,
      timestamp: Math.max(prev.timestamp, t.timestamp),
    });
  }
  return [...byKey.values()];
}

export function normalizeMarket(raw: unknown, now = Date.now()): MarketInfo | null {
  const parsed = GammaMarketSchema.safeParse(raw);
  if (!parsed.success) return null;
  const m = parsed.data;
  if (!m.conditionId) return null;
  const tags = [
    ...(m.tags ?? []).map((t) => t.slug ?? t.label ?? ""),
    ...(m.events ?? []).flatMap((e) => (e.tags ?? []).map((t) => t.slug ?? t.label ?? "")),
    ...(m.category ? [m.category] : []),
  ].filter((t): t is string => t !== "");
  const event = m.events?.[0];
  const question = m.question ?? event?.title ?? "Unknown market";
  return {
    conditionId: m.conditionId.toLowerCase(),
    marketId: m.id === null || m.id === undefined ? null : String(m.id),
    question,
    slug: m.slug ?? null,
    eventSlug: event?.slug ?? null,
    category: classifyMarket(tags, `${question} ${event?.title ?? ""}`),
    tags: [...new Set(tags)],
    outcomes: parseStringArray(m.outcomes) ?? [],
    outcomePrices: parseNumberArray(m.outcomePrices),
    clobTokenIds: parseStringArray(m.clobTokenIds) ?? [],
    active: m.active ?? false,
    closed: m.closed ?? false,
    acceptingOrders: m.acceptingOrders ?? null,
    endDate: m.endDate ?? null,
    volume: toNumber(m.volumeNum) ?? toNumber(m.volume),
    liquidity: toNumber(m.liquidityNum) ?? toNumber(m.liquidity),
    image: m.image ?? null,
    fetchedAt: now,
  };
}

export function normalizeLeaderboardRow(raw: unknown): (Omit<LeaderboardEntry, "pnlRank" | "volumeRank"> & { rank: number | null }) | null {
  const parsed = LeaderboardRowSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  const wallet = normalizeAddress(r.proxyWallet ?? r.address ?? r.wallet);
  if (!wallet) return null;
  return {
    wallet,
    name: r.userName || r.name || r.pseudonym || null,
    profileImage: r.profileImage || null,
    pnl: toNumber(r.pnl) ?? toNumber(r.amount),
    volume: toNumber(r.vol) ?? toNumber(r.volume),
    verified: r.verifiedBadge ?? false,
    rank: toNumber(r.rank),
  };
}

export function normalizeClosedPosition(raw: unknown, wallet: string): ClosedPosition | null {
  const parsed = ClosedPositionSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  const realizedPnl = toNumber(r.realizedPnl);
  const conditionId = r.conditionId?.toLowerCase();
  if (realizedPnl === null || !conditionId) return null;
  return {
    wallet: normalizeAddress(r.proxyWallet) ?? wallet,
    conditionId,
    asset: r.asset === null || r.asset === undefined ? "" : String(r.asset),
    outcome: r.outcome ?? null,
    avgPrice: toNumber(r.avgPrice) ?? 0,
    totalBought: toNumber(r.totalBought) ?? 0,
    realizedPnl,
    timestamp: normalizeTimestamp(r.timestamp) ?? normalizeTimestamp(r.endDate),
    title: r.title ?? null,
  };
}

export function normalizeOpenPosition(raw: unknown, wallet: string): OpenPosition | null {
  const parsed = OpenPositionSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  const size = toNumber(r.size);
  const conditionId = r.conditionId?.toLowerCase();
  if (size === null || !conditionId) return null;
  return {
    wallet: normalizeAddress(r.proxyWallet) ?? wallet,
    conditionId,
    asset: r.asset === null || r.asset === undefined ? "" : String(r.asset),
    outcome: r.outcome ?? null,
    size,
    avgPrice: toNumber(r.avgPrice) ?? 0,
    initialValue: toNumber(r.initialValue),
    currentValue: toNumber(r.currentValue),
    cashPnl: toNumber(r.cashPnl),
    realizedPnl: toNumber(r.realizedPnl),
  };
}

/** Summarizes a CLOB order book into best bid/ask, spread and nearby depth (USD). */
export function summarizeBook(raw: unknown, tokenId: string, now = Date.now()): BookSnapshot | null {
  const parsed = OrderBookSchema.safeParse(raw);
  if (!parsed.success) return null;
  const levels = (arr: Array<z.infer<typeof BookLevelSchema>> | null | undefined) =>
    (arr ?? [])
      .map((l) => ({ price: toNumber(l.price), size: toNumber(l.size) }))
      .filter((l): l is { price: number; size: number } => l.price !== null && l.size !== null && l.size > 0);
  const bids = levels(parsed.data.bids);
  const asks = levels(parsed.data.asks);
  const bestBid = bids.length ? Math.max(...bids.map((b) => b.price)) : null;
  const bestAsk = asks.length ? Math.min(...asks.map((a) => a.price)) : null;
  const midpoint = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  const spread = bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null;
  let liquidityUsd: number | null = null;
  if (midpoint !== null) {
    const band = 0.05;
    liquidityUsd = 0;
    for (const l of [...bids, ...asks]) {
      if (Math.abs(l.price - midpoint) <= band + 1e-9) liquidityUsd += l.price * l.size;
    }
  }
  return {
    tokenId,
    bestBid,
    bestAsk,
    midpoint,
    spread,
    liquidityUsd,
    lastTradePrice: toNumber(parsed.data.last_trade_price),
    fetchedAt: now,
  };
}

/* ------------------------------------------------------------------ */
/* API clients                                                         */
/* ------------------------------------------------------------------ */

function asArray(value: unknown, field?: string): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of [field, "data", "results", "items", "leaderboard"].filter(Boolean) as string[]) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[];
    }
  }
  return [];
}

export class GammaClient {
  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
  ) {}

  async getMarketsByConditionIds(conditionIds: readonly string[]): Promise<MarketInfo[]> {
    const out: MarketInfo[] = [];
    for (let i = 0; i < conditionIds.length; i += 20) {
      const chunk = conditionIds.slice(i, i + 20);
      const raw = await this.http.request(this.baseUrl, {
        path: "/markets",
        query: { condition_ids: chunk, limit: chunk.length * 2, include_tag: true },
      });
      for (const row of asArray(raw)) {
        const m = normalizeMarket(row);
        if (m) out.push(m);
      }
    }
    return out;
  }

  async getMarkets(params: { limit?: number; offset?: number; closed?: boolean; active?: boolean }): Promise<MarketInfo[]> {
    const raw = await this.http.request(this.baseUrl, { path: "/markets", query: { ...params, include_tag: true } });
    return asArray(raw)
      .map((r) => normalizeMarket(r))
      .filter((m): m is MarketInfo => m !== null);
  }

  async getEvents(params: { limit?: number; offset?: number; closed?: boolean; slug?: string }): Promise<MarketEvent[]> {
    const raw = await this.http.request(this.baseUrl, { path: "/events", query: params });
    const out: MarketEvent[] = [];
    for (const row of asArray(raw)) {
      const p = GammaEventSchema.safeParse(row);
      if (!p.success || p.data.id === null || p.data.id === undefined) continue;
      out.push({
        id: String(p.data.id),
        title: p.data.title ?? "",
        slug: p.data.slug ?? null,
        tags: (p.data.tags ?? []).map((t) => t.slug ?? t.label ?? "").filter(Boolean),
        closed: p.data.closed ?? false,
        marketCount: p.data.markets?.length ?? 0,
      });
    }
    return out;
  }

  async getTags(params: { limit?: number; offset?: number } = {}): Promise<MarketTag[]> {
    const raw = await this.http.request(this.baseUrl, { path: "/tags", query: params });
    const out: MarketTag[] = [];
    for (const row of asArray(raw)) {
      const p = GammaTagSchema.safeParse(row);
      if (!p.success || p.data.id === null || p.data.id === undefined) continue;
      out.push({ id: String(p.data.id), label: p.data.label ?? "", slug: p.data.slug ?? null });
    }
    return out;
  }
}

export type LeaderboardOrder = "PNL" | "VOL";
export type LeaderboardPeriod = "DAY" | "WEEK" | "MONTH" | "ALL";

export class DataApiClient {
  private workingLeaderboardPath: string | null = null;

  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
    private readonly leaderboardPaths: string[],
  ) {}

  /**
   * Leaderboard page. Pages are 50 rows max on the public API; the caller
   * paginates. Tries configured paths in order (v1 / v2) and remembers the one that works.
   */
  async getLeaderboardPage(orderBy: LeaderboardOrder, timePeriod: LeaderboardPeriod, limit: number, offset: number) {
    const paths = this.workingLeaderboardPath ? [this.workingLeaderboardPath] : this.leaderboardPaths;
    let lastErr: unknown = null;
    for (const path of paths) {
      try {
        const raw = await this.http.request(this.baseUrl, {
          path,
          query: { category: "OVERALL", timePeriod, orderBy, limit, offset },
        });
        this.workingLeaderboardPath = path;
        return asArray(raw)
          .map(normalizeLeaderboardRow)
          .filter((r): r is NonNullable<ReturnType<typeof normalizeLeaderboardRow>> => r !== null);
      } catch (err) {
        lastErr = err;
        if (err instanceof HttpError && (err.status === 404 || err.status === 400)) {
          log.warn(`leaderboard path ${path} unavailable (${err.status}), trying next`);
          continue;
        }
        throw err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("leaderboard unavailable");
  }

  /** Global trade feed filtered by cash size; newest first. */
  async getTrades(params: {
    limit: number;
    offset: number;
    minCash?: number;
    user?: string;
    market?: string[];
    takerOnly?: boolean;
  }): Promise<NormalizedTrade[]> {
    const raw = await this.http.request(this.baseUrl, {
      path: "/trades",
      query: {
        limit: params.limit,
        offset: params.offset,
        takerOnly: params.takerOnly ?? false,
        filterType: params.minCash !== undefined ? "CASH" : undefined,
        filterAmount: params.minCash,
        user: params.user,
        market: params.market?.join(","),
      },
    });
    return asArray(raw)
      .map((r) => normalizeTrade(r, "trades"))
      .filter((t): t is NormalizedTrade => t !== null);
  }

  /** Per-wallet on-chain activity (TRADE only), newest first. */
  async getActivity(user: string, params: { limit: number; offset?: number; start?: number }): Promise<NormalizedTrade[]> {
    const raw = await this.http.request(this.baseUrl, {
      path: "/activity",
      query: {
        user,
        type: "TRADE",
        limit: params.limit,
        offset: params.offset ?? 0,
        start: params.start,
        sortBy: "TIMESTAMP",
        sortDirection: "DESC",
      },
    });
    return asArray(raw)
      .map((r) => normalizeTrade(r, "activity"))
      .filter((t): t is NormalizedTrade => t !== null);
  }

  async getClosedPositions(user: string, maxPositions: number): Promise<{ positions: ClosedPosition[]; truncated: boolean }> {
    const pageSize = 50;
    const positions: ClosedPosition[] = [];
    let offset = 0;
    while (offset < maxPositions) {
      const raw = await this.http.request(this.baseUrl, {
        path: "/closed-positions",
        query: { user, limit: pageSize, offset, sortBy: "TIMESTAMP", sortDirection: "DESC" },
      });
      const rows = asArray(raw);
      for (const r of rows) {
        const p = normalizeClosedPosition(r, user);
        if (p) positions.push(p);
      }
      if (rows.length < pageSize) return { positions, truncated: false };
      offset += pageSize;
    }
    return { positions, truncated: true };
  }

  async getPositions(user: string, limit = 500): Promise<OpenPosition[]> {
    const raw = await this.http.request(this.baseUrl, {
      path: "/positions",
      query: { user, limit, sizeThreshold: 1 },
    });
    return asArray(raw)
      .map((r) => normalizeOpenPosition(r, user))
      .filter((p): p is OpenPosition => p !== null);
  }
}

export class ClobClient {
  private readonly bookCache = new TtlCache<BookSnapshot | null>(60_000);

  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
  ) {}

  /** Order book summary (cached for 60s per token). */
  async getBook(tokenId: string): Promise<BookSnapshot | null> {
    return this.bookCache.getOrLoad(tokenId, async () => {
      try {
        const raw = await this.http.request(this.baseUrl, { path: "/book", query: { token_id: tokenId } });
        return summarizeBook(raw, tokenId);
      } catch (err) {
        if (err instanceof HttpError && err.status === 404) return null; // no orderbook (closed market)
        throw err;
      }
    });
  }

  /** Batched midpoints: POST /midpoints with [{token_id}] → { [token_id]: "0.53" }. */
  async getMidpoints(tokenIds: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (let i = 0; i < tokenIds.length; i += 50) {
      const chunk = tokenIds.slice(i, i + 50);
      const raw = await this.http.request(this.baseUrl, {
        method: "POST",
        path: "/midpoints",
        body: chunk.map((token_id) => ({ token_id })),
      });
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          const n = toNumber(v);
          if (n !== null) out.set(k, n);
        }
      }
    }
    return out;
  }

  async getLastTradePrice(tokenId: string): Promise<number | null> {
    try {
      const raw = await this.http.request(this.baseUrl, { path: "/last-trade-price", query: { token_id: tokenId } });
      if (raw && typeof raw === "object") return toNumber((raw as Record<string, unknown>).price);
      return null;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Provider abstraction used by the engine (swap for tests / other hosts) */
/* ------------------------------------------------------------------ */

export interface MarketDataProvider {
  leaderboardPage(orderBy: LeaderboardOrder, period: LeaderboardPeriod, limit: number, offset: number): ReturnType<DataApiClient["getLeaderboardPage"]>;
  recentLargeTrades(minCash: number, limit: number, offset: number): Promise<NormalizedTrade[]>;
  walletActivity(wallet: string, sinceTs: number | undefined, limit: number): Promise<NormalizedTrade[]>;
  closedPositions(wallet: string, max: number): Promise<{ positions: ClosedPosition[]; truncated: boolean }>;
  openPositions(wallet: string): Promise<OpenPosition[]>;
  markets(conditionIds: readonly string[]): Promise<MarketInfo[]>;
  book(tokenId: string): Promise<BookSnapshot | null>;
  midpoints(tokenIds: readonly string[]): Promise<Map<string, number>>;
  lastTradePrice(tokenId: string): Promise<number | null>;
}

export class PolymarketProvider implements MarketDataProvider {
  readonly gamma: GammaClient;
  readonly data: DataApiClient;
  readonly clob: ClobClient;

  constructor(http: HttpClient, cfg: Pick<Config, "GAMMA_API_URL" | "DATA_API_URL" | "CLOB_API_URL" | "LEADERBOARD_PATHS">) {
    this.gamma = new GammaClient(http, cfg.GAMMA_API_URL);
    this.data = new DataApiClient(
      http,
      cfg.DATA_API_URL,
      cfg.LEADERBOARD_PATHS.split(",").map((s) => s.trim()).filter(Boolean),
    );
    this.clob = new ClobClient(http, cfg.CLOB_API_URL);
  }

  leaderboardPage(orderBy: LeaderboardOrder, period: LeaderboardPeriod, limit: number, offset: number) {
    return this.data.getLeaderboardPage(orderBy, period, limit, offset);
  }
  recentLargeTrades(minCash: number, limit: number, offset: number) {
    return this.data.getTrades({ minCash, limit, offset, takerOnly: false });
  }
  walletActivity(wallet: string, sinceTs: number | undefined, limit: number) {
    return this.data.getActivity(wallet, { limit, start: sinceTs });
  }
  closedPositions(wallet: string, max: number) {
    return this.data.getClosedPositions(wallet, max);
  }
  openPositions(wallet: string) {
    return this.data.getPositions(wallet);
  }
  markets(conditionIds: readonly string[]) {
    return this.gamma.getMarketsByConditionIds(conditionIds);
  }
  book(tokenId: string) {
    return this.clob.getBook(tokenId);
  }
  midpoints(tokenIds: readonly string[]) {
    return this.clob.getMidpoints(tokenIds);
  }
  lastTradePrice(tokenId: string) {
    return this.clob.getLastTradePrice(tokenId);
  }
}
