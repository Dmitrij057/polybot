import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HttpClient } from "../../../utils/http.js";
import { mapLimit } from "../../../utils/concurrency.js";
import { createLogger } from "../../../utils/logger.js";
import { parseFredCsv } from "../context.js";
import { csvRows, dailyFiles, DAY, monthlyFiles, parseTime, type ArchiveOptions } from "./archive.js";
import { makeSeries, type PitPoint, type PitSeries } from "./pit.js";

/**
 * Historical + live loaders for the additional forecast layers. Each loader
 * returns point-in-time series with an explicit availability time `a`:
 *
 * | source                         | availability used                                   |
 * |--------------------------------|-----------------------------------------------------|
 * | Binance USDT-M archive, mode "realtime" | t + 1 min (what fapi.binance.com shows live — NOT reachable by the Worker, research only) |
 * | Binance USDT-M archive, mode "worker"   | daily files: end of day + 12 h; monthly files (funding): end of month + 36 h |
 * | OKX swap/index candles (basis) | candle close + 1 min (live API reachable)            |
 * | Hyperliquid funding            | settlement time + 1 min                               |
 * | DefiLlama stablecoins / TVL    | snapshot day + 24 h (DEX volume: end of day + 24 h)   |
 * | blockchain.info tx count       | day + 11 days (observed publication lag ~10 days)     |
 * | mempool.space hashrate         | day + 24 h                                            |
 * | FRED DGS10                     | 2 business days after the observation date            |
 * | FRED DTWEXBGS (weekly H.10)    | Wednesday 00:00 UTC after the observation week        |
 */

const log = createLogger("crypto-ext");
const H = 3_600_000;
const MIN = 60_000;

export type ArchiveMode = "realtime" | "worker";

export interface ExtEndpoints {
  okx: string;
  hyperliquid: string;
  stablecoins: string;
  llama: string;
  fred: string;
  blockchainInfo: string;
  mempool: string;
}

export const EXT_ENDPOINTS: ExtEndpoints = {
  okx: "https://www.okx.com",
  hyperliquid: "https://api.hyperliquid.xyz",
  stablecoins: "https://stablecoins.llama.fi",
  llama: "https://api.llama.fi",
  fred: "https://fred.stlouisfed.org",
  blockchainInfo: "https://api.blockchain.info",
  mempool: "https://mempool.space",
};

export interface LoadContext {
  http: HttpClient;
  endpoints?: ExtEndpoints;
  archive: ArchiveOptions;
  from: number;
  to: number;
}

const ep = (c: LoadContext) => c.endpoints ?? EXT_ENDPOINTS;
const num = (s: unknown): number => (typeof s === "number" ? s : typeof s === "string" && s.trim() !== "" ? Number(s) : Number.NaN);
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
export const usdtSymbol = (asset: string) => `${asset.toUpperCase()}USDT`;

/* ------------------------------------------------------------ JSON cache */

function cached<T>(c: LoadContext, key: string, maxAgeMs: number): T | null {
  const dir = c.archive.cacheDir;
  if (!dir) return null;
  const f = path.join(dir, "ext", `${key}.json`);
  if (!existsSync(f)) return null;
  try {
    const j = JSON.parse(readFileSync(f, "utf8")) as { at: number; data: T };
    return c.archive.now - j.at <= maxAgeMs ? j.data : null;
  } catch {
    return null;
  }
}

function store<T>(c: LoadContext, key: string, data: T): void {
  const dir = c.archive.cacheDir;
  if (!dir) return;
  const f = path.join(dir, "ext", `${key}.json`);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify({ at: c.archive.now, data }));
}

/* ------------------------------------------------------------ Binance USDT-M archive */

