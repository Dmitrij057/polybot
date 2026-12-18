#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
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
