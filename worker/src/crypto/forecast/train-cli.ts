#!/usr/bin/env node
/**
 * Offline training + walk-forward evaluation: `npm run crypto:train -w worker -- [flags]`.
 *   --assets BTC,ETH,SOL   --horizons 1h,4h   --cache <dir> (default .cache/crypto-history)
 *   --write                write data/crypto-models.json and docs/crypto-forecast/backtest.md
 * Without --write only prints the report (read-only).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FetchHttpClient } from "../../utils/http.js";
import { createLogger } from "../../utils/logger.js";
import { HORIZON_IDS, type HorizonId } from "./horizons.js";
import { renderReport } from "./report.js";
import { trainAll } from "./train.js";

const log = createLogger("crypto-train");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const assets = (value("--assets") ?? process.env.CRYPTO_ASSETS ?? "BTC,ETH,SOL").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const horizons = value("--horizons")?.split(",").filter((h): h is HorizonId => (HORIZON_IDS as readonly string[]).includes(h));
  const cacheDir = path.resolve(repoRoot, value("--cache") ?? ".cache/crypto-history");
  const http = new FetchHttpClient({ timeoutMs: 20_000, retries: 4, baseDelayMs: 1000, maxDelayMs: 15_000, concurrency: 2, userAgent: "polybot-crypto-train/1.0" });
  const file = await trainAll({ http, baseUrl: process.env.CRYPTO_BINANCE_VISION_URL ?? "https://data-api.binance.vision", assets, horizons, cacheDir });
  const report = renderReport(file, assets);
  if (argv.includes("--write")) {
    const dataDir = path.resolve(repoRoot, process.env.DATA_DIR || "data");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path.join(dataDir, "crypto-models.json"), `${JSON.stringify(file, null, 1)}\n`);
    const docs = path.resolve(repoRoot, "docs/crypto-forecast");
    mkdirSync(docs, { recursive: true });
    writeFileSync(path.join(docs, "backtest.md"), report);
    log.info("written", { models: path.join(dataDir, "crypto-models.json"), report: path.join(docs, "backtest.md") });
  } else {
    console.log(report);
  }
  log.info(`requests: ${http.requestCount}`);
}

main().catch((err) => {
  log.error(String(err instanceof Error ? (err.stack ?? err.message) : err));
  process.exit(1);
});
