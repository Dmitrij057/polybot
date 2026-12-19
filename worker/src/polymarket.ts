import { z } from "zod";
import type { Config } from "./config.js";
import type {
  BookSnapshot,
  ClosedPosition,
  LeaderboardEntry,
  MarketEvent,
  MarketInfo,
  MarketSportsData,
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
  series: z.array(z.looseObject({ id: strLike, slug: z.string().nullish() })).nullish(),
  startTime: z.string().nullish(),
  live: z.boolean().nullish(),
  ended: z.boolean().nullish(),
  score: z.string().nullish(),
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
  sportsMarketType: z.string().nullish(),
  line: numLike,
  groupItemTitle: z.string().nullish(),
  gameStartTime: z.string().nullish(),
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
  tokenId: strLike,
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
  userId: z.string().nullish(),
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
  tokenId: strLike,
  conditionId: z.string().nullish(),
  avgPrice: numLike,
  totalBought: numLike,
  /** v2: lifetime bought shares (the WAC denominator). */
  totalSize: numLike,
  realizedPnl: numLike,
  curPrice: numLike,
  timestamp: numLike,
  /** v2: last economics event of the position, epoch seconds. */
  lastEventAt: numLike,
  endDate: z.string().nullish(),
  title: z.string().nullish(),
  outcome: z.string().nullish(),
});

