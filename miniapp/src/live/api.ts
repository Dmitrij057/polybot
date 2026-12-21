import { COINS, type Coin } from "./coins";
import type { Candle, Derivatives, Sourced, Tf, Ticker } from "./types";

/** Public market data straight from the exchanges (all three allow browser CORS; verified 2026-12-21). */
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const BINANCE = "https://data-api.binance.vision/api/v3";
const OKX = "https://www.okx.com/api/v5";
const HL = "https://api.hyperliquid.xyz/info";
const TIMEOUT_MS = 8000;
const H = 3_600_000;

const defaultFetch: FetchFn = (input, init) => globalThis.fetch(input, init);

async function getJson(f: FetchFn, url: string, init?: RequestInit): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await f(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error("таймаут");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** OKX wraps everything in {code, data}; code "0" means success. */
async function okx(f: FetchFn, path: string): Promise<unknown[]> {
  const body = (await getJson(f, `${OKX}${path}`)) as { code?: string; msg?: string; data?: unknown };
  if (body?.code !== "0" || !Array.isArray(body.data)) throw new Error(`OKX ${body?.code ?? "?"} ${body?.msg ?? ""}`.trim());
  return body.data;
}

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) throw new Error(`bad number ${String(v)}`);
  return n;
};
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/* ---------------- parsers ---------------- */

export function parseBinanceKlines(raw: unknown, nowMs: number): Candle[] {
  if (!Array.isArray(raw)) throw new Error("Binance: unexpected klines");
  return raw.map((r: unknown[]) => ({
    t: num(r[0]),
    o: num(r[1]),
    h: num(r[2]),
    l: num(r[3]),
    c: num(r[4]),
    quoteVol: num(r[7]),
    takerBuyQuoteVol: num(r[10]),
    closed: num(r[6]) < nowMs,
  }));
}

