/** Daily backtest: history from Binance → signal-stats.json + tool-report.json. Usage: npm run backtest -w miniapp -- --out-dir public/data */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildStats, evaluateTools, HORIZONS, sampleSeries, WINDOW, type ByCoin } from "../live/backtest";
import { COINS } from "../live/coins";
import { ACCEPTED_TOOLS, toWeekly } from "../live/tools";
import { TF_MS, TFS, type Candle, type Tf } from "../live/types";
import { fetchHistory } from "./history";

const DAY = 86_400_000;
/** Extra history before the first sample: the analysis window, plus 60 weeks for the weekly higher tf of 1d. */
const EXTRA_MS: Record<Tf, number> = { "15m": WINDOW * TF_MS["15m"], "1h": WINDOW * TF_MS["1h"], "4h": WINDOW * TF_MS["4h"], "1d": WINDOW * DAY + 420 * DAY };

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? (process.argv[i + 1] as string) : fallback;
}

async function main() {
  const outDir = arg("--out-dir", "public/data");
  const only = arg("--coins", "").split(",").filter(Boolean);
  const coins = only.length ? COINS.filter((c) => only.includes(c.id)) : COINS;
  const now = Date.now();
  const f = (u: string) => globalThis.fetch(u);
  const started = Date.now();

  const load = async (symbol: string): Promise<Record<Tf, Candle[]>> => {
    const out = {} as Record<Tf, Candle[]>;
    for (const tf of TFS) out[tf] = await fetchHistory(symbol, tf, now - HORIZONS[tf].days * DAY - EXTRA_MS[tf], now, f);
    return out;
  };

  const btcCoin = COINS.find((c) => c.id === "BTC");
  if (!btcCoin) throw new Error("BTC missing from COINS");
  let btc: Record<Tf, Candle[]> | null = null;
  try {
    btc = await load(btcCoin.binance);
  } catch (e) {
    console.error("BTC history failed:", e);
  }

  const { sampleSeries } = await import("../live/backtest");
  const byCoin: ByCoin = {};
  const errors: Record<string, string> = {};
  for (const coin of coins) {
    try {
      const h = coin.id === "BTC" && btc ? btc : await load(coin.binance);
      const higherOf: Record<Tf, Candle[]> = { "15m": h["1h"], "1h": h["4h"], "4h": h["1d"], "1d": toWeekly(h["1d"]) };
      const m: ByCoin[string] = {};
      for (const tf of TFS) {
        const since = now - HORIZONS[tf].days * DAY - WINDOW * TF_MS[tf];
        const series = h[tf].filter((c) => c.t >= since);
        m[tf] = sampleSeries(tf, series, higherOf[tf], btc ? btc[tf] : null, coin.id === "BTC", ACCEPTED_TOOLS[tf] ?? []);
      }
      byCoin[coin.id] = m;
      console.log(`${coin.id}: ${TFS.map((tf) => `${tf}=${m[tf]?.length ?? 0}`).join(" ")} (${Math.round((Date.now() - started) / 1000)} s)`);
    } catch (e) {
      errors[coin.id] = e instanceof Error ? e.message : String(e);
      console.error(`${coin.id}: ${errors[coin.id]}`);
    }
  }

  if (!Object.keys(byCoin).length) {
    console.error("Every coin failed: nothing written.");
    process.exit(1);
  }
  const stats = buildStats(byCoin, now, ACCEPTED_TOOLS, errors);
  const report = evaluateTools(byCoin, now);
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "signal-stats.json"), JSON.stringify(stats) + "\n");
  await writeFile(join(outDir, "tool-report.json"), JSON.stringify(report, null, 1) + "\n");
  console.log(`Done in ${Math.round((Date.now() - started) / 1000)} s; ${Object.keys(errors).length} coin(s) failed.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
