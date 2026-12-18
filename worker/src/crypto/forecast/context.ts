import type { HttpClient } from "../../utils/http.js";
import { errorMessage } from "../../utils/logger.js";
import { toNumber } from "../../utils/json.js";
import { symbolOf } from "../sources/binance.js";
import type { Bar } from "./series.js";

/**
 * Context modules B, C, E, F, G and cross-venue checks. They are fetched with
 * per-module TTLs, shown in the Mini App and snapshotted hourly so a future model
 * can be trained on them. They do NOT change forecast probabilities until a
 * walk-forward test on the accumulated history shows they help.
 */

export type ModuleId = "derivatives" | "orderflow" | "crossVenue" | "macro" | "onchain" | "news";

export const MODULE_TTL_MS: Record<ModuleId, number> = {
  derivatives: 10 * 60_000,
  orderflow: 4 * 60_000,
  crossVenue: 4 * 60_000,
  macro: 30 * 60_000,
  onchain: 30 * 60_000,
  news: 30 * 60_000,
};

export interface Endpoints {
  binanceVision: string;
  okx: string;
  hyperliquid: string;
  coinbase: string;
  coingecko: string;
  fred: string;
  fearGreed: string;
  mempool: string;
  stablecoins: string;
  ethRpc: string;
  solRpc: string;
  rss: Array<{ source: string; base: string; path: string }>;
}

export const DEFAULT_ENDPOINTS: Endpoints = {
  binanceVision: "https://data-api.binance.vision",
  okx: "https://www.okx.com",
  hyperliquid: "https://api.hyperliquid.xyz",
  coinbase: "https://api.exchange.coinbase.com",
  coingecko: "https://api.coingecko.com",
  fred: "https://fred.stlouisfed.org",
  fearGreed: "https://api.alternative.me",
  mempool: "https://mempool.space",
  stablecoins: "https://stablecoins.llama.fi",
  ethRpc: "https://ethereum-rpc.publicnode.com",
  solRpc: "https://api.mainnet-beta.solana.com",
  rss: [
    { source: "CoinDesk", base: "https://www.coindesk.com", path: "/arc/outboundfeeds/rss/" },
    { source: "Cointelegraph", base: "https://cointelegraph.com", path: "/rss" },
  ],
};

// ---------------------------------------------------------------- types

export interface OkxDerivatives {
  oiUsd: number | null;
  oiChange1hPct: number | null;
  oiChange4hPct: number | null;
  /** Current-period funding rate (per 8h). */
  funding8h: number | null;
  nextFundingTime: number | null;
  /** Long/short account ratio (OKX contract accounts). */
  longShortRatio: number | null;
  /** Taker buy share of contract volume over the last hour (0..1). */
  takerBuyShare1h: number | null;
  /** Filled liquidations in the last hour, USD. null when unavailable. */
  liquidations1h: { longUsd: number; shortUsd: number; count: number; coveredMinutes: number } | null;
}

export interface HlDerivatives {
  /** Hourly funding rate. */
  funding1h: number | null;
  oiUsd: number | null;
  markPx: number | null;
  /** (mark − oracle) / oracle. */
  premium: number | null;
}

export interface AssetDerivatives {
  okx: OkxDerivatives | null;
  hyperliquid: HlDerivatives | null;
}

export interface AssetOrderflow {
  /** Binance spot book: USD resting within ±0.5% / ±1% of mid. */
  bidUsd05: number;
  askUsd05: number;
  bidUsd1: number;
  askUsd1: number;
  /** (bid − ask) / (bid + ask) within ±1%. Snapshot only: orders can be pulled at any time. */
  imbalance1: number;
  spreadBps: number;
  /** From the last 1000 aggregated trades. */
  trades: { windowSec: number; buyShare: number; largeCount: number; largeBuyUsd: number; largeSellUsd: number; largeThresholdUsd: number };
  /** Cumulative volume delta over the last hour (taker buy − taker sell, USD) from 5m candles. */
  cvd1hUsd: number | null;
  /** CVD and price disagree (heavy one-sided taker flow, price barely moved). */
  absorption: "buy_absorbed" | "sell_absorbed" | null;
}

export interface AssetCrossVenue {
  binance: number | null;
  coinbaseUsd: number | null;
  usdtUsd: number | null;
  /** Coinbase USD price vs Binance USDT price converted to USD, in basis points. */
  coinbasePremiumBps: number | null;
  hyperliquidMark: number | null;
  /** Largest absolute divergence among venues, %. */
  maxDivergencePct: number | null;
}

