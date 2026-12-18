import { toNumber } from "../../utils/json.js";
import type { HttpClient } from "../../utils/http.js";
import type {
  AccountSnapshot,
  Candle,
  CandleInterval,
  DerivativesSnapshot,
  FundingPoint,
  OiPoint,
  PerpFill,
  PerpPosition,
  Portfolio,
  PortfolioSeries,
  SeriesPoint,
} from "../types.js";
import type { CandleSource, DerivativesSource } from "./source.js";

/**
 * Hyperliquid public Info API: POST {base}/info with a JSON body. No key needed.
 * Used for (a) perp market data as a fallback to Binance and (b) public account
 * data of watched addresses (positions, fills, portfolio history).
 * Limits: 1200 weight/min per IP; userFillsByTime returns ≤2000 fills per call
 * and only the 10 000 most recent fills are reachable; candleSnapshot ≤5000 candles.
 */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const INTERVAL_MS: Record<CandleInterval, number> = { "5m": 300_000, "1h": 3_600_000 };

/** Perp coins only: spot pairs are "@123" or "PURR/USDC". */
export const isPerpCoin = (coin: string): boolean => !coin.startsWith("@") && !coin.includes("/");

export function parseFill(r: unknown): PerpFill | null {
  if (!isObj(r) || typeof r.coin !== "string" || !isPerpCoin(r.coin)) return null;
  const px = toNumber(r.px);
  const sz = toNumber(r.sz);
  const time = toNumber(r.time);
  if (px === null || sz === null || time === null) return null;
  return {
    coin: r.coin,
    px,
    sz,
    side: r.side === "A" ? "A" : "B",
    time,
    dir: typeof r.dir === "string" ? r.dir : "",
    startPosition: toNumber(r.startPosition) ?? 0,
    closedPnl: toNumber(r.closedPnl) ?? 0,
    fee: toNumber(r.fee) ?? 0,
    oid: toNumber(r.oid) ?? 0,
    tid: toNumber(r.tid) ?? 0,
    ...(typeof r.crossed === "boolean" ? { crossed: r.crossed } : {}),
  };
}

export function parseClearinghouseState(raw: unknown): AccountSnapshot {
  if (!isObj(raw) || !isObj(raw.marginSummary)) throw new Error("clearinghouseState: unexpected response shape");
  const positions: PerpPosition[] = [];
  for (const ap of Array.isArray(raw.assetPositions) ? raw.assetPositions : []) {
    const p = isObj(ap) && isObj(ap.position) ? ap.position : null;
    if (!p || typeof p.coin !== "string") continue;
    const size = toNumber(p.szi);
    if (size === null || size === 0) continue;
    const lev = isObj(p.leverage) ? toNumber(p.leverage.value) : null;
    positions.push({
      coin: p.coin,
      size,
      entryPx: toNumber(p.entryPx),
      positionValue: Math.abs(toNumber(p.positionValue) ?? 0),
      unrealizedPnl: toNumber(p.unrealizedPnl),
      returnOnEquity: toNumber(p.returnOnEquity),
      leverage: lev,
      liquidationPx: toNumber(p.liquidationPx),
      marginUsed: toNumber(p.marginUsed),
    });
  }
  return {
    time: toNumber(raw.time) ?? Date.now(),
    accountValue: toNumber(raw.marginSummary.accountValue) ?? 0,
    totalNotional: toNumber(raw.marginSummary.totalNtlPos) ?? 0,
    positions,
  };
}

function parseSeries(raw: unknown): SeriesPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: SeriesPoint[] = [];
  for (const p of raw) {
    if (!Array.isArray(p)) continue;
    const ts = toNumber(p[0]);
    const v = toNumber(p[1]);
    if (ts !== null && v !== null) out.push([ts, v]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

export function parsePortfolio(raw: unknown): Portfolio {
  if (!Array.isArray(raw)) throw new Error("portfolio: unexpected response shape");
  const out: Portfolio = {};
  for (const entry of raw) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || !isObj(entry[1])) continue;
    const key = entry[0] as keyof Portfolio;
    const s: PortfolioSeries = {
      accountValue: parseSeries(entry[1].accountValueHistory),
      pnl: parseSeries(entry[1].pnlHistory),
      volume: toNumber(entry[1].vlm),
    };
    out[key] = s;
  }
  return out;
}

export class HyperliquidClient {
  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
  ) {}

  info(body: Record<string, unknown>): Promise<unknown> {
    return this.http.request(this.baseUrl, { method: "POST", path: "/info", body });
  }

  async clearinghouseState(user: string): Promise<AccountSnapshot> {
    return parseClearinghouseState(await this.info({ type: "clearinghouseState", user }));
  }

  async portfolio(user: string): Promise<Portfolio> {
    return parsePortfolio(await this.info({ type: "portfolio", user }));
  }

  /** Deposits, withdrawals and transfers (not trading PnL). */
  async ledgerUpdates(user: string, startTime: number): Promise<unknown[]> {
    const raw = await this.info({ type: "userNonFundingLedgerUpdates", user, startTime });
    return Array.isArray(raw) ? raw : [];
  }

  /** Funding paid / received on perpetual positions. */
  async fundingPayments(user: string, startTime: number): Promise<unknown[]> {
    const raw = await this.info({ type: "userFunding", user, startTime });
    return Array.isArray(raw) ? raw : [];
  }

  /**
   * Fills since `startTime`, oldest first, paginated by time. `truncated` is set
   * when the page cap was hit while more data remained.
   */
  async fillsSince(user: string, startTime: number, maxPages: number): Promise<{ fills: PerpFill[]; truncated: boolean }> {
    const byTid = new Map<string, PerpFill>();
    let cursor = startTime;
    let truncated = false;
    for (let page = 0; page < maxPages; page++) {
      const raw = await this.info({ type: "userFillsByTime", user, startTime: cursor, aggregateByTime: false });
      if (!Array.isArray(raw)) throw new Error("userFillsByTime: unexpected response shape");
      let maxTime = cursor;
      for (const r of raw) {
        const f = parseFill(r);
        if (f) byTid.set(`${f.tid}:${f.time}:${f.oid}`, f);
        const t = isObj(r) ? toNumber(r.time) : null;
        if (t !== null && t > maxTime) maxTime = t;
      }
      if (raw.length < 2000) {
        truncated = false;
        break;
      }
      truncated = true;
      if (maxTime <= cursor) break;
      cursor = maxTime; // fills at exactly maxTime are de-duplicated by key
    }
    return { fills: [...byTid.values()].sort((a, b) => a.time - b.time), truncated };
  }
}

