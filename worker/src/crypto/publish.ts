import path from "node:path";
import { atomicWriteJson } from "../storage.js";
import type { CryptoConfig } from "./config.js";
import { closedCandles, oiChange, type Evaluation } from "./indicators.js";
import type { CryptoBundle } from "./storage.js";
import type { AssetMarketData, CandidateRejection, ConsensusEntry, WalletRecord } from "./types.js";

/**
 * Public crypto files for the Mini App (miniapp/public/data/crypto-*.json).
 * Only public market data and analytics of public addresses — no secrets.
 */

export const LIMITATIONS = [
  "liquidations: Binance отдаёт ликвидации только через WebSocket-поток (REST-эндпоинт отключён), Hyperliquid публичной ленты ликвидаций не имеет. Worker запускается по расписанию GitHub Actions (на практике раз в несколько часов) и не держит постоянное соединение, поэтому массовые ликвидации не отслеживаются.",
  "binance_geo: Binance отвечает HTTP 451 на запросы из ряда юрисдикций, включая облачные IP США (раннеры GitHub Actions). Поэтому свечи берутся из data-api.binance.vision (спот Binance), а деривативы — из Hyperliquid; источник указан у каждого показателя.",
  "hyperliquid_oi: У Hyperliquid нет истории Open Interest; изменение OI считается по собственным снимкам Worker, которые делаются только при его запуске. Запуски идут раз в несколько часов, поэтому изменение OI за 1 ч обычно недоступно, а за 24 ч — только если снимок суточной давности попал в окно ±30 минут.",
  "smart_money_discovery: Бесплатного официального API для поиска прибыльных кошельков нет. Список адресов ведётся вручную (data/crypto-watchlist.json или переменная CRYPTO_WATCH_WALLETS); статус Smart Money присваивается только после проверки истории.",
  "fills_limit: Hyperliquid отдаёт не более 10 000 последних сделок адреса; для очень активных кошельков статистика считается по доступной части истории (отмечено как «история усечена»).",
];

export interface AssetOverview {
  asset: string;
  price: number | null;
  priceSource: string | null;
  change24h: number | null;
  volume24hUsd: number | null;
  candleSource: string | null;
  lastCandleAt: number | null;
  fundingRate8h: number | null;
  fundingIntervalHours: number | null;
  nextFundingTime: number | null;
  fundingAvg30d: number | null;
  derivativesSource: string | null;
  openInterest: number | null;
  openInterestUsd: number | null;
  oiChange1h: number | null;
  oiChange24h: number | null;
  oiSource: string | null;
  evaluations: Array<{
    timeframe: string;
    stale: boolean;
    decision: string;
    factors: Array<{ id: string; available: boolean; triggered: boolean; direction: number; value: number | null; threshold: number; note: string | null }>;
  }>;
  errors: string[];
}

export function assetOverview(data: AssetMarketData, evals: readonly Evaluation[], decisions: Record<string, string>, nowMs: number): AssetOverview {
  const hourly = data.candles["1h"];
  const closed = hourly ? closedCandles(hourly.value, nowMs) : [];
  const last24 = closed.slice(-24);
  const lastC = closed[closed.length - 1];
  const base = closed[closed.length - 25];
  const fresh5m = data.candles["5m"] ? closedCandles(data.candles["5m"].value, nowMs).slice(-1)[0] : undefined;
  const d = data.derivatives?.value ?? null;
  const price = d?.markPrice ?? fresh5m?.close ?? lastC?.close ?? null;
  const oiPts = data.oiHistory?.value ?? [];
  const ch1 = oiPts.length ? oiChange(oiPts, 3_600_000, nowMs, 10 * 60_000) : null;
  const ch24 = oiPts.length ? oiChange(oiPts, 24 * 3_600_000, nowMs, 30 * 60_000) : null;
  const fh = data.fundingHistory?.value ?? [];
  return {
    asset: data.asset,
    price,
    priceSource: d?.markPrice != null ? (data.derivatives?.source ?? null) : (data.candles["5m"]?.source ?? hourly?.source ?? null),
    // Same-venue change: latest candle close vs. 24h earlier (never mixes exchanges).
    change24h: base && (fresh5m ?? lastC) ? (fresh5m ?? (lastC as NonNullable<typeof lastC>)).close / base.close - 1 : null,
    volume24hUsd: last24.length === 24 ? last24.reduce((s, c) => s + (c.quoteVolume ?? c.volume * c.close), 0) : null,
    candleSource: data.candles["5m"]?.source ?? hourly?.source ?? null,
    lastCandleAt: fresh5m?.closeTime ?? lastC?.closeTime ?? null,
    fundingRate8h: d?.fundingRate8h ?? null,
    fundingIntervalHours: d?.fundingIntervalHours ?? null,
    nextFundingTime: d?.nextFundingTime ?? null,
    fundingAvg30d: fh.length ? fh.reduce((s, p) => s + p.rate8h, 0) / fh.length : null,
    derivativesSource: data.derivatives?.source ?? null,
    openInterest: d?.openInterest ?? null,
    openInterestUsd: d?.openInterest != null && price !== null ? d.openInterest * price : null,
    oiChange1h: ch1?.change ?? null,
    oiChange24h: ch24?.change ?? null,
    oiSource: data.oiHistory?.source ?? null,
    evaluations: evals.map((e) => ({
      timeframe: e.timeframe,
      stale: e.stale,
      decision: decisions[`${e.asset}:${e.timeframe}`] ?? "none",
      factors: e.factors.map((f) => ({ id: f.id, available: f.available, triggered: f.triggered, direction: f.direction, value: f.value, threshold: f.threshold, note: f.note })),
    })),
    errors: data.errors.slice(0, 6),
  };
}