export interface MacroContext {
  totalMarketCapUsd: number | null;
  marketCapChange24hPct: number | null;
  btcDominance: number | null;
  ethDominance: number | null;
  fearGreed: { value: number; label: string; date: number } | null;
  dollarIndex: { value: number; date: string; change5Pct: number | null } | null;
  us10y: { value: number; date: string; change5: number | null } | null;
  ethBtc: { value: number; change7dPct: number | null } | null;
  /** 30-day correlation of daily returns with BTC. */
  correlations: Record<string, number | null>;
}

export interface OnchainContext {
  btcFeeSatVb: number | null;
  ethGasGwei: number | null;
  solTps: number | null;
  stablecoinsUsd: number | null;
  stablecoinsChange1dPct: number | null;
  stablecoinsChange7dPct: number | null;
}

export interface NewsItem {
  title: string;
  link: string;
  source: string;
  publishedAt: number;
  assets: string[];
  tags: string[];
}

export interface ModuleStatus {
  updatedAt: number | null;
  error: string | null;
}

export interface ContextSnapshot {
  t: number;
  asset: string;
  price: number | null;
  okxOiUsd: number | null;
  okxFunding8h: number | null;
  okxLongShort: number | null;
  okxTakerBuyShare: number | null;
  liqLongUsd1h: number | null;
  liqShortUsd1h: number | null;
  hlFunding1h: number | null;
  hlOiUsd: number | null;
  bookImbalance1: number | null;
  spreadBps: number | null;
  coinbasePremiumBps: number | null;
  btcDominance: number | null;
  fearGreed: number | null;
  stablecoinsUsd: number | null;
  /** Binance spot book depth within ±1% of mid (bid + ask, USD). Optional: absent in older snapshots. */
  bookDepthUsd1?: number | null;
  /** Large spot trades in the sampled window: buy − sell (USD). */
  largeTradeNetUsd?: number | null;
  totalMarketCapUsd?: number | null;
}

export interface ContextFile {
  version: 1;
  status: Partial<Record<ModuleId, ModuleStatus>>;
  derivatives: Record<string, AssetDerivatives>;
  orderflow: Record<string, AssetOrderflow>;
  crossVenue: Record<string, AssetCrossVenue>;
  macro: MacroContext | null;
  onchain: OnchainContext | null;
  news: NewsItem[];
  /** Hourly snapshots (90 days) for future training. */
  history: ContextSnapshot[];
  /** OKX contract sizes (base units per contract), refreshed daily. */
  okxContracts: { fetchedAt: number; ctVal: Record<string, number> } | null;
}

export const emptyContext = (): ContextFile => ({ version: 1, status: {}, derivatives: {}, orderflow: {}, crossVenue: {}, macro: null, onchain: null, news: [], history: [], okxContracts: null });

export function validateContextFile(raw: unknown): ContextFile {
  const f = raw as Partial<ContextFile> | null;
  if (!f || f.version !== 1 || !Array.isArray(f.history) || typeof f.status !== "object") throw new Error("crypto-context: invalid structure");
  return { ...emptyContext(), ...f } as ContextFile;
}

// ---------------------------------------------------------------- helpers

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const okxData = (raw: unknown): unknown[] => {
  const o = obj(raw);
  if (o.code !== "0") throw new Error(`OKX code ${String(o.code)}: ${String(o.msg ?? "")}`);
  return arr(o.data);
};
const pctChange = (a: number | null, b: number | null) => (a !== null && b !== null && b !== 0 ? ((a - b) / b) * 100 : null);

// ---------------------------------------------------------------- derivatives (B)

