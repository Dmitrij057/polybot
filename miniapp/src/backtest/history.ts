import { parseBinanceKlines, type FetchFn } from "../live/api";
import type { Candle } from "../live/types";

const BASE = "https://data-api.binance.vision/api/v3/klines";
const PAGE = 1000;
const PAUSE_MS = 250;
const RETRIES = 2;
const STEP_MS: Record<string, number> = { "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };

export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function page(f: FetchFn, url: string, sleep: Sleep): Promise<unknown> {
  let last: unknown;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt) await sleep(1000 * attempt);
    try {
      const res = await f(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** Closed spot candles of [startMs, endMs], paging forward 1000 at a time; [] for a symbol not listed in that range. */
export async function fetchHistory(symbol: string, interval: string, startMs: number, endMs: number, f: FetchFn, sleep: Sleep = realSleep): Promise<Candle[]> {
  const step = STEP_MS[interval];
  if (!step) throw new Error(`unknown interval ${interval}`);
  const out = new Map<number, Candle>();
  let from = startMs;
  for (let first = true; from <= endMs; first = false) {
    if (!first) await sleep(PAUSE_MS);
    const raw = await page(f, `${BASE}?symbol=${symbol}&interval=${interval}&startTime=${from}&limit=${PAGE}`, sleep);
    const rows = parseBinanceKlines(raw, Date.now()).filter((c) => c.t <= endMs);
    if (!rows.length) break;
    for (const c of rows) if (c.closed) out.set(c.t, c);
    from = (rows.at(-1) as Candle).t + step;
    if (rows.length < PAGE && from <= endMs && (raw as unknown[]).length < PAGE) break;
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}