/**
 * Source health for the Mini App: only the sources the current configuration uses.
 * Sources dropped from CRYPTO_CANDLE_SOURCES / CRYPTO_DERIVATIVES_SOURCES keep their history in
 * crypto-state.json but are not shown as "unavailable": the Worker no longer calls them.
 */
export function publicSources(
  state: CryptoBundle["state"]["sources"],
  sourceReport: Record<string, { ok: boolean; error: string | null }>,
  cfg: Pick<CryptoConfig, "CRYPTO_CANDLE_SOURCES" | "CRYPTO_DERIVATIVES_SOURCES">,
) {
  const used = new Set([...cfg.CRYPTO_CANDLE_SOURCES, ...cfg.CRYPTO_DERIVATIVES_SOURCES]);
  return Object.entries(state)
    .filter(([id]) => used.has(id) || id in sourceReport)
    .map(([id, h]) => ({ id, ...h, okThisRun: sourceReport[id]?.ok ?? null }));
}

export const rejectionKey = (r: CandidateRejection): string => `${r.asset}:${r.timeframe}`;

const PUBLIC_POSITIONS = 50;

/** Public view of a wallet: the largest positions only (market makers hold hundreds), no raw error text. */
function publicWallet(w: WalletRecord) {
  const account = w.account ? { ...w.account, positionsTotal: w.account.positions.length, positions: [...w.account.positions].sort((a, b) => b.positionValue - a.positionValue).slice(0, PUBLIC_POSITIONS) } : null;
  return { ...w, account, patterns: w.patterns.slice(0, 20), error: w.error ? "unavailable" : null };
}

export async function writeCryptoPublic(
  dir: string,
  bundle: CryptoBundle,
  overview: AssetOverview[],
  consensus: ConsensusEntry[],
  sourceReport: Record<string, { ok: boolean; error: string | null }>,
  cfg: CryptoConfig,
  nowMs: number,
  watchlistSize: number,
): Promise<void> {
  await atomicWriteJson(path.join(dir, "crypto-market.json"), {
    generatedAt: nowMs,
    assets: overview,
    sources: publicSources(bundle.state.sources, sourceReport, cfg),
    limitations: LIMITATIONS,
    config: {
      timeframes: cfg.CRYPTO_TIMEFRAMES,
      priceZ: cfg.CRYPTO_PRICE_Z,
      volumeRatio: cfg.CRYPTO_VOLUME_RATIO,
      oiChange1h: cfg.CRYPTO_OI_CHANGE_1H,
      oiChange4h: cfg.CRYPTO_OI_CHANGE_4H,
      fundingHigh: cfg.CRYPTO_FUNDING_HIGH,
      fundingLow: cfg.CRYPTO_FUNDING_LOW,
      takerImbalance: cfg.CRYPTO_TAKER_IMBALANCE,
      weights: cfg.CRYPTO_FACTOR_WEIGHTS,
      minFactors: cfg.CRYPTO_MIN_FACTORS,
      minScore: cfg.CRYPTO_MIN_SIGNAL_SCORE,
      moderateScore: cfg.CRYPTO_MODERATE_SCORE,
      strongScore: cfg.CRYPTO_STRONG_SCORE,
    },
  });
  await atomicWriteJson(path.join(dir, "crypto-signals.json"), { updatedAt: bundle.signals.updatedAt, signals: bundle.signals.signals.slice(0, 300) });
  await atomicWriteJson(path.join(dir, "crypto-smart-money.json"), {
    generatedAt: nowMs,
    watchlistSize,
    wallets: Object.values(bundle.wallets.wallets).map(publicWallet),
    events: bundle.wallets.events.slice(0, 200),
    consensus,
    criteria: {
      minClosedTrades: cfg.SM_MIN_CLOSED_TRADES,
      minFillCoverageDays: cfg.SM_MIN_FILL_COVERAGE_DAYS,
      minHistoryDays: cfg.SM_MIN_HISTORY_DAYS,
      minMonths: cfg.SM_MIN_MONTHS,
      minRealizedPnl: cfg.SM_MIN_REALIZED_PNL,
      minProfitFactor: cfg.SM_MIN_PROFIT_FACTOR,
      maxDrawdown: cfg.SM_MAX_DRAWDOWN,
      minPositiveMonthShare: cfg.SM_MIN_POSITIVE_MONTH_SHARE,
      consensusMinParticipants: cfg.CONSENSUS_MIN_PARTICIPANTS,
      consensusMinAgreement: cfg.CONSENSUS_MIN_AGREEMENT,
      consensusFreshHours: cfg.CONSENSUS_FRESH_HOURS,
      consensusMinPositionShare: cfg.CONSENSUS_MIN_POSITION_SHARE,
    },
  });
}