/* ------------------------------------------------------------------ */
/* Market data adapters                                                */
/* ------------------------------------------------------------------ */

export class HyperliquidCandles implements CandleSource {
  readonly id = "hyperliquid";
  constructor(
    private readonly client: HyperliquidClient,
    private readonly now: () => number = Date.now,
  ) {}

  async candles(asset: string, interval: CandleInterval, limit: number): Promise<Candle[]> {
    const end = this.now();
    const start = end - Math.min(limit, 5000) * INTERVAL_MS[interval];
    const raw = await this.client.info({ type: "candleSnapshot", req: { coin: asset, interval, startTime: start, endTime: end } });
    if (!Array.isArray(raw)) throw new Error("candleSnapshot: unexpected response shape");
    const out: Candle[] = [];
    for (const r of raw) {
      if (!isObj(r)) continue;
      const openTime = toNumber(r.t);
      const closeTime = toNumber(r.T);
      const open = toNumber(r.o);
      const high = toNumber(r.h);
      const low = toNumber(r.l);
      const close = toNumber(r.c);
      const volume = toNumber(r.v);
      if (openTime === null || closeTime === null || open === null || high === null || low === null || close === null || volume === null || close <= 0) continue;
      out.push({ openTime, closeTime, open, high, low, close, volume, quoteVolume: null, takerBuyVolume: null });
    }
    return out.sort((a, b) => a.openTime - b.openTime);
  }
}

export class HyperliquidDerivatives implements DerivativesSource {
  readonly id = "hyperliquid";
  /** metaAndAssetCtxs covers every coin: fetched once per run. */
  private ctxs: Promise<Map<string, Record<string, unknown>>> | null = null;

  constructor(
    private readonly client: HyperliquidClient,
    private readonly now: () => number = Date.now,
  ) {}

  private assetCtxs(): Promise<Map<string, Record<string, unknown>>> {
    this.ctxs ??= this.client.info({ type: "metaAndAssetCtxs" }).then((raw) => {
      if (!Array.isArray(raw) || !isObj(raw[0]) || !Array.isArray(raw[0].universe) || !Array.isArray(raw[1])) {
        throw new Error("metaAndAssetCtxs: unexpected response shape");
      }
      const universe = raw[0].universe as unknown[];
      const ctxs = raw[1] as unknown[];
      const map = new Map<string, Record<string, unknown>>();
      universe.forEach((u, i) => {
        const ctx = ctxs[i];
        if (isObj(u) && typeof u.name === "string" && isObj(ctx)) map.set(u.name, ctx);
      });
      return map;
    });
    this.ctxs.catch(() => {
      this.ctxs = null;
    });
    return this.ctxs;
  }

  async snapshot(asset: string): Promise<DerivativesSnapshot> {
    const ctx = (await this.assetCtxs()).get(asset);
    if (!ctx) throw new Error(`metaAndAssetCtxs: no perp for ${asset}`);
    const hourly = toNumber(ctx.funding);
    return {
      ts: this.now(),
      markPrice: toNumber(ctx.markPx),
      indexPrice: toNumber(ctx.oraclePx),
      fundingRate8h: hourly === null ? null : hourly * 8,
      fundingIntervalHours: 1,
      nextFundingTime: null,
      openInterest: toNumber(ctx.openInterest),
    };
  }

  async fundingHistory(asset: string, sinceMs: number): Promise<FundingPoint[]> {
    // ≤500 rows per response: hourly funding → ~20 days per page; two pages cover 30 days.
    const out: FundingPoint[] = [];
    let cursor = sinceMs;
    for (let page = 0; page < 2; page++) {
      const raw = await this.client.info({ type: "fundingHistory", coin: asset, startTime: cursor });
      if (!Array.isArray(raw)) throw new Error("fundingHistory: unexpected response shape");
      let maxTs = cursor;
      for (const r of raw) {
        if (!isObj(r)) continue;
        const ts = toNumber(r.time);
        const rate = toNumber(r.fundingRate);
        if (ts === null || rate === null) continue;
        out.push({ ts, rate8h: rate * 8 });
        if (ts > maxTs) maxTs = ts;
      }
      if (raw.length < 500 || maxTs <= cursor) break;
      cursor = maxTs + 1;
    }
    return out.sort((a, b) => a.ts - b.ts);
  }

  /** Hyperliquid has no public OI history: the caller uses its own snapshots. */
  async openInterestHistory(): Promise<OiPoint[] | null> {
    return null;
  }
}