export function parseOkxLiquidations(raw: unknown, ctVal: number, now: number): OkxDerivatives["liquidations1h"] {
  const details = okxData(raw).flatMap((d) => arr(obj(d).details));
  if (details.length === 0) return { longUsd: 0, shortUsd: 0, count: 0, coveredMinutes: 0 };
  let longUsd = 0;
  let shortUsd = 0;
  let count = 0;
  let oldest = now;
  for (const d of details) {
    const o = obj(d);
    const ts = toNumber(o.ts);
    const px = toNumber(o.bkPx);
    const sz = toNumber(o.sz);
    if (ts === null || px === null || sz === null) continue;
    oldest = Math.min(oldest, ts);
    if (now - ts > 3_600_000) continue;
    const usd = sz * ctVal * px;
    // posSide "long" (or side "sell" in net mode) = a long position was liquidated.
    const isLong = o.posSide === "long" || (o.posSide !== "short" && o.side === "sell");
    if (isLong) longUsd += usd;
    else shortUsd += usd;
    count++;
  }
  return { longUsd, shortUsd, count, coveredMinutes: Math.min(60, Math.round((now - oldest) / 60_000)) };
}

async function okxContracts(http: HttpClient, ep: Endpoints, assets: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const a of assets) {
    const rows = okxData(await http.request(ep.okx, { path: "/api/v5/public/instruments", query: { instType: "SWAP", instId: `${a}-USDT-SWAP` } }));
    const v = toNumber(obj(rows[0]).ctVal);
    if (v !== null) out[a] = v;
  }
  return out;
}

async function okxDerivatives(http: HttpClient, ep: Endpoints, asset: string, ctVal: number | null, now: number): Promise<OkxDerivatives> {
  const inst = `${asset}-USDT-SWAP`;
  const [oiHist, funding, ls, taker, liq] = await Promise.allSettled([
    http.request(ep.okx, { path: "/api/v5/rubik/stat/contracts/open-interest-history", query: { instId: inst, period: "5m", limit: 60 } }),
    http.request(ep.okx, { path: "/api/v5/public/funding-rate", query: { instId: inst } }),
    http.request(ep.okx, { path: "/api/v5/rubik/stat/contracts/long-short-account-ratio", query: { ccy: asset, period: "5m" } }),
    http.request(ep.okx, { path: "/api/v5/rubik/stat/taker-volume", query: { ccy: asset, instType: "CONTRACTS", period: "5m" } }),
    http.request(ep.okx, { path: "/api/v5/public/liquidation-orders", query: { instType: "SWAP", uly: `${asset}-USDT`, state: "filled" } }),
  ]);
  const val = <T>(r: PromiseSettledResult<unknown>, f: (raw: unknown) => T): T | null => {
    if (r.status !== "fulfilled") return null;
    try {
      return f(r.value);
    } catch {
      return null;
    }
  };
  // Rows newest first: [ts, oi, oiCcy, oiUsd].
  const oi = val(oiHist, (raw) => okxData(raw).map((r) => ({ t: toNumber(arr(r)[0]) ?? 0, usd: toNumber(arr(r)[3]) })));
  const oiAt = (ago: number) => {
    if (!oi?.length) return null;
    const t0 = (oi[0] as { t: number }).t - ago;
    const row = oi.find((r) => r.t <= t0);
    return row && Math.abs(row.t - t0) <= 10 * 60_000 ? row.usd : null;
  };
  const f = val(funding, (raw) => obj(okxData(raw)[0]));
  const takerRows = val(taker, (raw) => okxData(raw).slice(0, 12).map((r) => ({ sell: toNumber(arr(r)[1]) ?? 0, buy: toNumber(arr(r)[2]) ?? 0 })));
  const tBuy = takerRows?.reduce((s, r) => s + r.buy, 0) ?? 0;
  const tSell = takerRows?.reduce((s, r) => s + r.sell, 0) ?? 0;
  const failures = [oiHist, funding, ls, taker, liq].filter((r) => r.status === "rejected").length;
  if (failures === 5) throw new Error(errorMessage((oiHist as PromiseRejectedResult).reason));
  return {
    oiUsd: oi?.[0]?.usd ?? null,
    oiChange1hPct: pctChange(oi?.[0]?.usd ?? null, oiAt(3_600_000)),
    oiChange4hPct: pctChange(oi?.[0]?.usd ?? null, oiAt(4 * 3_600_000)),
    funding8h: f ? toNumber(f.fundingRate) : null,
    nextFundingTime: f ? toNumber(f.fundingTime) : null,
    longShortRatio: val(ls, (raw) => toNumber(arr(okxData(raw)[0])[1])),
    takerBuyShare1h: tBuy + tSell > 0 ? tBuy / (tBuy + tSell) : null,
    liquidations1h: ctVal === null ? null : val(liq, (raw) => parseOkxLiquidations(raw, ctVal, now)),
  };
}

