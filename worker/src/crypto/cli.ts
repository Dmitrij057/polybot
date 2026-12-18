#!/usr/bin/env node
/**
 * Stand-alone crypto run: `npm run crypto -w worker -- [flags]`.
 *   (default)          read-only check against the live APIs: prints a report, writes nothing
 *   --persist          write data/crypto-*.json and the Mini App public files (miniapp/public/data/crypto-*.json)
 *   --accumulate       history only: write data/crypto-*.json (incl. the monthly snapshot archive), never the
 *                      Mini App public files — collecting history this way publishes nothing and does not turn
 *                      Crypto on (production runs only through the workflow with CRYPTO_ENABLED=true)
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
  const accumulate = flag("--accumulate");
  const persist = flag("--persist") || accumulate;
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
    publicDir: persist && !accumulate ? path.resolve(repoRoot, process.env.PUBLIC_DATA_DIR || "miniapp/public/data") : null,
    persist,
  });
  const fc = report.forecast;
  const forecast = fc && {
    recorded: fc.recorded,
    resolved: fc.resolved,
    expired: fc.expired,
    contextRefreshed: fc.contextRefreshed,
    errors: fc.errors,
    assets: fc.assets.map((a) => ({
      asset: a.asset,
      price: a.price,
      dataQuality: `${a.dataQuality.status}${a.dataQuality.issues.length ? `: ${a.dataQuality.issues.join("; ")}` : ""}`,
      forecasts: a.forecasts.map((f) =>
        f.p
          ? `${f.horizon} ${f.basis} ↓${(f.p[0] * 100).toFixed(1)} →${(f.p[1] * 100).toFixed(1)} ↑${(f.p[2] * 100).toFixed(1)} range ${f.range?.lo.toFixed(2)}…${f.range?.hi.toFixed(2)} ${f.regime}${f.onTime ? "" : " (late)"}`
          : `${f.horizon} ${f.status}: ${f.statusReason}`,
      ),
    })),
  };
  console.log(JSON.stringify({ ...report, forecast, httpRequests: http.requestCount }, null, 2));
  if (!persist) log.info("read-only run: nothing was written (use --accumulate to collect history, --persist to also write Mini App files)");
  else if (accumulate) log.info(`history saved to ${dataDir} (crypto-*.json only); Mini App public files were not written`);
}

main().catch((err: unknown) => {
  log.error(`fatal: ${errorMessage(err)}`);
  process.exit(1);
});
