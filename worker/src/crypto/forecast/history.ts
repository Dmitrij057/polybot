import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HttpClient } from "../../utils/http.js";
import { parseBinanceKlines, symbolOf } from "../sources/binance.js";
import { barsFromCandles, cleanBars, TF_MS, type Bar } from "./series.js";

/**
 * Historical Binance spot klines from the public market-data mirror
 * (data-api.binance.vision, reachable from GitHub Actions), paginated by
 * startTime. Optional on-disk cache so repeated training runs only fetch the tail.
 */
export async function fetchKlineHistory(
  http: HttpClient,
  baseUrl: string,
  asset: string,
  interval: "5m" | "1h" | "1d",
  fromMs: number,
  toMs: number,
): Promise<Bar[]> {
  const tf = TF_MS[interval];
  const out: Bar[] = [];
  let cursor = Math.floor(fromMs / tf) * tf;
  while (cursor < toMs) {
    const raw = await http.request(baseUrl, { path: "/api/v3/klines", query: { symbol: symbolOf(asset), interval, startTime: cursor, endTime: toMs, limit: 1000 } });
    const bars = barsFromCandles(parseBinanceKlines(raw));
    if (bars.length === 0) {
      // Nothing in this window (before listing or an exchange outage): jump ahead.
      cursor += tf * 1000;
      continue;
    }
    out.push(...bars);
    cursor = (bars[bars.length - 1] as Bar).t + tf;
  }
  return cleanBars(out);
}

type Row = [number, number, number, number, number, number, number | null, (number | null)?];
const toRow = (b: Bar): Row => [b.t, b.o, b.h, b.l, b.c, b.v, Number.isFinite(b.tb) ? b.tb : null, b.n !== undefined && Number.isFinite(b.n) ? b.n : null];
const fromRow = (r: Row): Bar => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5], tb: r[6] ?? Number.NaN, n: r[7] ?? Number.NaN });

/** Cached variant: reuses `<dir>/<asset>-<interval>.json` and fetches only what is missing. */
export async function loadKlineHistory(
  http: HttpClient,
  baseUrl: string,
  asset: string,
  interval: "5m" | "1h" | "1d",
  fromMs: number,
  toMs: number,
  cacheDir: string | null,
): Promise<Bar[]> {
  const tf = TF_MS[interval];
  const file = cacheDir ? path.join(cacheDir, `${asset}-${interval}-v2.json`) : null;
  let cached: Bar[] = [];
  let cachedFrom = Infinity;
  if (file && existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { from: number; rows: Row[] };
      cached = parsed.rows.map(fromRow);
      cachedFrom = parsed.from;
    } catch {
      cached = [];
    }
  }
  const last = cached[cached.length - 1];
  const parts: Bar[][] = [cached];
  if (!last || cachedFrom > fromMs) {
    // Cache missing or starts too late: refetch everything.
    parts[0] = await fetchKlineHistory(http, baseUrl, asset, interval, fromMs, toMs);
  } else if (last.t + tf < toMs) {
    parts.push(await fetchKlineHistory(http, baseUrl, asset, interval, last.t + tf, toMs));
  }
  const all = cleanBars(parts.flat());
  if (file) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ from: Math.min(cachedFrom, fromMs), rows: all.map(toRow) }));
  }
  return all.filter((b) => b.t >= fromMs && b.t + tf <= toMs);
}