export function parseHlContexts(raw: unknown, assets: string[]): Record<string, HlDerivatives> {
  const [meta, ctxs] = arr(raw);
  const universe = arr(obj(meta).universe);
  const out: Record<string, HlDerivatives> = {};
  universe.forEach((u, i) => {
    const name = String(obj(u).name ?? "");
    if (!assets.includes(name)) return;
    const c = obj(arr(ctxs)[i]);
    const mark = toNumber(c.markPx);
    const oracle = toNumber(c.oraclePx);
    const oi = toNumber(c.openInterest);
    out[name] = {
      funding1h: toNumber(c.funding),
      oiUsd: oi !== null && mark !== null ? oi * mark : null,
      markPx: mark,
      premium: mark !== null && oracle ? (mark - oracle) / oracle : null,
    };
  });
  return out;
}

// ---------------------------------------------------------------- order flow (C)

const LARGE_TRADE_USD: Record<string, number> = { BTC: 250_000, ETH: 100_000, SOL: 50_000 };

export function bookStats(raw: unknown): Pick<AssetOrderflow, "bidUsd05" | "askUsd05" | "bidUsd1" | "askUsd1" | "imbalance1" | "spreadBps"> {
  const o = obj(raw);
  const side = (k: string) => arr(o[k]).map((l) => [toNumber(arr(l)[0]) ?? 0, toNumber(arr(l)[1]) ?? 0] as const);
  const bids = side("bids");
  const asks = side("asks");
  const bb = bids[0]?.[0];
  const ba = asks[0]?.[0];
  if (!bb || !ba) throw new Error("depth: empty book");
  const mid = (bb + ba) / 2;
  const sum = (levels: ReadonlyArray<readonly [number, number]>, within: number, below: boolean) =>
    levels.filter(([p]) => (below ? p >= mid * (1 - within) : p <= mid * (1 + within))).reduce((s, [p, q]) => s + p * q, 0);
  const bid1 = sum(bids, 0.01, true);
  const ask1 = sum(asks, 0.01, false);
  return {
    bidUsd05: sum(bids, 0.005, true),
    askUsd05: sum(asks, 0.005, false),
    bidUsd1: bid1,
    askUsd1: ask1,
    imbalance1: bid1 + ask1 > 0 ? (bid1 - ask1) / (bid1 + ask1) : 0,
    spreadBps: ((ba - bb) / mid) * 10_000,
  };
}

export function tradeStats(raw: unknown, largeUsd: number): AssetOrderflow["trades"] {
  const trades = arr(raw).map((t) => {
    const o = obj(t);
    return { p: toNumber(o.p) ?? 0, q: toNumber(o.q) ?? 0, t: toNumber(o.T) ?? 0, sellerMaker: o.m === true };
  });
  if (trades.length === 0) return { windowSec: 0, buyShare: 0.5, largeCount: 0, largeBuyUsd: 0, largeSellUsd: 0, largeThresholdUsd: largeUsd };
  let buy = 0;
  let total = 0;
  let largeCount = 0;
  let largeBuy = 0;
  let largeSell = 0;
  for (const t of trades) {
    const usd = t.p * t.q;
    total += usd;
    // m = true → buyer is the maker → the aggressor sold.
    if (!t.sellerMaker) buy += usd;
    if (usd >= largeUsd) {
      largeCount++;
      if (t.sellerMaker) largeSell += usd;
      else largeBuy += usd;
    }
  }
  const ts = trades.map((t) => t.t);
  return {
    windowSec: Math.round((Math.max(...ts) - Math.min(...ts)) / 1000),
    buyShare: total > 0 ? buy / total : 0.5,
    largeCount,
    largeBuyUsd: largeBuy,
    largeSellUsd: largeSell,
    largeThresholdUsd: largeUsd,
  };
}

