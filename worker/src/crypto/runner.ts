import type { StorageAdapter } from "../storage.js";
import type { HttpClient } from "../utils/http.js";
import { createLogger, errorMessage } from "../utils/logger.js";
import type { CryptoConfig } from "./config.js";
import { computeConsensus, updateConsensusSeen } from "./consensus.js";
import { evaluateAsset, type Evaluation } from "./indicators.js";
import { buildMarketSources, fetchAssetData, type MarketSources } from "./market-data.js";
import { buildCandidate, isCandidate, reconcileSignals } from "./market-signals.js";
import { assetOverview, rejectionKey, writeCryptoPublic, type AssetOverview } from "./publish.js";
import { refreshSmartMoney, type SmartMoneyRunReport } from "./smart-money-runner.js";
import { runForecast, type ForecastRunReport } from "./forecast/runner.js";
import { HyperliquidClient } from "./sources/hyperliquid.js";
import { SourceHealth } from "./sources/source.js";
import { loadCrypto, loadWatchlist, saveCrypto } from "./storage.js";
import type { AssetMarketData, CandidateRejection, ConsensusEntry, SignalCandidate, Timeframe } from "./types.js";

const log = createLogger("crypto");

export interface CryptoDeps {
  cfg: CryptoConfig;
  http: HttpClient;
  storage: StorageAdapter;
  /** Directory with data files (for the watchlist). */
  dataDir: string;
  publicDir: string | null;
  /** false → read-only: nothing is written anywhere (dry runs, API checks). */
  persist: boolean;
  now?: () => number;
  /** Injected for tests. */
  sources?: MarketSources;
  hyperliquid?: HyperliquidClient;
}

export interface CryptoRunReport {
  assets: number;
  candidates: SignalCandidate[];
  rejections: CandidateRejection[];
  signalsCreated: number;
  signalsConfirmed: number;
  signalsEnded: number;
  suppressed: number;
  smartMoney: SmartMoneyRunReport | null;
  consensus: number;
  sources: Record<string, { ok: boolean; error: string | null }>;
  errors: string[];
  overview: AssetOverview[];
  consensusEntries: ConsensusEntry[];
  forecast: ForecastRunReport | null;
}

