/** Daily backtest: history from Binance → signal-stats.json. Usage: npm run backtest -w miniapp -- --out-dir public/data */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildStats, sampleSetup, type Sample } from "../live/backtest";
import { WINDOW } from "../live/factors";
import { MODEL, SETUP_IDS, SETUPS, type SetupId } from "../live/signal";
import { tape, type Tapes } from "../live/tape";
import { TF_MS } from "../live/types";
import { arg } from "./args";
import { loadMarket } from "./load";

/** How much history measures each signal. */
const DAYS: Record<SetupId, number> = { "15m": 730, day: 1600 };
const DAY = 86_400_000;

async function main() {
  const outDir = arg("--out-dir", "public/data");
  const now = Date.now();
  const errors: Record<string, string> = {};
  const samples: Partial<Record<SetupId, Sample[]>> = {};
  for (const id of SETUP_IDS) {
    const since = now - DAYS[id] * DAY;
    const tapes: Tapes = {};
    for (const tf of SETUPS[id].tfs) tapes[tf] = tape(tf, await loadMarket(tf, since - WINDOW * TF_MS[tf], now, errors));
    samples[id] = sampleSetup(id, tapes, MODEL, since, now);
    console.log(`${id}: ${samples[id]?.length ?? 0} cases (${Math.round((Date.now() - now) / 1000)} s)`);
  }
  for (const [coin, e] of Object.entries(errors)) console.error(`${coin}: ${e}`);
  const stats = buildStats(samples, now, MODEL.id, errors);
  if (SETUP_IDS.some((id) => !stats.pooled[id])) {
    console.error("No history for a whole signal: nothing written.");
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
