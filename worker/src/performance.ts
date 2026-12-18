import type { MarketDataProvider } from "./polymarket.js";
import type {
  Horizon,
  MarketInfo,
  Observation,
  PerformanceGroupStats,
  PerformanceRecord,
  PerformanceSummary,
  Signal,
} from "./types.js";
import { HORIZON_SECONDS } from "./types.js";
import { mean, median, round } from "./utils/math.js";
import { createLogger, errorMessage } from "./utils/logger.js";

const log = createLogger("performance");
const HORIZONS: Horizon[] = ["h1", "h6", "h24", "close"];
const TIMED: Array<Exclude<Horizon, "close">> = ["h1", "h6", "h24"];
/** Give up on the "close" observation if a closed market has no final prices after this long. */
const CLOSE_GIVE_UP_SEC = 14 * 86400;

/**
 * Snapshot taken at signal time. The reference price is the market midpoint of
 * the *same outcome token* the wallet bought (so NO signals track the NO token,
 * never 1 − YES). Falls back to the wallet's fill price if no midpoint exists.
 */
export function createPerformanceRecord(signal: Signal): PerformanceRecord {
  return {
    signalId: signal.id,
    conditionId: signal.market.conditionId,
    tokenId: signal.tokenId,
    outcome: signal.outcome,
    outcomeIndex: signal.outcomeIndex,
    side: signal.side,
    walletEntryPrice: signal.entryPrice,
    referencePrice: signal.context.midpoint ?? signal.entryPrice,
    entryTs: signal.createdAt,
    tradeTs: signal.tradeTimestamp,
    wallet: signal.wallet,
    usd: signal.usd,
    signalScore: signal.score,
    signalTier: signal.tier,
    consensusScore: signal.consensus?.score ?? null,
    consensusLevel: signal.consensus?.level ?? "NONE",
    walletCategory: signal.walletCategory,
    marketCategory: signal.market.category,
    observations: {},
    status: "OPEN",
  };
}

/**
 * Price change of the position direction:
 * - changePp: (price − reference) × 100 in percentage points (sign flipped for SELL)
 * - returnPct: relative mark-to-market return of holding the token, before fees.
 * This is NOT realized profit.
 */
export function computeChange(reference: number, price: number, side: "BUY" | "SELL"): { changePp: number; returnPct: number | null } {
  const dir = side === "BUY" ? 1 : -1;
  const changePp = round((price - reference) * 100 * dir, 2);
  const returnPct = reference > 0 ? round(((price - reference) / reference) * 100 * dir, 2) : null;
  return { changePp, returnPct };
}

export function observation(rec: PerformanceRecord, price: number | null, status: Observation["status"], source: Observation["source"], nowSec: number): Observation {
  if (price === null || status !== "OK") {
    return { status, observedAt: nowSec, price, changePp: null, returnPct: null, source };
  }
  return { status, observedAt: nowSec, price, ...computeChange(rec.referencePrice, price, rec.side), source };
}

/** Final price of an outcome when the market is resolved (≈0 or ≈1), else null. */
export function resolutionPrice(market: MarketInfo, rec: Pick<PerformanceRecord, "tokenId" | "outcomeIndex">): number | null {
  if (!market.closed || !market.outcomePrices) return null;
  let idx = market.clobTokenIds.indexOf(rec.tokenId);
  if (idx < 0 && rec.outcomeIndex !== null) idx = rec.outcomeIndex;
  const p = market.outcomePrices[idx];
  if (p === undefined) return null;
  return p <= 0.02 || p >= 0.98 ? Math.round(p) : null;
}

/**
 * How late an observation may be taken and still count for its horizon
 * (GitHub cron runs are often delayed). A later measurement would describe a
 * different holding period, so it is recorded as UNAVAILABLE instead.
 */
export function horizonTolerance(h: Exclude<Horizon, "close">): number {
  return Math.max(1800, HORIZON_SECONDS[h] / 2);
}

function isLate(rec: PerformanceRecord, h: Exclude<Horizon, "close">, nowSec: number): boolean {
  return nowSec - (rec.entryTs + HORIZON_SECONDS[h]) > horizonTolerance(h);
}

/** True for a closed market whose prices are not final yet (resolution pending). */
export function awaitingResolution(market: MarketInfo): boolean {
  return market.closed && !(market.outcomePrices ?? []).some((p) => p >= 0.98);
}

export function dueHorizons(rec: PerformanceRecord, nowSec: number): Array<Exclude<Horizon, "close">> {
  return TIMED.filter((h) => rec.observations[h] === undefined && nowSec >= rec.entryTs + HORIZON_SECONDS[h]);
}

export interface PerformanceDeps {
  provider: Pick<MarketDataProvider, "midpoints" | "book" | "markets">;
  getMarket: (conditionId: string) => MarketInfo | undefined;
}