/** One crypto pass. Never throws for API problems: errors are reported and stored state is kept. */
export async function runCrypto(deps: CryptoDeps): Promise<CryptoRunReport> {
  const { cfg } = deps;
  const now = deps.now ?? Date.now;
  const nowMs = now();
  const deadline = Date.now() + cfg.CRYPTO_TIME_BUDGET_MS;
  const { data } = await loadCrypto(deps.storage);
  const health = new SourceHealth();
  const sources = deps.sources ?? buildMarketSources(deps.http, cfg, now);
  const errors: string[] = [];

  // ---- Market data + signals ----
  const marketData: AssetMarketData[] = [];
  for (const asset of cfg.CRYPTO_ASSETS) {
    if (Date.now() > deadline) {
      errors.push(`time budget exhausted before ${asset}`);
      break;
    }
    try {
      marketData.push(await fetchAssetData(asset, sources, health, data.state, nowMs, cfg));
    } catch (err) {
      errors.push(`${asset}: ${errorMessage(err)}`);
    }
  }
  const evaluations: Evaluation[] = [];
  const candidates: SignalCandidate[] = [];
  const rejections: CandidateRejection[] = [];
  for (const md of marketData) {
    for (const tf of cfg.CRYPTO_TIMEFRAMES as Timeframe[]) {
      const ev = evaluateAsset(md, tf, nowMs, cfg);
      evaluations.push(ev);
      const c = buildCandidate(ev, cfg);
      if (isCandidate(c)) candidates.push(c);
      else rejections.push(c);
    }
  }
  const prices: Record<string, number | null> = {};
  for (const ev of evaluations) if (ev.price !== null && !ev.stale) prices[ev.asset] = ev.price;
  const rec = reconcileSignals(data.signals.signals, candidates, prices, nowMs, cfg);
  data.signals.signals = rec.signals;
  if (rec.created.length || rec.ended.length || rec.confirmed.length || data.signals.updatedAt === null) data.signals.updatedAt = nowMs;

  // ---- Smart money ----
  let smartMoney: SmartMoneyRunReport | null = null;
  const watch = await loadWatchlist(deps.dataDir, cfg);
  if (watch.invalid.length) errors.push(`watchlist: skipped invalid entries: ${watch.invalid.join(", ")}`);
  if (watch.wallets.length > 0) {
    const hl = deps.hyperliquid ?? new HyperliquidClient(deps.http, cfg.HYPERLIQUID_API_URL);
    try {
      smartMoney = await refreshSmartMoney(hl, watch.wallets, data.wallets, data.state, nowMs, cfg, deadline);
      errors.push(...smartMoney.errors.slice(0, 10));
    } catch (err) {
      errors.push(`smart money: ${errorMessage(err)}`);
    }
  } else if (watch.invalid.length === 0) {
    data.wallets.wallets = {}; // watchlist deliberately emptied (a broken file never wipes records)
  }
  const consensus = computeConsensus(Object.values(data.wallets.wallets), nowMs, cfg, data.state.consensusSeen);
  data.state.consensusSeen = updateConsensusSeen(data.state.consensusSeen, consensus, nowMs);

  // ---- Source health (persisted) ----
  const sourceReport = health.report();
  for (const [id, r] of Object.entries(sourceReport)) {
    const prev = data.state.sources[id] ?? { lastOkAt: null, lastErrorAt: null, lastError: null };
    data.state.sources[id] = r.ok ? { ...prev, lastOkAt: nowMs } : { ...prev, lastErrorAt: nowMs, lastError: (r.error ?? "").slice(0, 200) };
  }
  data.state.lastRunAt = nowMs;
  if (marketData.some((m) => Object.keys(m.candles).length > 0)) data.state.lastSuccessAt = nowMs;
  data.state.counters.runs++;
  data.state.counters.signalsCreated += rec.created.length;

  const decisions: Record<string, string> = {};
  for (const r of rejections) decisions[rejectionKey(r)] = r.reason;
  for (const c of candidates) decisions[`${c.asset}:${c.timeframe}`] = `signal_${c.direction.toLowerCase()}`;
  const overview = marketData.map((md) => assetOverview(md, evaluations.filter((e) => e.asset === md.asset), decisions, nowMs));
  for (const md of marketData) errors.push(...md.errors);

  // ---- Forecast engine (independent of signals; its own files) ----
  let forecast: ForecastRunReport | null = null;
  if (cfg.CRYPTO_FORECAST_ENABLED) {
    try {
      forecast = await runForecast({
        http: deps.http,
        storage: deps.storage,
        dataDir: deps.dataDir,
        publicDir: deps.publicDir,
        persist: deps.persist,
        assets: cfg.CRYPTO_ASSETS,
        binanceVisionUrl: cfg.BINANCE_VISION_URL,
        modelsFile: cfg.CRYPTO_MODELS_FILE,
        context: cfg.CRYPTO_CONTEXT_ENABLED,
        now: nowMs,
        deadline: Math.max(deadline, Date.now() + 60_000),
      });
      errors.push(...forecast.errors.slice(0, 10));
    } catch (err) {
      errors.push(`forecast: ${errorMessage(err)}`);
    }
  }

  if (deps.persist) {
    await saveCrypto(deps.storage, data);
    if (deps.publicDir) await writeCryptoPublic(deps.publicDir, data, overview, consensus, sourceReport, cfg, nowMs, watch.wallets.length);
  }
  for (const s of rec.created) log.info(`new crypto signal ${s.asset} ${s.timeframe} ${s.direction} score=${s.score}`);
  log.info(`crypto: ${candidates.length} candidates, ${rec.created.length} new, ${rec.confirmed.length} confirmed, ${rec.ended.length} ended; consensus=${consensus.filter((c) => c.status === "CONSENSUS").length}`);

  return {
    assets: marketData.length,
    candidates,
    rejections,
    signalsCreated: rec.created.length,
    signalsConfirmed: rec.confirmed.length,
    signalsEnded: rec.ended.length,
    suppressed: rec.suppressed.length,
    smartMoney,
    consensus: consensus.filter((c) => c.status === "CONSENSUS").length,
    sources: sourceReport,
    errors,
    overview,
    consensusEntries: consensus,
    forecast,
  };
}
