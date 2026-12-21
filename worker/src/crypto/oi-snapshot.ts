import path from "node:path";
import { atomicWriteJson } from "../storage.js";
import { errorMessage } from "../utils/logger.js";
import type { HttpClient } from "../utils/http.js";

/**
 * Open-interest history and long/short ratio for the Mini App's live terminal.
 * OKX serves these "rubik" statistics without browser CORS, so the worker collects
 * them and the app compares the live OI against the point 24 h ago.
 */
export const LIVE_COINS = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "TRX", "SUI", "DOT", "LTC", "BCH", "NEAR", "APT", "ARB", "OP", "PEPE", "WIF"] as const;

const OKX = "https://www.okx.com";
/** OKX rubik limit is 5 requests / 2 s per IP: two requests per coin, then a pause. */
const PAUSE_MS = 900;

export interface OiCoin {
  /** [ts, open interest USD], ascending, hourly. */
  oi: Array<[number, number]>;
  /** [ts, long/short account ratio] of the latest hour. */
  ls: [number, number] | null;
  error?: string;
}

export interface OiFile {
  generatedAt: number;
  coins: Record<string, OiCoin>;
}

async function rubik(http: HttpClient, path: string, instId: string, limit: number): Promise<unknown[][]> {
  const body = (await http.request(OKX, { path, query: { instId, period: "1H", limit } })) as { code?: string; msg?: string; data?: unknown };
  if (body?.code !== "0" || !Array.isArray(body.data)) throw new Error(`OKX ${body?.code ?? "?"} ${body?.msg ?? ""}`.trim());
  return body.data as unknown[][];
}

export async function buildOiFile(http: HttpClient, nowMs: number, coins: readonly string[] = LIVE_COINS, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<OiFile> {
  const out: OiFile = { generatedAt: nowMs, coins: {} };
  for (const [i, coin] of coins.entries()) {
    if (i > 0) await sleep(PAUSE_MS);
    const instId = `${coin}-USDT-SWAP`;
    try {
      const [oiRows, lsRows] = await Promise.all([
        rubik(http, "/api/v5/rubik/stat/contracts/open-interest-history", instId, 48),
        rubik(http, "/api/v5/rubik/stat/contracts/long-short-account-ratio-contract", instId, 1),
      ]);
      const oi = oiRows.map((r) => [Number(r[0]), Number(r[3])] as [number, number]).filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v)).sort((a, b) => a[0] - b[0]);
      const l = lsRows[0];
      out.coins[coin] = { oi, ls: l && Number.isFinite(Number(l[1])) ? [Number(l[0]), Number(l[1])] : null };
    } catch (err) {
      out.coins[coin] = { oi: [], ls: null, error: errorMessage(err) };
    }
  }
  return out;
}

export async function writeOiFile(http: HttpClient, publicDir: string, nowMs: number): Promise<OiFile> {
  const file = await buildOiFile(http, nowMs);
  await atomicWriteJson(path.join(publicDir, "crypto-oi.json"), file);
  return file;
}