/** Updates due observations in place. Errors only mark observations unavailable; they never drop records. */
export async function updatePerformance(records: PerformanceRecord[], deps: PerformanceDeps, nowSec: number): Promise<number> {
  const open = records.filter((r) => r.status === "OPEN");
  if (open.length === 0) return 0;
  let updates = 0;

  // 1) Resolution / close observations from market metadata.
  for (const rec of open) {
    const market = deps.getMarket(rec.conditionId);
    if (!market?.closed) continue;
    const final = resolutionPrice(market, rec);
    if (final !== null) {
      // After resolution the token's value is final, so every horizon still ahead equals it.
      // A horizon that passed long ago (missed runs) cannot be reconstructed: the market may
      // have resolved only after it.
      for (const h of TIMED) {
        if (rec.observations[h] !== undefined) continue;
        rec.observations[h] = isLate(rec, h, nowSec) ? observation(rec, null, "UNAVAILABLE", "none", nowSec) : observation(rec, final, "OK", "resolution", nowSec);
      }
      rec.observations.close = observation(rec, final, "OK", "resolution", nowSec);
      rec.status = "RESOLVED";
      updates++;
    } else {
      const endSec = market.endDate ? Date.parse(market.endDate) / 1000 : Number.NaN;
      const since = Number.isFinite(endSec) ? endSec : rec.entryTs;
      if (nowSec - since <= CLOSE_GIVE_UP_SEC) continue;
      rec.observations.close = observation(rec, null, "UNAVAILABLE", "none", nowSec);
      rec.status = "RESOLVED";
      updates++;
    }
  }

  // 2) Timed horizons from live midpoints (batched).
  const pending = open.filter((r) => r.status === "OPEN" && dueHorizons(r, nowSec).length > 0);
  if (pending.length === 0) return updates;
  let mids = new Map<string, number>();
  try {
    mids = await deps.provider.midpoints([...new Set(pending.map((r) => r.tokenId))]);
  } catch (err) {
    log.warn(`midpoints failed: ${errorMessage(err)}`);
  }
  for (const rec of pending) {
    const mid = mids.get(rec.tokenId);
    let obs: Observation;
    if (mid !== undefined) {
      obs = observation(rec, mid, "OK", "midpoint", nowSec);
    } else {
      let book = null;
      try {
        book = await deps.provider.book(rec.tokenId);
      } catch (err) {
        log.debug(`book failed for ${rec.tokenId}: ${errorMessage(err)}`);
      }
      if (book && book.midpoint !== null) obs = observation(rec, book.midpoint, "OK", "midpoint", nowSec);
      else if (book) obs = observation(rec, book.lastTradePrice, "NO_LIQUIDITY", "last_trade", nowSec);
      else obs = observation(rec, null, "UNAVAILABLE", "none", nowSec);
    }
    for (const h of dueHorizons(rec, nowSec)) {
      rec.observations[h] = isLate(rec, h, nowSec) ? { ...obs, status: "UNAVAILABLE", changePp: null, returnPct: null } : obs;
    }
    updates++;
  }
  return updates;
}

/* ------------------------------------------------------------------ */
/* Aggregated analytics                                                */
/* ------------------------------------------------------------------ */

export function groupStats(records: readonly PerformanceRecord[], horizon: Horizon, minSample: number): PerformanceGroupStats {
  const obs = records
    .map((r) => r.observations[horizon])
    .filter((o): o is Observation => o !== undefined && o.status === "OK" && o.changePp !== null);
  const changes = obs.map((o) => o.changePp as number);
  const returns = obs.map((o) => o.returnPct).filter((v): v is number => v !== null);
  const sufficient = changes.length >= minSample;
  const r2 = (v: number | null) => (v === null ? null : round(v, 2));
  return {
    count: changes.length,
    avgChangePp: sufficient ? r2(mean(changes)) : null,
    medianChangePp: sufficient ? r2(median(changes)) : null,
    avgReturnPct: sufficient ? r2(mean(returns)) : null,
    positiveShare: sufficient ? round(changes.filter((c) => c > 0).length / changes.length, 3) : null,
    sufficient,
  };
}

function byHorizon(records: readonly PerformanceRecord[], minSample: number): Record<Horizon, PerformanceGroupStats> {
  return Object.fromEntries(HORIZONS.map((h) => [h, groupStats(records, h, minSample)])) as Record<Horizon, PerformanceGroupStats>;
}

function groupBy(records: readonly PerformanceRecord[], key: (r: PerformanceRecord) => string, minSample: number) {
  const groups = new Map<string, PerformanceRecord[]>();
  for (const r of records) {
    const k = key(r);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return Object.fromEntries([...groups.entries()].map(([k, rs]) => [k, byHorizon(rs, minSample)]));
}

export function summarizePerformance(records: readonly PerformanceRecord[], minSample = 10): PerformanceSummary {
  let unavailable = 0;
  for (const r of records) for (const o of Object.values(r.observations)) if (o && o.status !== "OK") unavailable++;
  return {
    minSample,
    horizons: byHorizon(records, minSample),
    byTier: groupBy(records, (r) => r.signalTier, minSample),
    byWalletCategory: groupBy(records, (r) => r.walletCategory, minSample),
    byMarketCategory: groupBy(records, (r) => r.marketCategory, minSample),
    consensus: byHorizon(records.filter((r) => r.consensusLevel !== "NONE"), minSample),
    nonConsensus: byHorizon(records.filter((r) => r.consensusLevel === "NONE"), minSample),
    unavailableObservations: unavailable,
    resolvedSignals: records.filter((r) => r.status === "RESOLVED").length,
  };
}
