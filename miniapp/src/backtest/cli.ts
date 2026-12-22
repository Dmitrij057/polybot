/** Daily backtest: history from Binance → signal-stats.json. Usage: npm run backtest -w miniapp -- --out-dir public/data */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildStats, HORIZONS, sampleMarket, type MarketSample } from "../live/backtest";
import { WINDOW } from "../live/factors";
import { MODEL, MODEL_TFS, type ModelTf } from "../live/signal";
import { TF_MS } from "../live/types";
import { loadMarket } from "./load";

const DAY = 86_400_000;

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? (process.argv[i + 1] as string) : fallback;
}

async function main() {
  const outDir = arg("--out-dir", "public/data");
  const now = Date.now();
  const errors: Record<string, string> = {};
  const byTf: Partial<Record<ModelTf, MarketSample[]>> = {};
  for (const tf of MODEL_TFS) {
    const since = now - HORIZONS[tf].days * DAY;
    const series = await loadMarket(tf, since - WINDOW * TF_MS[tf], now, errors);
    byTf[tf] = sampleMarket(tf, series, HORIZONS[tf].bars, since, now);
    console.log(`${tf}: ${byTf[tf]?.length ?? 0} cases (${Math.round((Date.now() - now) / 1000)} s)`);
  }
  for (const [coin, e] of Object.entries(errors)) console.error(`${coin}: ${e}`);
  const stats = buildStats(byTf, now, MODEL, errors);
  if (MODEL_TFS.some((tf) => !stats.pooled[tf])) {
    console.error("No history for a whole timeframe: nothing written.");
    process.exit(1);
  }
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "signal-stats.json"), JSON.stringify(stats) + "\n");
  console.log(`Done in ${Math.round((Date.now() - now) / 1000)} s; ${Object.keys(errors).length} coin(s) failed.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