const endOfDay = (t: number) => Math.floor(t / DAY) * DAY + DAY;
function monthEnd(t: number): number {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

export interface BinanceMetrics {
  /** Open interest value, USD (sum_open_interest_value). */
  oiUsd: PitSeries;
  /** Top-trader long/short *position* ratio. */
  lsTop: PitSeries;
  /** All-account long/short ratio. */
  lsAcc: PitSeries;
  /** Taker buy/sell volume ratio of the 5-minute window. */
  takerLs: PitSeries;
}

/** futures/um/daily/metrics (5-minute snapshots). */
export async function binanceMetrics(c: LoadContext, asset: string, mode: ArchiveMode): Promise<BinanceMetrics> {
  const sym = usdtSymbol(asset);
  const files = await dailyFiles((d) => `data/futures/um/daily/metrics/${sym}/${sym}-metrics-${d}.zip`, c.from, c.to, c.archive);
  const pts: Record<keyof BinanceMetrics, PitPoint[]> = { oiUsd: [], lsTop: [], lsAcc: [], takerLs: [] };
  for (const [day, csv] of files) {
    const avail = mode === "realtime" ? null : endOfDay(day) + 12 * H;
    for (const r of csvRows(csv)) {
      const t = parseTime(r[0] as string);
      if (!Number.isFinite(t)) continue;
      const a = avail ?? t + MIN;
      pts.oiUsd.push({ t, a, v: num(r[3]) });
      pts.lsTop.push({ t, a, v: num(r[5]) });
      pts.lsAcc.push({ t, a, v: num(r[6]) });
      pts.takerLs.push({ t, a, v: num(r[7]) });
    }
  }
  const src = `Binance USDT-M ${sym} (архив data.binance.vision, metrics 5m${mode === "realtime" ? ", доступность как в реальном времени" : ", доступность после публикации архива"})`;
  return {
    oiUsd: makeSeries(`bn:${sym}:oi:${mode}`, src, pts.oiUsd.filter((p) => p.v > 0)),
    lsTop: makeSeries(`bn:${sym}:lsTop:${mode}`, src, pts.lsTop.filter((p) => p.v > 0)),
    lsAcc: makeSeries(`bn:${sym}:lsAcc:${mode}`, src, pts.lsAcc.filter((p) => p.v > 0)),
    takerLs: makeSeries(`bn:${sym}:takerLs:${mode}`, src, pts.takerLs.filter((p) => p.v > 0)),
  };
}

/** futures/um/monthly/fundingRate: realised funding at each settlement. */
export async function binanceFunding(c: LoadContext, asset: string, mode: ArchiveMode): Promise<PitSeries> {
  const sym = usdtSymbol(asset);
  const files = await monthlyFiles((m) => `data/futures/um/monthly/fundingRate/${sym}/${sym}-fundingRate-${m}.zip`, c.from, c.to, c.archive);
  const pts: PitPoint[] = [];
  for (const [m, csv] of files) {
    for (const r of csvRows(csv)) {
      const t = parseTime(r[0] as string);
      pts.push({ t, a: mode === "realtime" ? t + MIN : monthEnd(m) + 36 * H, v: num(r[2]) });
    }
  }
  return makeSeries(`bn:${sym}:funding:${mode}`, `Binance USDT-M ${sym} funding (архив, ${mode === "realtime" ? "в момент расчёта" : "после публикации месячного файла"})`, pts);
}

/** Perpetual 1h closes (monthly files + daily files for the running month). */
export async function binancePerpCloses(c: LoadContext, asset: string, mode: ArchiveMode): Promise<PitSeries> {
  const sym = usdtSymbol(asset);
  const monthly = await monthlyFiles((m) => `data/futures/um/monthly/klines/${sym}/1h/${sym}-1h-${m}.zip`, c.from, c.to, c.archive);
  const lastMonthEnd = monthly.length ? monthEnd((monthly[monthly.length - 1] as [number, string])[0]) : c.from;
  const daily = await dailyFiles((d) => `data/futures/um/daily/klines/${sym}/1h/${sym}-1h-${d}.zip`, Math.max(lastMonthEnd, c.from), c.to, c.archive);
  const pts: PitPoint[] = [];
  // Mode "worker": every hour is readable once the daily file of its day is published (end of day + 12 h);
  // the monthly files only repeat what the daily files already published.
  const add = (csv: string) => {
    for (const r of csvRows(csv)) {
      const t = parseTime(r[0] as string) + H;
      pts.push({ t, a: mode === "realtime" ? t : endOfDay(t - 1) + 12 * H, v: num(r[4]) });
    }
  };
  for (const [, csv] of monthly) add(csv);
  for (const [, csv] of daily) add(csv);
  return makeSeries(`bn:${sym}:perp1h:${mode}`, `Binance USDT-M ${sym} перпетуал, закрытия 1h (архив)`, pts.filter((p) => p.v > 0));
}

/* ------------------------------------------------------------ OKX basis (live-reachable) */

type OkxRow = [number, number]; // [open time, close]

async function okxCandles(c: LoadContext, pathName: string, instId: string, key: string): Promise<OkxRow[]> {
  const prev = cached<OkxRow[]>(c, key, Number.POSITIVE_INFINITY) ?? [];
  const have = new Map(prev.map((r) => [r[0], r[1]]));
  // Each request returns the 100 hourly candles before `after`, so windows are independent and fetched in parallel.
  const fetchWindow = async (after: number): Promise<number> => {
    const raw = obj(await c.http.request(ep(c).okx, { path: pathName, query: { instId, bar: "1H", after, limit: 100 } }));
    if (raw.code !== "0") throw new Error(`OKX ${pathName} ${String(raw.code)} ${String(raw.msg ?? "")}`);
    const rows = arr(raw.data).map((r) => arr(r));
    for (const r of rows) {
      const t = num(r[0]);
      const confirmed = r.length < 6 || String(r[r.length - 1]) === "1";
      if (Number.isFinite(t) && confirmed) have.set(t, num(r[4]));
    }
    return rows.length;
  };
  const step = 100 * H;
  const top = Math.ceil(c.to / H) * H + H;
  const windows: number[] = [];
  for (let after = top; after > c.from; after -= step) {
    // Skip windows the cache already covers completely.
    let full = true;
    for (let t = after - step; t < after && full; t += H) if (t >= c.from && t + H <= c.to - 2 * H && !have.has(t)) full = false;
    if (!full) windows.push(after);
  }
  // Walk backwards in batches; stop once a whole batch is empty (before the listing).
  const batch = 24;
  for (let k = 0; k < windows.length; k += batch) {
    const counts = await mapLimit(windows.slice(k, k + batch), 8, fetchWindow);
    if (counts.every((n) => n === 0) && k > 0) break;
  }
  const rows = [...have.entries()].filter(([, v]) => Number.isFinite(v) && v > 0).sort((x, y) => x[0] - y[0]) as OkxRow[];
  store(c, key, rows);
  return rows;
}

/** OKX perpetual premium over its own spot index (1h closes), in fractions. */
export async function okxBasis(c: LoadContext, asset: string): Promise<PitSeries> {
  const swap = await okxCandles(c, "/api/v5/market/history-candles", `${asset}-USDT-SWAP`, `okx-${asset}-swap-1h`);
  const index = await okxCandles(c, "/api/v5/market/history-index-candles", `${asset}-USDT`, `okx-${asset}-index-1h`);
  const idx = new Map(index);
  const pts: PitPoint[] = [];
  for (const [t, close] of swap) {
    const i = idx.get(t);
    if (i === undefined || i <= 0) continue;
    pts.push({ t: t + H, a: t + H + MIN, v: close / i - 1 });
  }
  log.info(`okx basis ${asset}: ${pts.length} hours`);
  return makeSeries(`okx:${asset}:basis`, `OKX ${asset}-USDT-SWAP против индекса ${asset}-USDT (свечи 1H)`, pts);
}

/* ------------------------------------------------------------ Hyperliquid funding */

export async function hlFunding(c: LoadContext, asset: string): Promise<PitSeries> {
  const key = `hl-${asset}-funding`;
  const prev = cached<Array<[number, number]>>(c, key, Number.POSITIVE_INFINITY) ?? [];
  const have = new Map(prev);
  let cursor = prev.length ? Math.max(...prev.map((r) => r[0])) + 1 : Math.max(c.from, Date.UTC(2023, 4, 1));
  for (let page = 0; page < 500 && cursor < c.to; page++) {
    const rows = arr(await c.http.request(ep(c).hyperliquid, { method: "POST", path: "/info", body: { type: "fundingHistory", coin: asset, startTime: cursor } }));
    if (rows.length === 0) break;
    for (const r of rows) {
      const o = obj(r);
      const t = num(o.time);
      if (Number.isFinite(t)) have.set(t, num(o.fundingRate));
    }
    const last = Math.max(...rows.map((r) => num(obj(r).time)));
    if (!(last >= cursor)) break;
    cursor = last + 1;
    if (rows.length < 500) break;
  }
  const rows = [...have.entries()].sort((x, y) => x[0] - y[0]);
  store(c, key, rows);
  return makeSeries(
    `hl:${asset}:funding`,
    `Hyperliquid ${asset} перпетуал, funding (часовой)`,
    rows.map(([t, v]) => ({ t, a: t + MIN, v })),
  );
}

/* ------------------------------------------------------------ DefiLlama */

async function cachedJson(c: LoadContext, key: string, base: string, p: string, ttl = 6 * H): Promise<unknown> {
  const hit = cached<unknown>(c, key, ttl);
  if (hit !== null) return hit;
  const raw = await c.http.request(base, { path: p });
  store(c, key, raw);
  return raw;
}

/** Total USD-pegged stablecoin supply (daily snapshot at 00:00 UTC). */
export async function stablecoinSupply(c: LoadContext): Promise<PitSeries> {
  const raw = arr(await cachedJson(c, "llama-stablecoins", ep(c).stablecoins, "/stablecoincharts/all"));
  const pts = raw.map((r) => {
    const o = obj(r);
    const t = num(o.date) * 1000;
    return { t, a: t + DAY, v: num(obj(o.totalCirculatingUSD).peggedUSD) };
  });
  return makeSeries("llama:stablecoins", "DefiLlama: капитализация стейблкоинов в USD (дневная)", pts.filter((p) => p.v > 0));
}

/** Chain TVL in USD (daily). `chain` = "" for all chains. */
export async function chainTvl(c: LoadContext, chain: string): Promise<PitSeries> {
  const raw = arr(await cachedJson(c, `llama-tvl-${chain || "all"}`, ep(c).llama, `/v2/historicalChainTvl${chain ? `/${chain}` : ""}`));
  const pts = raw.map((r) => {
    const o = obj(r);
    const t = num(o.date) * 1000;
    return { t, a: t + DAY, v: num(o.tvl) };
  });
  return makeSeries(`llama:tvl:${chain || "all"}`, `DefiLlama: TVL ${chain || "всех сетей"} (дневной)`, pts.filter((p) => p.v > 0));
}

/** Total DEX volume per day (the point dated D covers day D). */
export async function dexVolume(c: LoadContext): Promise<PitSeries> {
  const raw = obj(await cachedJson(c, "llama-dex", ep(c).llama, "/overview/dexs?excludeTotalDataChart=false&excludeTotalDataChartBreakdown=true&dataType=dailyVolume"));
  const pts = arr(raw.totalDataChart).map((r) => {
    const x = arr(r);
    const t = num(x[0]) * 1000 + DAY;
    return { t, a: t + DAY, v: num(x[1]) };
  });
  return makeSeries("llama:dex", "DefiLlama: суточный объём DEX (все сети)", pts.filter((p) => p.v > 0));
}

/* ------------------------------------------------------------ Bitcoin network */

export async function btcTxCount(c: LoadContext): Promise<PitSeries> {
  const raw = obj(await cachedJson(c, "bci-ntx", ep(c).blockchainInfo, "/charts/n-transactions?timespan=all&format=json&sampled=false"));
  const pts = arr(raw.values).map((r) => {
    const o = obj(r);
    const t = num(o.x) * 1000 + DAY;
    return { t, a: t + 11 * DAY, v: num(o.y) };
  });
  return makeSeries("bci:ntx", "blockchain.info: число транзакций BTC в сутки (публикация с задержкой ~10 дней)", pts.filter((p) => p.v > 0));
}

export async function btcHashrate(c: LoadContext): Promise<PitSeries> {
  const raw = obj(await cachedJson(c, "mempool-hashrate", ep(c).mempool, "/api/v1/mining/hashrate/all"));
  const pts = arr(raw.hashrates).map((r) => {
    const o = obj(r);
    const t = num(o.timestamp) * 1000;
    return { t, a: t + DAY, v: num(o.avgHashrate) };
  });
  return makeSeries("mempool:hashrate", "mempool.space: средний хешрейт BTC (дневной)", pts.filter((p) => p.v > 0));
}

/* ------------------------------------------------------------ FRED (release-time aware) */

/** Adds n business days (Mon–Fri) to a UTC day start. */
export function addBusinessDays(dayStart: number, n: number): number {
  let t = dayStart;
  let left = n;
  while (left > 0) {
    t += DAY;
    const wd = new Date(t).getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return t;
}

/** H.10 weekly release: data through Friday published the following Monday; Wednesday 00:00 UTC as a safe bound. */
export function weeklyH10Availability(dayStart: number): number {
  const wd = new Date(dayStart).getUTCDay(); // 0 = Sun
  const toFriday = (5 - wd + 7) % 7;
  const friday = dayStart + toFriday * DAY;
  return friday + 5 * DAY; // Wednesday 00:00 UTC
}

export async function fredSeries(c: LoadContext, id: "DGS10" | "DTWEXBGS"): Promise<PitSeries> {
  const key = `fred-${id}`;
  let text = cached<string>(c, key, 6 * H);
  if (text === null) {
    text = String(await c.http.request(ep(c).fred, { path: "/graph/fredgraph.csv", query: { id }, responseType: "text" }));
    store(c, key, text);
  }
  const pts = parseFredCsv(text).map(({ date, value }) => {
    const t = Date.parse(`${date}T00:00:00Z`);
    const a = id === "DGS10" ? addBusinessDays(t, 2) : weeklyH10Availability(t);
    return { t: t + DAY, a, v: value };
  });
  const label = id === "DGS10" ? "FRED DGS10: доходность 10-летних облигаций США" : "FRED DTWEXBGS: широкий индекс доллара ФРС (вместо ICE DXY)";
  return makeSeries(`fred:${id}`, `${label}, с учётом даты публикации`, pts);
}
