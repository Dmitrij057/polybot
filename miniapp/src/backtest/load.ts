import type { FetchFn } from "../live/api";
import { COINS, type Coin } from "../live/coins";
import { mapLimit } from "../live/latest";
import type { Candle, Tf } from "../live/types";
import { fetchHistory, realSleep, type Sleep } from "./history";

/** Coins downloaded at once: stays under Binance's limit even when every page answers instantly. */
const PARALLEL = 12;

/** Candles of every coin on one timeframe; a coin that fails is reported in `errors` and left out. */
export async function loadMarket(tf: Tf, fromMs: number, toMs: number, errors: Record<string, string>, f: FetchFn = (u) => globalThis.fetch(u), coins: readonly Coin[] = COINS, sleep: Sleep = realSleep): Promise<Map<string, Candle[]>> {
  const res = await mapLimit(coins, PARALLEL, (c) => fetchHistory(c.binance, tf, fromMs, toMs, f, sleep));
  const out = new Map<string, Candle[]>();
  res.forEach((r, i) => {
    const id = (coins[i] as Coin).id;
    if (r.status === "fulfilled") out.set(id, r.value);
    else errors[id] = r.reason instanceof Error ? r.reason.message : String(r.reason);
  });
  return out;
}