/** CVD over the last 12 closed 5m bars and an absorption flag. */
export function cvdFromBars(bars5m: readonly Bar[]): Pick<AssetOrderflow, "cvd1hUsd" | "absorption"> {
  const w = bars5m.slice(-12);
  if (w.length < 12 || w.some((b) => !Number.isFinite(b.tb))) return { cvd1hUsd: null, absorption: null };
  const cvd = w.reduce((s, b) => s + (2 * b.tb - b.v) * b.c, 0);
  const vol = w.reduce((s, b) => s + b.v * b.c, 0);
  const move = Math.log((w[w.length - 1] as Bar).c / (w[0] as Bar).o);
  // σ of 5m returns over the window as the yardstick for "barely moved".
  const rets = w.map((b) => Math.log(b.c / b.o));
  const sd = Math.sqrt(rets.reduce((s, r) => s + r * r, 0) / rets.length) * Math.sqrt(12);
  const imb = vol > 0 ? cvd / vol : 0;
  let absorption: AssetOrderflow["absorption"] = null;
  if (imb > 0.15 && move <= 0.25 * sd) absorption = "buy_absorbed";
  if (imb < -0.15 && move >= -0.25 * sd) absorption = "sell_absorbed";
  return { cvd1hUsd: cvd, absorption };
}

// ---------------------------------------------------------------- macro (F), on-chain (E), news (G)

export function parseFredCsv(text: string): Array<{ date: string; value: number }> {
  return text
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => l.split(","))
    .flatMap(([d, v]) => (d && v && v.trim() !== "." && Number.isFinite(Number(v)) ? [{ date: d, value: Number(v) }] : []));
}

export function correlation(a: readonly number[], b: readonly number[]): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 10) return null;
  const x = a.slice(-n);
  const y = b.slice(-n);
  const mx = x.reduce((s, v) => s + v, 0) / n;
  const my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += ((x[i] as number) - mx) * ((y[i] as number) - my);
    sxx += ((x[i] as number) - mx) ** 2;
    syy += ((y[i] as number) - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/** Daily log returns aligned by bar time (only days present in both series). */
export function alignedReturns(a: readonly Bar[], b: readonly Bar[], days: number): [number[], number[]] {
  const bm = new Map(b.map((x) => [x.t, x.c]));
  const ra: number[] = [];
  const rb: number[] = [];
  for (let i = Math.max(1, a.length - days); i < a.length; i++) {
    const cur = a[i] as Bar;
    const prev = a[i - 1] as Bar;
    const bc = bm.get(cur.t);
    const bp = bm.get(prev.t);
    if (bc === undefined || bp === undefined) continue;
    ra.push(Math.log(cur.c / prev.c));
    rb.push(Math.log(bc / bp));
  }
  return [ra, rb];
}

const NEWS_ASSETS: Record<string, RegExp> = {
  BTC: /\b(bitcoin|btc)\b/i,
  ETH: /\b(ethereum|ether|eth)\b/i,
  SOL: /\b(solana|sol)\b/i,
};
const NEWS_TAGS: Record<string, RegExp> = {
  regulation: /\b(sec|cftc|regulat\w*|lawsuit|ban|legislat\w*|congress|senate|court)\b/i,
  hack: /\b(hack\w*|exploit\w*|breach|stolen|drain\w*|attack)\b/i,
  listing: /\b(listing|lists|delist\w*)\b/i,
  etf: /\betf\w*\b/i,
  macro: /\b(fed|fomc|rate cut|rate hike|inflation|cpi|jobs report|treasury|powell|tariff\w*)\b/i,
  unlock: /\bunlock\w*\b/i,
};

export function parseRss(text: string, source: string): NewsItem[] {
  const items: NewsItem[] = [];
  for (const m of text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const body = m[1] ?? "";
    const pick = (tag: string) => {
      const r = body.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
      return (r?.[1] ?? "")
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/&amp;/g, "&")
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .trim();
    };
    const title = pick("title");
    const link = pick("link");
    const publishedAt = Date.parse(pick("pubDate"));
    if (!title || !Number.isFinite(publishedAt)) continue;
    items.push({
      title: title.slice(0, 300),
      link: /^https?:\/\//.test(link) ? link : "",
      source,
      publishedAt,
      assets: Object.entries(NEWS_ASSETS).filter(([, re]) => re.test(title)).map(([a]) => a),
      tags: Object.entries(NEWS_TAGS).filter(([, re]) => re.test(title)).map(([t]) => t),
    });
  }
  return items;
}

// ---------------------------------------------------------------- refresh

export interface ContextInput {
  http: HttpClient;
  endpoints?: Endpoints;
  assets: string[];
  now: number;
  /** Live 5m and 1d bars per asset (already fetched by the forecast runner). */
  bars: Record<string, { m5: Bar[]; d1: Bar[] }>;
  /** Ignore TTLs (CLI checks). */
  force?: boolean;
}

