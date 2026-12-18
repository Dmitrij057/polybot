#!/usr/bin/env node
/**
 * Stand-alone crypto run: `npm run crypto -w worker -- [flags]`.
 *   (default)          read-only check against the live APIs: prints a report, writes nothing
 *   --persist          write data/crypto-*.json and the Mini App public files
 *   --wallet 0x…       add an address to the watchlist for this run only (repeatable)
 *   --assets BTC,ETH   override CRYPTO_ASSETS
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JsonFileStorage } from "../storage.js";
import { FetchHttpClient } from "../utils/http.js";
import { createLogger, errorMessage } from "../utils/logger.js";
import { loadCryptoConfig } from "./config.js";
import { runCrypto } from "./runner.js";

const log = createLogger("crypto-cli");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const flag = (name: string) => argv.includes(name);
  const values = (name: string) => argv.flatMap((a, i) => (a === name && argv[i + 1] ? [argv[i + 1] as string] : []));
  const env: Record<string, string | undefined> = { ...process.env };
  const extraWallets = values("--wallet");
  if (extraWallets.length) env.CRYPTO_WATCH_WALLETS = [env.CRYPTO_WATCH_WALLETS ?? "", ...extraWallets].filter(Boolean).join(",");
  const assets = values("--assets")[0];
  if (assets) env.CRYPTO_ASSETS = assets;
  const cfg = loadCryptoConfig(env);
  const persist = flag("--persist");
  const dataDir = path.resolve(repoRoot, process.env.DATA_DIR || "data");
  const http = new FetchHttpClient({
    timeoutMs: cfg.CRYPTO_HTTP_TIMEOUT_MS,
    retries: cfg.CRYPTO_HTTP_RETRIES,
    baseDelayMs: 500,
    maxDelayMs: 8000,
    concurrency: cfg.CRYPTO_HTTP_CONCURRENCY,
    userAgent: "polybot-crypto-signals/1.0",
  });
  const report = await runCrypto({
    cfg,
    http,
    storage: new JsonFileStorage(dataDir, { gitRecovery: true }),
    dataDir,
    publicDir: persist ? path.resolve(repoRoot, process.env.PUBLIC_DATA_DIR || "miniapp/public/data") : null,
    persist,
  });
  console.log(JSON.stringify({ ...report, httpRequests: http.requestCount }, null, 2));
  if (!persist) log.info("read-only run: nothing was written (use --persist to save)");
}

main().catch((err: unknown) => {
  log.error(`fatal: ${errorMessage(err)}`);
  process.exit(1);
});