export function parseOkxCandles(raw: unknown): Candle[] {
  const data = (raw as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error("OKX: unexpected candles");
  return data
    .map((r: unknown[]) => ({ t: num(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), quoteVol: num(r[7]), takerBuyQuoteVol: null, closed: r[8] === "1" }))
    .sort((a, b) => a.t - b.t);
}

const BY_BINANCE = new Map(COINS.map((c) => [c.binance, c.id]));
const BY_OKX_SPOT = new Map(COINS.map((c) => [c.okxSpot, c.id]));

export function parseBinanceTickers(raw: unknown): Ticker[] {
  if (!Array.isArray(raw)) throw new Error("Binance: unexpected tickers");
  return raw.flatMap((r: Record<string, unknown>) => {
    const coin = BY_BINANCE.get(String(r.symbol));
    return coin ? [{ coin, price: num(r.lastPrice), change24hPct: num(r.priceChangePercent), quoteVol24h: num(r.quoteVolume) }] : [];
  });
}

function parseOkxTickers(data: unknown[]): Ticker[] {
  return data.flatMap((r) => {
    const x = r as Record<string, unknown>;
    const coin = BY_OKX_SPOT.get(String(x.instId));
    if (!coin) return [];
    const last = num(x.last);
    const open = num(x.open24h);
    return [{ coin, price: last, change24hPct: open > 0 ? ((last - open) / open) * 100 : 0, quoteVol24h: num(x.volCcy24h) }];
  });
}

/** Current OKX funding rate, normalised to an 8 h period (some coins settle every 4 h or 1 h). */
export function parseOkxFunding(raw: unknown): { funding8h: number; nextFundingTime: number } | null {
  const row = ((raw as { data?: unknown[] })?.data?.[0] ?? null) as Record<string, unknown> | null;
  if (!row) return null;
  const rate = num(row.fundingRate);
  const at = num(row.fundingTime);
  const next = num(row.nextFundingTime);
  const intervalH = next > at ? (next - at) / H : 8;
  return { funding8h: (rate * 8) / intervalH, nextFundingTime: next };
}

/** OI history + long/short ratio collected by the worker (public/data/crypto-oi.json): OKX serves them without browser CORS. */
export interface OiFile {
  generatedAt: number;
  coins: Record<string, { oi: Array<[number, number]>; ls: [number, number] | null; error?: string }>;
}

const OI_MATCH_TOLERANCE_MS = 90 * 60_000;
const LS_MAX_AGE_MS = 12 * H;

/** Adds the 24 h OI change (live OI vs the worker's point nearest to 24 h ago) and the latest long/short ratio. */
export function applyOiHistory(d: Derivatives, file: OiFile | null, coinId: string, nowMs: number): Derivatives {
  const c = file?.coins[coinId];
  if (!c) return d;
  let oiChange24hPct: number | null = null;
  if (d.oiUsd !== null) {
    const target = nowMs - 24 * H;
    let best: [number, number] | null = null;
    for (const p of c.oi) if (!best || Math.abs(p[0] - target) < Math.abs(best[0] - target)) best = p;
    if (best && Math.abs(best[0] - target) <= OI_MATCH_TOLERANCE_MS && best[1] > 0) oiChange24hPct = ((d.oiUsd - best[1]) / best[1]) * 100;
  }
  const lsFresh = c.ls && nowMs - c.ls[0] <= LS_MAX_AGE_MS ? c.ls : null;
  return { ...d, oiChange24hPct, longShortRatio: lsFresh?.[1] ?? null, longShortAt: lsFresh?.[0] ?? null };
}

/** A JSON file from this site's data/ folder (null if missing or malformed); `bucketMs` busts the cache that often. */
export async function fetchDataFile<T>(name: string, valid: (x: unknown) => boolean, bucketMs = 300_000, f: FetchFn = defaultFetch): Promise<T | null> {
  try {
    const body = await getJson(f, `${import.meta.env.BASE_URL}data/${name}?t=${Math.floor(Date.now() / bucketMs)}`);
    return valid(body) ? (body as T) : null;
  } catch {
    return null;
  }
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

/** The worker's OI file from this site (null if missing). */
export const fetchOiFile = (f: FetchFn = defaultFetch) => fetchDataFile<OiFile>("crypto-oi.json", (x) => isObj(x) && isObj(x.coins), 300_000, f);

/* ---------------- fetchers ---------------- */

const BINANCE_TF: Record<Tf, string> = { "15m": "15m", "1h": "1h", "4h": "4h", "1d": "1d" };
const OKX_TF: Record<Tf, string> = { "15m": "15m", "1h": "1H", "4h": "4H", "1d": "1Dutc" };

/** Spot candles: Binance first, OKX if Binance is unreachable (e.g. geo-blocked). */
export async function fetchCandles(coin: Coin, tf: Tf, f: FetchFn = defaultFetch, limit = 300): Promise<Sourced<Candle[]>> {
  const errors: string[] = [];
  try {
    const raw = await getJson(f, `${BINANCE}/klines?symbol=${coin.binance}&interval=${BINANCE_TF[tf]}&limit=${limit}`);
    const now = Date.now();
    return { value: parseBinanceKlines(raw, now), source: "binance", fetchedAt: now };
  } catch (e) {
    errors.push(`binance: ${errText(e)}`);
  }
  try {
    const data = await okx(f, `/market/candles?instId=${coin.okxSpot}&bar=${OKX_TF[tf]}&limit=${Math.min(limit, 300)}`);
    return { value: parseOkxCandles({ data }), source: "okx", fetchedAt: Date.now() };
  } catch (e) {
    errors.push(`okx: ${errText(e)}`);
  }
  throw new Error(errors.join("; "));
}

/** 24 h tickers of all coins in one request. */
export async function fetchTickers(f: FetchFn = defaultFetch): Promise<Sourced<Ticker[]>> {
  const errors: string[] = [];
  try {
    const symbols = encodeURIComponent(JSON.stringify(COINS.map((c) => c.binance)));
    return { value: parseBinanceTickers(await getJson(f, `${BINANCE}/ticker/24hr?symbols=${symbols}`)), source: "binance", fetchedAt: Date.now() };
  } catch (e) {
    errors.push(`binance: ${errText(e)}`);
  }
  try {
    return { value: parseOkxTickers(await okx(f, "/market/tickers?instType=SPOT")), source: "okx", fetchedAt: Date.now() };
  } catch (e) {
    errors.push(`okx: ${errText(e)}`);
  }
  throw new Error(errors.join("; "));
}

/** Live perpetual-futures context (funding, OI). Every part is independent: one failing leaves the rest. OI change and long/short come from applyOiHistory. */
export async function fetchDerivatives(coin: Coin, f: FetchFn = defaultFetch): Promise<Derivatives> {
  const id = coin.okxSwap;
  const [funding, oi, hl] = await Promise.allSettled([
    okx(f, `/public/funding-rate?instId=${id}`).then((data) => parseOkxFunding({ data })),
    okx(f, `/public/open-interest?instType=SWAP&instId=${id}`).then((d) => num((d[0] as Record<string, unknown>)?.oiUsd)),
    getJson(f, HL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "metaAndAssetCtxs" }) }).then((raw) => {
      const [meta, ctxs] = raw as [{ universe: Array<{ name: string }> }, Array<{ funding: string }>];
      const i = meta.universe.findIndex((u) => u.name === coin.hl);
      if (i < 0) throw new Error(`${coin.hl} не найден`);
      return num(ctxs[i]?.funding) * 8; // hourly → 8 h
    }),
  ]);
  const errors: string[] = [];
  const val = <T,>(r: PromiseSettledResult<T>, label: string): T | null => {
    if (r.status === "fulfilled") return r.value;
    errors.push(`${label}: ${errText(r.reason)}`);
    return null;
  };
  const fund = val(funding, "OKX funding");
  return {
    funding8h: fund?.funding8h ?? null,
    nextFundingTime: fund?.nextFundingTime ?? null,
    oiUsd: val(oi, "OKX OI"),
    oiChange24hPct: null,
    longShortRatio: null,
    longShortAt: null,
    hlFunding8h: val(hl, "Hyperliquid"),
    fetchedAt: Date.now(),
    errors,
  };
}