export async function refreshContext(file: ContextFile, input: ContextInput): Promise<{ refreshed: ModuleId[]; errors: Partial<Record<ModuleId, string>> }> {
  const ep = input.endpoints ?? DEFAULT_ENDPOINTS;
  const { http, assets, now } = input;
  const refreshed: ModuleId[] = [];
  const errors: Partial<Record<ModuleId, string>> = {};
  const due = (m: ModuleId) => input.force || now - (file.status[m]?.updatedAt ?? 0) >= MODULE_TTL_MS[m];
  const run = async (m: ModuleId, fn: () => Promise<void>) => {
    if (!due(m)) return;
    try {
      await fn();
      file.status[m] = { updatedAt: now, error: null };
      refreshed.push(m);
    } catch (err) {
      errors[m] = errorMessage(err);
      file.status[m] = { updatedAt: file.status[m]?.updatedAt ?? null, error: errorMessage(err) };
    }
  };

  // Derivatives first: the cross-venue check reuses the Hyperliquid mark price.
  await run("derivatives", async () => {
      if (!file.okxContracts || now - file.okxContracts.fetchedAt > 86_400_000) {
        file.okxContracts = { fetchedAt: now, ctVal: await okxContracts(http, ep, assets) };
      }
      const hl = parseHlContexts(await http.request(ep.hyperliquid, { method: "POST", path: "/info", body: { type: "metaAndAssetCtxs" } }).catch(() => null), assets);
      for (const a of assets) {
        let okx: OkxDerivatives | null = null;
        try {
          okx = await okxDerivatives(http, ep, a, file.okxContracts.ctVal[a] ?? null, now);
        } catch {
          okx = null;
        }
        file.derivatives[a] = { okx, hyperliquid: hl[a] ?? null };
      }
      if (assets.every((a) => !file.derivatives[a]?.okx && !file.derivatives[a]?.hyperliquid)) throw new Error("ни OKX, ни Hyperliquid не ответили");
  });
  await Promise.all([
    run("orderflow", async () => {
      let ok = 0;
      for (const a of assets) {
        try {
          const [depth, trades] = await Promise.all([
            http.request(ep.binanceVision, { path: "/api/v3/depth", query: { symbol: symbolOf(a), limit: 1000 } }),
            http.request(ep.binanceVision, { path: "/api/v3/aggTrades", query: { symbol: symbolOf(a), limit: 1000 } }),
          ]);
          file.orderflow[a] = { ...bookStats(depth), trades: tradeStats(trades, LARGE_TRADE_USD[a] ?? 100_000), ...cvdFromBars(input.bars[a]?.m5 ?? []) };
          ok++;
        } catch {
          delete file.orderflow[a];
        }
      }
      if (ok === 0) throw new Error("стакан и сделки Binance недоступны");
    }),
    run("crossVenue", async () => {
      const usdt = toNumber(obj(await http.request(ep.coinbase, { path: "/products/USDT-USD/ticker" }).catch(() => null)).price);
      const hl = file.derivatives;
      for (const a of assets) {
        const cb = toNumber(obj(await http.request(ep.coinbase, { path: `/products/${a}-USD/ticker` }).catch(() => null)).price);
        const m5 = input.bars[a]?.m5 ?? [];
        const bn = m5.length ? (m5[m5.length - 1] as Bar).c : null;
        const hlMark = hl[a]?.hyperliquid?.markPx ?? null;
        const bnUsd = bn !== null && usdt !== null ? bn * usdt : null;
        const prices = [bnUsd ?? bn, cb, hlMark].filter((x): x is number => x !== null);
        const maxDiv = prices.length >= 2 ? ((Math.max(...prices) - Math.min(...prices)) / Math.min(...prices)) * 100 : null;
        file.crossVenue[a] = {
          binance: bn,
          coinbaseUsd: cb,
          usdtUsd: usdt,
          coinbasePremiumBps: cb !== null && bnUsd !== null ? ((cb - bnUsd) / bnUsd) * 10_000 : null,
          hyperliquidMark: hlMark,
          maxDivergencePct: maxDiv,
        };
      }
    }),
    run("macro", async () => {
      const [global, fng, dxy, y10] = await Promise.allSettled([
        http.request(ep.coingecko, { path: "/api/v3/global" }),
        http.request(ep.fearGreed, { path: "/fng/", query: { limit: 1 } }),
        http.request(ep.fred, { path: "/graph/fredgraph.csv", query: { id: "DTWEXBGS" }, responseType: "text" }),
        http.request(ep.fred, { path: "/graph/fredgraph.csv", query: { id: "DGS10" }, responseType: "text" }),
      ]);
      const g = global.status === "fulfilled" ? obj(obj(global.value).data) : null;
      const f = fng.status === "fulfilled" ? obj(arr(obj(fng.value).data)[0]) : null;
      const series = (r: PromiseSettledResult<unknown>) => (r.status === "fulfilled" && typeof r.value === "string" ? parseFredCsv(r.value) : []);
      const d = series(dxy);
      const y = series(y10);
      const lastOf = (s: Array<{ date: string; value: number }>, k: number) => s[s.length - 1 - k] ?? null;
      const btc = input.bars.BTC?.d1 ?? [];
      const eth = input.bars.ETH?.d1 ?? [];
      const correlations: Record<string, number | null> = {};
      for (const a of assets.filter((x) => x !== "BTC")) correlations[a] = correlation(...alignedReturns(input.bars[a]?.d1 ?? [], btc, 30));
      let ethBtc: MacroContext["ethBtc"] = null;
      if (eth.length > 8 && btc.length > 8) {
        const ratio = (i: number) => {
          const e = eth[eth.length - 1 - i];
          const b = btc.find((x) => x.t === e?.t);
          return e && b ? e.c / b.c : null;
        };
        const now0 = ratio(0);
        if (now0 !== null) ethBtc = { value: now0, change7dPct: pctChange(now0, ratio(7)) };
      }
      const pct = (key: string) => toNumber(obj(g?.market_cap_percentage)[key]);
      file.macro = {
        totalMarketCapUsd: g ? toNumber(obj(g.total_market_cap).usd) : null,
        marketCapChange24hPct: g ? toNumber(g.market_cap_change_percentage_24h_usd) : null,
        btcDominance: pct("btc"),
        ethDominance: pct("eth"),
        fearGreed: f && toNumber(f.value) !== null ? { value: toNumber(f.value) as number, label: String(f.value_classification ?? ""), date: (toNumber(f.timestamp) ?? 0) * 1000 } : null,
        dollarIndex: lastOf(d, 0) ? { value: (lastOf(d, 0) as { value: number }).value, date: (lastOf(d, 0) as { date: string }).date, change5Pct: pctChange(lastOf(d, 0)?.value ?? null, lastOf(d, 5)?.value ?? null) } : null,
        us10y: lastOf(y, 0) ? { value: (lastOf(y, 0) as { value: number }).value, date: (lastOf(y, 0) as { date: string }).date, change5: lastOf(y, 5) ? (lastOf(y, 0) as { value: number }).value - (lastOf(y, 5) as { value: number }).value : null } : null,
        ethBtc,
        correlations,
      };
      if (!g && !f && d.length === 0 && y.length === 0) throw new Error("CoinGecko, alternative.me и FRED недоступны");
    }),
    run("onchain", async () => {
      const [fees, gas, sol, stables] = await Promise.allSettled([
        http.request(ep.mempool, { path: "/api/v1/fees/recommended" }),
        http.request(ep.ethRpc, { method: "POST", path: "/", body: { jsonrpc: "2.0", id: 1, method: "eth_gasPrice", params: [] } }),
        http.request(ep.solRpc, { method: "POST", path: "/", body: { jsonrpc: "2.0", id: 1, method: "getRecentPerformanceSamples", params: [5] } }),
        http.request(ep.stablecoins, { path: "/stablecoins", query: { includePrices: "false" } }),
      ]);
      const ok = <T>(r: PromiseSettledResult<unknown>, f: (v: unknown) => T): T | null => (r.status === "fulfilled" ? f(r.value) : null);
      const total = (k: string) =>
        ok(stables, (v) => arr(obj(v).peggedAssets).reduce<number>((s, a) => s + (toNumber(obj(obj(a)[k]).peggedUSD) ?? 0), 0)) || null;
      const cur = total("circulating");
      file.onchain = {
        btcFeeSatVb: ok(fees, (v) => toNumber(obj(v).halfHourFee)),
        ethGasGwei: ok(gas, (v) => {
          const hex = obj(v).result;
          return typeof hex === "string" ? Number.parseInt(hex, 16) / 1e9 : null;
        }),
        solTps: ok(sol, (v) => {
          const s = arr(obj(v).result).map(obj);
          const tx = s.reduce((acc, x) => acc + (toNumber(x.numNonVoteTransactions) ?? 0), 0);
          const sec = s.reduce((acc, x) => acc + (toNumber(x.samplePeriodSecs) ?? 0), 0);
          return sec > 0 ? tx / sec : null;
        }),
        stablecoinsUsd: cur,
        stablecoinsChange1dPct: pctChange(cur, total("circulatingPrevDay")),
        stablecoinsChange7dPct: pctChange(cur, total("circulatingPrevWeek")),
      };
      if (Object.values(file.onchain).every((v) => v === null)) throw new Error("on-chain источники недоступны");
    }),
    run("news", async () => {
      const lists = await Promise.allSettled(ep.rss.map(async (r) => parseRss(String(await http.request(r.base, { path: r.path, responseType: "text" })), r.source)));
      const items = lists.flatMap((l) => (l.status === "fulfilled" ? l.value : []));
      if (items.length === 0) throw new Error("RSS-ленты недоступны");
      const seen = new Set<string>();
      file.news = items
        .filter((i) => now - i.publishedAt <= 48 * 3_600_000 && i.publishedAt <= now + 3_600_000)
        .sort((a, b) => b.publishedAt - a.publishedAt)
        .filter((i) => (seen.has(i.title) ? false : (seen.add(i.title), true)))
        .slice(0, 30);
    }),
  ]);
  snapshot(file, assets, now);
  return { refreshed, errors };
}