export const OpenPositionSchema = z.looseObject({
  proxyWallet: z.string().nullish(),
  asset: strLike,
  tokenId: strLike,
  conditionId: z.string().nullish(),
  size: numLike,
  currentSize: numLike,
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

/**
 * Data API v2 answers in snake_case (proxy_wallet, condition_id, token_id…),
 * v1 used camelCase. Rows are camelized first so one schema handles both.
 */
export function camelizeKeys(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const ck = k.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
    if (!(ck in out)) out[ck] = v;
  }
  return out;
}

/** v2 uses outcome_index 999 (and an empty label) when the outcome is unknown. */
function cleanOutcomeIndex(value: unknown): number | null {
  const n = toNumber(value);
  return n === null || n < 0 || n >= 999 ? null : Math.trunc(n);
}

/** Profile names like "0xAbC…-1766317541188" are auto-generated, not real names. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v === "" || /^0x[0-9a-f]{40}/i.test(v)) return null;
  return v;
}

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
  const parsed = DataTradeSchema.safeParse(camelizeKeys(raw));
  if (!parsed.success) return null;
  const r = parsed.data;
  if (r.type && r.type.toUpperCase() !== "TRADE") return null;
  const wallet = normalizeAddress(r.proxyWallet);
  const side = parseSide(r.side);
  const size = toNumber(r.size);
  const price = toNumber(r.price);
  const timestamp = normalizeTimestamp(r.timestamp);
  const assetRaw = r.asset ?? r.tokenId;
  const asset = assetRaw === null || assetRaw === undefined || assetRaw === "" ? null : String(assetRaw);
  const conditionId = r.conditionId?.toLowerCase() ?? null;
  if (!wallet || !side || size === null || price === null || timestamp === null || !asset || !conditionId) return null;
  if (size <= 0 || price <= 0 || price >= 1.000001) return null;
  const usdcSize = toNumber(r.usdcSize);
  const usd = usdcSize !== null && usdcSize > 0 ? usdcSize : size * price;
  const txHash = r.transactionHash ? r.transactionHash.toLowerCase() : null;
  const tradeId = r.id === null || r.id === undefined || r.id === "" ? null : String(r.id);
  const outcomeIndex = cleanOutcomeIndex(r.outcomeIndex);
  return {
    key: tradeKey({ tradeId, txHash, wallet, asset, side, timestamp }),
    tradeId,
    txHash,
    wallet,
    walletName: cleanName(r.name) ?? cleanName(r.pseudonym),
    conditionId,
    asset,
    side,
    outcome: r.outcome ? r.outcome : null,
    outcomeIndex,
    size,
    price,
    usd,
    timestamp,
    title: r.title || null,
    slug: r.slug || null,
    eventSlug: r.eventSlug || null,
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
    sports: sportsDataOf(m),
    fetchedAt: now,
  };
}

/** Gamma "2026-12-20 01:20:00+00" or ISO → ISO 8601 (null when unparseable). */
function isoTime(v: string | null | undefined): string | null {
  if (!v) return null;
  const ms = Date.parse(v.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Sports structure of a Gamma market; null when the market is not a sports game market. */
export function sportsDataOf(m: GammaMarket): MarketSportsData | null {
  const event = m.events?.[0];
  const seriesId = event?.series?.[0]?.id;
  if (!m.sportsMarketType && !m.gameStartTime) return null;
  const slugCode = event?.slug ? (event.slug.split("-")[0] ?? "").toLowerCase() : "";
  return {
    marketType: m.sportsMarketType ? m.sportsMarketType.toLowerCase() : null,
    line: toNumber(m.line),
    groupItemTitle: m.groupItemTitle || null,
    eventTitle: event?.title ? event.title.replace(/\s+-\s+More Markets$/i, "").trim() : null,
    seriesId: seriesId === null || seriesId === undefined || seriesId === "" ? null : String(seriesId),
    slugCode: slugCode || null,
    startTime: isoTime(event?.startTime) ?? isoTime(m.gameStartTime),
    live: event?.live ?? null,
    ended: event?.ended ?? null,
    score: event?.score || null,
  };
}

/** League row of Gamma /sports. */
export interface SportsLeagueRow {
  code: string;
  name: string;
  seriesIds: string[];
  tagIds: string[];
}

/** Team row of Gamma /teams (`name` and `alias` hold the short and the full name, in either order). */
export interface TeamRow {
  name: string;
  alias: string | null;
}

export function normalizeLeaderboardRow(raw: unknown): (Omit<LeaderboardEntry, "pnlRank" | "volumeRank"> & { rank: number | null }) | null {
  const parsed = LeaderboardRowSchema.safeParse(camelizeKeys(raw));
  if (!parsed.success) return null;
  const r = parsed.data;
  const wallet = normalizeAddress(r.proxyWallet ?? r.userId ?? r.address ?? r.wallet);
  if (!wallet) return null;
  return {
    wallet,
    name: cleanName(r.userName) ?? cleanName(r.name) ?? cleanName(r.pseudonym),
    profileImage: r.profileImage || null,
    pnl: toNumber(r.pnl) ?? toNumber(r.amount),
    volume: toNumber(r.vol) ?? toNumber(r.volume),
    verified: r.verifiedBadge ?? false,
    rank: toNumber(r.rank),
  };
}

export function normalizeClosedPosition(raw: unknown, wallet: string): ClosedPosition | null {
  const parsed = ClosedPositionSchema.safeParse(camelizeKeys(raw));
  if (!parsed.success) return null;
  const r = parsed.data;
  const realizedPnl = toNumber(r.realizedPnl);
  const conditionId = r.conditionId?.toLowerCase();
  if (realizedPnl === null || !conditionId) return null;
  const asset = r.asset ?? r.tokenId;
  return {
    wallet: normalizeAddress(r.proxyWallet) ?? wallet,
    conditionId,
    asset: asset === null || asset === undefined ? "" : String(asset),
    outcome: r.outcome || null,
    avgPrice: toNumber(r.avgPrice) ?? 0,
    totalBought: toNumber(r.totalSize) ?? toNumber(r.totalBought) ?? 0,
    realizedPnl,
    timestamp: normalizeTimestamp(r.lastEventAt) ?? normalizeTimestamp(r.timestamp) ?? normalizeTimestamp(r.endDate),
    title: r.title ?? null,
  };
}

export function normalizeOpenPosition(raw: unknown, wallet: string): OpenPosition | null {
  const parsed = OpenPositionSchema.safeParse(camelizeKeys(raw));
  if (!parsed.success) return null;
  const r = parsed.data;
  const size = toNumber(r.currentSize) ?? toNumber(r.size);
  const conditionId = r.conditionId?.toLowerCase();
  if (size === null || !conditionId) return null;
  const asset = r.asset ?? r.tokenId;
  return {
    wallet: normalizeAddress(r.proxyWallet) ?? wallet,
    conditionId,
    asset: asset === null || asset === undefined ? "" : String(asset),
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

/** Gamma API client (https://gamma-api.polymarket.com): markets, events, tags. */
export class GammaClient {
  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
  ) {}

  /**
   * Markets by condition id (repeated `condition_ids` params). Gamma omits
   * closed markets unless `closed=true`, so missing ids are re-queried as closed.
   */
  async getMarketsByConditionIds(conditionIds: readonly string[]): Promise<MarketInfo[]> {
    const out: MarketInfo[] = [];
    const fetchChunk = async (chunk: string[], closed: boolean | undefined) => {
      const raw = await this.http.request(this.baseUrl, {
        path: "/markets",
        query: { condition_ids: chunk, limit: chunk.length * 2, include_tag: true, closed },
      });
      return asArray(raw)
        .map((row) => normalizeMarket(row))
        .filter((m): m is MarketInfo => m !== null);
    };
    const ids = [...new Set(conditionIds.map((c) => c.toLowerCase()))];
    for (let i = 0; i < ids.length; i += 20) {
      const chunk = ids.slice(i, i + 20);
      const open = await fetchChunk(chunk, undefined);
      out.push(...open);
      const found = new Set(open.map((m) => m.conditionId));
      const missing = chunk.filter((c) => !found.has(c));
      if (missing.length > 0) out.push(...(await fetchChunk(missing, true)));
    }
    return out;
  }

  /** All leagues (GET /sports): code, name, series ids, tag ids. */
  async getSports(): Promise<SportsLeagueRow[]> {
    const raw = await this.http.request(this.baseUrl, { path: "/sports" });
    const list = (v: unknown) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    return asArray(raw).flatMap((r) => {
      if (!r || typeof r !== "object") return [];
      const o = r as Record<string, unknown>;
      if (typeof o.sport !== "string" || o.sport === "") return [];
      return [{ code: o.sport.toLowerCase(), name: typeof o.name === "string" && o.name ? o.name : o.sport, seriesIds: list(o.series), tagIds: list(o.tags) }];
    });
  }

  /** Teams of a league (GET /teams?league=…), paginated. */
  async getTeams(league: string, maxTeams = 400): Promise<TeamRow[]> {
    const out: TeamRow[] = [];
    const page = 200;
    for (let offset = 0; offset < maxTeams; offset += page) {
      const raw = await this.http.request(this.baseUrl, { path: "/teams", query: { league, limit: page, offset } });
      const rows = asArray(raw);
      for (const r of rows) {
        if (!r || typeof r !== "object") continue;
        const o = r as Record<string, unknown>;
        if (typeof o.name !== "string" || o.name.trim() === "") continue;
        out.push({ name: o.name.trim(), alias: typeof o.alias === "string" && o.alias.trim() ? o.alias.trim() : null });
      }
      if (rows.length < page) break;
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

export type LeaderboardOrder = "PNL" | "VOLUME";
export type LeaderboardPeriod = "day" | "week" | "month" | "all";
export type LeaderboardRow = NonNullable<ReturnType<typeof normalizeLeaderboardRow>>;

export interface Page<T> {
  rows: T[];
  nextCursor: string | null;
}

/** Extracts `pagination.next_cursor` from a Data API v2 envelope. */
export function nextCursorOf(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const p = (raw as Record<string, unknown>).pagination;
  if (!p || typeof p !== "object") return null;
  const c = (p as Record<string, unknown>).next_cursor ?? (p as Record<string, unknown>).nextCursor;
  return typeof c === "string" && c !== "" ? c : null;
}

/**
 * Data API v2 client (https://data-api.polymarket.com/v2/…).
 * v2 wraps payloads in `data`, paginates with opaque cursors (offset is
 * rejected with HTTP 400) and answers in snake_case.
 */
export class DataApiClient {
  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
  ) {}

  /**
   * Leaderboard page. `all` is the realized-only lifetime ledger; `volume` is in shares.
   * A cursor pins the board it was minted on, so follow-up pages send only the cursor.
   */
  async getLeaderboardPage(orderBy: LeaderboardOrder, timePeriod: LeaderboardPeriod, limit: number, cursor?: string | null): Promise<Page<LeaderboardRow>> {
    const raw = await this.http.request(this.baseUrl, {
      path: "/v2/leaderboard",
      query: cursor ? { cursor } : { time_period: timePeriod, sort_by: orderBy, category: "overall", limit },
    });
    return {
      rows: asArray(raw)
        .map(normalizeLeaderboardRow)
        .filter((r): r is LeaderboardRow => r !== null),
      nextCursor: nextCursorOf(raw),
    };
  }

  /**
   * Global trade feed (newest first, keyset walk on block_timestamp + sequence_id).
   * With minCash the feed is filtered by USDC size.
   *
   * A /v2/trades cursor carries only its seek anchor and page size, NOT the filters:
   * every page must re-send the same filters, otherwise the walk silently continues on
   * the unfiltered feed (all trades ≥ $0.01, taker side only). `limit` is ignored once a
   * cursor is given (the cursor's page size wins), so it is sent only on the first page.
   */
  async getTrades(params: { limit: number; cursor?: string | null; minCash?: number; user?: string; conditions?: string[]; takerOnly?: boolean }): Promise<Page<NormalizedTrade>> {
    const raw = await this.http.request(this.baseUrl, {
      path: "/v2/trades",
      query: {
        cursor: params.cursor || undefined,
        limit: params.cursor ? undefined : params.limit,
        taker_only: params.takerOnly ?? false,
        filter_type: params.minCash !== undefined ? "CASH" : undefined,
        filter_amount: params.minCash,
        user: params.user,
        condition: params.conditions?.slice(0, 20).join(","),
      },
    });
    return {
      rows: asArray(raw)
        .map((r) => normalizeTrade(r, "trades"))
        .filter((t): t is NormalizedTrade => t !== null),
      nextCursor: nextCursorOf(raw),
    };
  }

  /** Per-wallet on-chain activity (TRADE rows only), newest first. */
  async getActivity(user: string, params: { limit: number; start?: number }): Promise<NormalizedTrade[]> {
    const raw = await this.http.request(this.baseUrl, {
      path: "/v2/activity",
      query: { user, type: "TRADE", limit: params.limit, start: params.start, sort_by: "TIMESTAMP", sort_direction: "DESC" },
    });
    return asArray(raw)
      .map((r) => normalizeTrade(r, "activity"))
      .filter((t): t is NormalizedTrade => t !== null);
  }

  /**
   * Closed positions, most recent first (sort by last_event_at). Sorting by
   * time — not by PnL — keeps a truncated history unbiased for win rate.
   */
  async getClosedPositions(user: string, maxPositions: number): Promise<{ positions: ClosedPosition[]; truncated: boolean }> {
    const positions: ClosedPosition[] = [];
    let cursor: string | null = null;
    const pageSize = Math.min(1000, Math.max(1, maxPositions));
    do {
      const raw: unknown = await this.http.request(this.baseUrl, {
        path: "/v2/positions",
        query: cursor ? { cursor } : { user, status: "CLOSED", sort_by: "TIMESTAMP", sort_direction: "DESC", limit: pageSize },
      });
      for (const r of asArray(raw)) {
        const p = normalizeClosedPosition(r, user);
        if (p) positions.push(p);
      }
      cursor = nextCursorOf(raw);
    } while (cursor && positions.length < maxPositions);
    return { positions: positions.slice(0, maxPositions), truncated: cursor !== null };
  }

  async getPositions(user: string, limit = 500): Promise<OpenPosition[]> {
    const raw = await this.http.request(this.baseUrl, {
      path: "/v2/positions",
      query: { user, status: "OPEN", limit },
    });
    return asArray(raw)
      .map((r) => normalizeOpenPosition(r, user))
      .filter((p): p is OpenPosition => p !== null);
  }
}

/** CLOB public read endpoints: order book, midpoints, last trade price. */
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
  leaderboardPage(orderBy: LeaderboardOrder, period: LeaderboardPeriod, limit: number, cursor: string | null): Promise<Page<LeaderboardRow>>;
  recentLargeTrades(minCash: number, limit: number, cursor: string | null): Promise<Page<NormalizedTrade>>;
  walletActivity(wallet: string, sinceTs: number | undefined, limit: number): Promise<NormalizedTrade[]>;
  closedPositions(wallet: string, max: number): Promise<{ positions: ClosedPosition[]; truncated: boolean }>;
  openPositions(wallet: string): Promise<OpenPosition[]>;
  markets(conditionIds: readonly string[]): Promise<MarketInfo[]>;
  book(tokenId: string): Promise<BookSnapshot | null>;
  midpoints(tokenIds: readonly string[]): Promise<Map<string, number>>;
  lastTradePrice(tokenId: string): Promise<number | null>;
  sportsLeagues(): Promise<SportsLeagueRow[]>;
  teams(league: string): Promise<TeamRow[]>;
}

export class PolymarketProvider implements MarketDataProvider {
  readonly gamma: GammaClient;
  readonly data: DataApiClient;
  readonly clob: ClobClient;

  constructor(http: HttpClient, cfg: Pick<Config, "GAMMA_API_URL" | "DATA_API_URL" | "CLOB_API_URL">) {
    this.gamma = new GammaClient(http, cfg.GAMMA_API_URL);
    this.data = new DataApiClient(http, cfg.DATA_API_URL);
    this.clob = new ClobClient(http, cfg.CLOB_API_URL);
  }

  leaderboardPage(orderBy: LeaderboardOrder, period: LeaderboardPeriod, limit: number, cursor: string | null) {
    return this.data.getLeaderboardPage(orderBy, period, limit, cursor);
  }
  recentLargeTrades(minCash: number, limit: number, cursor: string | null) {
    return this.data.getTrades({ minCash, limit, cursor, takerOnly: false });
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
  sportsLeagues() {
    return this.gamma.getSports();
  }
  teams(league: string) {
    return this.gamma.getTeams(league);
  }
}
