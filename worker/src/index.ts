#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { loadCryptoConfig } from "./crypto/config.js";
import { runCrypto } from "./crypto/runner.js";
import { appendDerivHistory, writeOiFile } from "./crypto/oi-snapshot.js";
import { runOnce } from "./engine.js";
import { PolymarketProvider } from "./polymarket.js";
import { JsonFileStorage, SupabaseStorage, type StorageAdapter } from "./storage.js";
import { ConsoleNotifier, TelegramClient, TelegramNotifier, type NotificationProvider } from "./telegram.js";
import { FetchHttpClient } from "./utils/http.js";
import { createLogger, errorMessage } from "./utils/logger.js";

const log = createLogger("main");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

async function main(): Promise<number> {
  const args = new Set(process.argv.slice(2));
  const cfg = loadConfig(process.env);
  const dryRun = cfg.DRY_RUN || args.has("--dry-run");
  const dataDir = path.resolve(repoRoot, cfg.DATA_DIR || "data");
  const publicDir = args.has("--no-public") ? null : path.resolve(repoRoot, cfg.PUBLIC_DATA_DIR || "miniapp/public/data");

  const http = new FetchHttpClient({
    timeoutMs: cfg.HTTP_TIMEOUT_MS,
    retries: cfg.HTTP_RETRIES,
    baseDelayMs: 500,
    maxDelayMs: 15_000,
    concurrency: cfg.HTTP_CONCURRENCY,
    userAgent: "polymarket-smart-money-signals/1.0",
  });
  const provider = new PolymarketProvider(http, cfg);

  const storage: StorageAdapter =
    cfg.SUPABASE_URL && cfg.SUPABASE_KEY
      ? new SupabaseStorage(cfg.SUPABASE_URL, cfg.SUPABASE_KEY, cfg.SUPABASE_TABLE)
      : new JsonFileStorage(dataDir, { gitRecovery: true });

  let notifier: NotificationProvider | null = null;
  let telegram: TelegramClient | null = null;
  if (dryRun) {
    notifier = new ConsoleNotifier();
  } else if (cfg.TELEGRAM_BOT_TOKEN) {
    telegram = new TelegramClient(cfg.TELEGRAM_BOT_TOKEN);
    notifier = new TelegramNotifier(telegram, { channelId: cfg.TELEGRAM_CHANNEL_ID, dmChatIds: [], miniAppUrl: cfg.MINIAPP_URL });
    if (!cfg.TELEGRAM_CHANNEL_ID && !cfg.TELEGRAM_DM_CHAT_IDS) log.warn("TELEGRAM_CHANNEL_ID is empty: alerts go only to personal recipients");
  } else {
    log.warn("TELEGRAM_BOT_TOKEN is not set: signals are computed and stored, but not sent");
  }

  const report = await runOnce({ cfg, provider, storage, notifier, telegram, publicDir, dryRun, persist: !dryRun || args.has("--persist") });
  log.info(`HTTP requests: ${http.requestCount}`);

  // Crypto module: fully isolated from Polymarket. Off unless CRYPTO_ENABLED=true;
  // any failure here is logged and never changes the Polymarket result or exit code.
  try {
    const cryptoCfg = loadCryptoConfig(process.env);
    if (cryptoCfg.CRYPTO_ENABLED) {
      const cryptoHttp = new FetchHttpClient({
        timeoutMs: cryptoCfg.CRYPTO_HTTP_TIMEOUT_MS,
        retries: cryptoCfg.CRYPTO_HTTP_RETRIES,
        baseDelayMs: 500,
        maxDelayMs: 8000,
        concurrency: cryptoCfg.CRYPTO_HTTP_CONCURRENCY,
        userAgent: "polybot-crypto-signals/1.0",
      });
      const cryptoReport = await runCrypto({ cfg: cryptoCfg, http: cryptoHttp, storage, dataDir, publicDir, persist: !dryRun || args.has("--persist") });
      log.info(`crypto: ${cryptoReport.signalsCreated} new signals, ${cryptoReport.errors.length} errors, ${cryptoHttp.requestCount} requests`);
      if (dryRun) console.log(JSON.stringify({ crypto: { ...cryptoReport, overview: undefined } }, null, 2));
      // OI history + long/short for the Mini App's live terminal (OKX serves these without browser CORS).
      if (publicDir && (!dryRun || args.has("--persist"))) {
        try {
          const oi = await writeOiFile(cryptoHttp, publicDir, Date.now());
          const failed = Object.entries(oi.coins).filter(([, c]) => c.error);
          log.info(`crypto oi snapshot: ${Object.keys(oi.coins).length - failed.length}/${Object.keys(oi.coins).length} coins`);
          const added = await appendDerivHistory(oi, path.join(dataDir, "crypto-deriv-history.jsonl"));
          log.info(`crypto deriv history: +${added} points`);
          if (failed.length > 0) log.warn(`crypto oi snapshot failures: ${failed.map(([k, c]) => `${k}: ${c.error}`).slice(0, 3).join("; ")}`);
        } catch (err) {
          log.warn(`crypto oi snapshot failed: ${errorMessage(err)}`);
        }
      }
    }
  } catch (err) {
    log.error(`crypto run failed: ${errorMessage(err)}`);
  }
  if (dryRun) {
    console.log("\n===== DRY RUN REPORT =====");
    console.log(JSON.stringify({ ...report, httpRequests: http.requestCount }, null, 2));
  }
  // Exit non-zero only if nothing useful happened (all data sources failed).
  const fatal = report.errors.length > 0 && report.tradesCollected === 0 && !report.leaderboardRefreshed && report.walletsRefreshed === 0 && report.errors.some((e) => e.startsWith("global trades"));
  return fatal && process.env.FAIL_ON_API_OUTAGE === "true" ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    log.error(`fatal: ${errorMessage(err)}`);
    process.exit(1);
  });
