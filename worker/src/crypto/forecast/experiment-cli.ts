#!/usr/bin/env node
/**
 * Multi-source experiments (A–G) on real history:
 *   npm run crypto:experiment -w worker -- prefetch                 download / cache every source
 *   npm run crypto:experiment -w worker -- run --horizons 1h        run one or more horizons (all assets), raw results to .cache
 *   npm run crypto:experiment -w worker -- report [--write]         Holm correction across all pairs, decisions, report;
 *                                                                    --write updates data/crypto-experiments.json,
 *                                                                    docs/crypto-forecast/multi-source-backtest.md and the
 *                                                                    `ext` blocks of data/crypto-models.json
 * Never touches Polymarket files, never enables Crypto.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FetchHttpClient } from "../../utils/http.js";
import { createLogger } from "../../utils/logger.js";
import { crossAssetExclusions, finishPair, prepareAndScreen, type PairResult } from "./experiment.js";
import { decideExperiments } from "./experiment-report.js";
import { coverage } from "./ext/pit.js";
import { parseFundingPayments, smartMoneySeries, walletRole, type SmartWallet } from "./ext/smartmoney.js";
import { HyperliquidClient } from "../sources/hyperliquid.js";
import { LAYER_IDS, loadLayerSeries, type LayerId, type LayerLoadResult } from "./ext/layers.js";
import type { LoadContext } from "./ext/sources.js";
import { HORIZON_IDS, HORIZONS, type HorizonId } from "./horizons.js";
import { modelKey, type ModelsFile } from "./model-file.js";
import { barsFor, loadAssetHistory, REFERENCE_ASSET, type SourceBars } from "./train.js";

const log = createLogger("crypto-experiment");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const DAY = 86_400_000;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0] ?? "run";
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const assets = (value("--assets") ?? "BTC,ETH,SOL").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const horizons = (value("--horizons")?.split(",") ?? [...HORIZON_IDS]).filter((h): h is HorizonId => (HORIZON_IDS as readonly string[]).includes(h));
  const cacheDir = path.resolve(repoRoot, value("--cache") ?? ".cache/crypto-history");
  const outDir = path.join(cacheDir, "experiments");
  const dataDir = path.resolve(repoRoot, process.env.DATA_DIR || "data");
  const now = Number(value("--now") ?? "") || Date.now();
  const http = new FetchHttpClient({ timeoutMs: 30_000, retries: 5, baseDelayMs: 1500, maxDelayMs: 20_000, concurrency: 8, userAgent: "polybot-crypto-research/1.0" });
  const models = existsSync(path.join(dataDir, "crypto-models.json")) ? (JSON.parse(readFileSync(path.join(dataDir, "crypto-models.json"), "utf8")) as ModelsFile) : null;

  const lc = (days: number): LoadContext => ({ http, archive: { cacheDir, now, concurrency: 8 }, from: now - days * DAY, to: now });
  // Smart Money: only addresses from the reviewed watchlist (never discovered automatically).
  let smartWallets: SmartWallet[] | null = null;
  const loadSmart = async (): Promise<SmartWallet[]> => {
    if (smartWallets) return smartWallets;
    const wl = existsSync(path.join(dataDir, "crypto-watchlist.json")) ? (JSON.parse(readFileSync(path.join(dataDir, "crypto-watchlist.json"), "utf8")) as { wallets?: Array<{ address: string; group?: string | null }> }) : {};
    const client = new HyperliquidClient(http, process.env.HYPERLIQUID_API_URL ?? "https://api.hyperliquid.xyz");
    smartWallets = [];
    for (const w of wl.wallets ?? []) {
      const { fills } = await client.fillsSince(w.address, now - 720 * DAY, 50);
      const funding = parseFundingPayments(await client.fundingPayments(w.address, now - 720 * DAY).catch(() => []));
      smartWallets.push({ address: w.address, group: w.group || w.address, fills, funding, role: walletRole(fills).role });
    }
    log.info(`smart money watchlist: ${smartWallets.length} wallets, ${new Set(smartWallets.map((w) => w.group)).size} groups`);
    return smartWallets;
  };
  const loadLayers = async (asset: string, days: number): Promise<Partial<Record<LayerId, LayerLoadResult>>> => {
    const out: Partial<Record<LayerId, LayerLoadResult>> = {};
    for (const l of LAYER_IDS) {
      const started = Date.now();
      const wallets = l === "smartmoney" ? await loadSmart() : [];
      const smartMoney = wallets.length ? smartMoneySeries(wallets, asset, now - days * DAY, now) : undefined;
      out[l] = await loadLayerSeries(l, asset, lc(days), smartMoney ? { smartMoney } : undefined);
      const cov = Object.entries(out[l]?.series ?? {}).map(([k, s]) => {
        const c = coverage(s);
        return `${k}:${c.n}${c.from ? `@${new Date(c.from).toISOString().slice(0, 10)}` : ""}`;
      });
      log.info(`layer ${l} ${asset}: ${cov.join(" ")} ${out[l]?.errors.length ? `errors: ${out[l]?.errors.join("; ")}` : ""} (${Date.now() - started} ms)`);
    }
    return out;
  };

  if (cmd === "prefetch") {
    const days = Math.max(...HORIZONS.filter((h) => horizons.includes(h.id)).map((h) => h.trainDays)) + 30;
    for (const a of assets) await loadLayers(a, days);
    // Price history (all source timeframes) so that parallel `run` processes only read the cache.
    const specs = HORIZONS.filter((h) => horizons.includes(h.id));
    for (const a of [REFERENCE_ASSET, ...assets.filter((x) => x !== REFERENCE_ASSET)]) {
      await loadAssetHistory({ http, baseUrl: process.env.CRYPTO_BINANCE_VISION_URL ?? "https://data-api.binance.vision", assets, cacheDir, now }, a, specs, now);
    }
    log.info(`prefetch done, requests: ${http.requestCount}`);
    return;
  }

  if (cmd === "run") {
    mkdirSync(outDir, { recursive: true });
    const specs = HORIZONS.filter((h) => horizons.includes(h.id));
    const all = [REFERENCE_ASSET, ...assets.filter((a) => a !== REFERENCE_ASSET)];
    const history = new Map<string, SourceBars>();
    for (const a of all) history.set(a, await loadAssetHistory({ http, baseUrl: process.env.CRYPTO_BINANCE_VISION_URL ?? "https://data-api.binance.vision", assets: all, cacheDir, now }, a, specs, now));
    for (const spec of specs) {
      const started = Date.now();
      const peers: Record<string, ReturnType<typeof barsFor>> = {};
      for (const a of all) peers[a] = barsFor(history.get(a) as SourceBars, spec);
      const prepared = [];
      for (const a of assets) {
        const layers = await loadLayers(a, spec.trainDays + 30);
        const decision = models?.models[modelKey(a, spec.id)]?.decision ?? "baseline";
        const t0 = Date.now();
        prepared.push(prepareAndScreen({ asset: a, spec, bars: peers[a] ?? [], refBars: a === REFERENCE_ASSET ? undefined : peers[REFERENCE_ASSET], peers, layers, now, productionDecision: decision }));
        log.info(`screened ${a} ${spec.id} in ${Date.now() - t0} ms`);
      }
      const excl = crossAssetExclusions(prepared);
      const results: PairResult[] = prepared.map((p) => finishPair(p, excl.get(p.input.asset) ?? {}));
      writeFileSync(path.join(outDir, `${spec.id}.json`), JSON.stringify({ generatedAt: now, horizon: spec.id, results }));
      log.info(`horizon ${spec.id} done in ${Math.round((Date.now() - started) / 1000)} s`);
    }
    log.info(`requests: ${http.requestCount}`);
    return;
  }

  if (cmd === "report") {
    const files = existsSync(outDir) ? readdirSync(outDir).filter((f) => f.endsWith(".json")) : [];
    const results: PairResult[] = [];
    let generatedAt = 0;
    for (const f of files) {
      const j = JSON.parse(readFileSync(path.join(outDir, f), "utf8")) as { generatedAt: number; results: PairResult[] };
      results.push(...j.results);
      generatedAt = Math.max(generatedAt, j.generatedAt);
    }
    if (results.length === 0) throw new Error("нет результатов: сначала run");
    const { summary, report, models: updated } = decideExperiments(results, models, generatedAt);
    if (argv.includes("--write")) {
      writeFileSync(path.join(dataDir, "crypto-experiments.json"), `${JSON.stringify(summary, null, 1)}\n`);
      writeFileSync(path.resolve(repoRoot, "docs/crypto-forecast/multi-source-backtest.md"), report);
      // The models file changes only when an ext block is added or removed; base models are never altered.
      const modelsPath = path.join(dataDir, "crypto-models.json");
      const next = updated ? `${JSON.stringify(updated, null, 1)}\n` : null;
      const changed = next !== null && (!existsSync(modelsPath) || readFileSync(modelsPath, "utf8") !== next);
      if (changed) writeFileSync(modelsPath, next);
      const accepted = summary.pairs.filter((p) => p.decision === "multi_source").map((p) => `${p.asset} ${p.horizon}`);
      log.info(
        `written data/crypto-experiments.json, docs/crypto-forecast/multi-source-backtest.md; accepted: ${accepted.join(", ") || "none"}; ` +
          (changed ? "data/crypto-models.json updated (ext blocks)" : "data/crypto-models.json unchanged"),
      );
    } else {
      console.log(report);
    }
    return;
  }
  throw new Error(`unknown command ${cmd}`);
}

main().catch((err) => {
  log.error(String(err instanceof Error ? (err.stack ?? err.message) : err));
  process.exit(1);
});