const HISTORY_DAYS = 90;

/** One snapshot per asset per UTC hour (first run of the hour). */
export function snapshot(file: ContextFile, assets: string[], now: number): void {
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  for (const a of assets) {
    if (file.history.some((h) => h.asset === a && h.t === hour)) continue;
    const d = file.derivatives[a];
    const of = file.orderflow[a];
    const cv = file.crossVenue[a];
    file.history.push({
      t: hour,
      asset: a,
      price: cv?.binance ?? null,
      okxOiUsd: d?.okx?.oiUsd ?? null,
      okxFunding8h: d?.okx?.funding8h ?? null,
      okxLongShort: d?.okx?.longShortRatio ?? null,
      okxTakerBuyShare: d?.okx?.takerBuyShare1h ?? null,
      liqLongUsd1h: d?.okx?.liquidations1h?.longUsd ?? null,
      liqShortUsd1h: d?.okx?.liquidations1h?.shortUsd ?? null,
      hlFunding1h: d?.hyperliquid?.funding1h ?? null,
      hlOiUsd: d?.hyperliquid?.oiUsd ?? null,
      bookImbalance1: of?.imbalance1 ?? null,
      spreadBps: of?.spreadBps ?? null,
      coinbasePremiumBps: cv?.coinbasePremiumBps ?? null,
      btcDominance: file.macro?.btcDominance ?? null,
      fearGreed: file.macro?.fearGreed?.value ?? null,
      stablecoinsUsd: file.onchain?.stablecoinsUsd ?? null,
      bookDepthUsd1: of ? of.bidUsd1 + of.askUsd1 : null,
      largeTradeNetUsd: of?.trades ? of.trades.largeBuyUsd - of.trades.largeSellUsd : null,
      totalMarketCapUsd: file.macro?.totalMarketCapUsd ?? null,
    });
  }
  const cutoff = now - HISTORY_DAYS * 86_400_000;
  file.history = file.history.filter((h) => h.t >= cutoff);
}

/**
 * Long-term archive of the hourly snapshots: one file per calendar month (the rolling context
 * keeps only HISTORY_DAYS). Merges the month's snapshots into the existing archive without
 * dropping archived points; snapshots are observations taken at their hour, never backfilled.
 */
export function monthSnapshots(existing: readonly ContextSnapshot[], history: readonly ContextSnapshot[], month: string): ContextSnapshot[] {
  const key = (h: ContextSnapshot) => `${h.asset}:${h.t}`;
  const out = new Map(existing.map((h) => [key(h), h]));
  for (const h of history) if (new Date(h.t).toISOString().slice(0, 7) === month) out.set(key(h), h);
  return [...out.values()].sort((a, b) => a.t - b.t || a.asset.localeCompare(b.asset));
}
