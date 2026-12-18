import { classify } from "./dataset.js";
import type { HorizonForecast } from "./engine.js";
import type { HorizonId } from "./horizons.js";
import { argmax, brier, logLoss, type Probs } from "./metrics.js";
import type { Decision } from "./model-file.js";
import { REGIMES, type Regime } from "./regime.js";
import { TF_MS, type Bar } from "./series.js";

/**
 * Validation Engine (live): every forecast is stored before its outcome is known
 * and resolved later with the Binance spot close at exactly the target time.
 * Aggregates are cumulative and never trimmed; individual records are bounded.
 */

export interface ForecastRecord {
  id: string;
  asset: string;
  horizon: HorizonId;
  origin: number;
  target: number;
  issuedAt: number;
  price: number;
  p: [number, number, number];
  pBase: [number, number, number];
  basis: Decision;
  lo: number;
  mid: number;
  hi: number;
  /** Horizon volatility (log units) used for the flat band. */
  sigmaH: number;
  regime: Regime;
  engineVersion: string;
  modelTrainedAt: string | null;
  /** Additional layers that entered p (multi-source model); absent for the base forecast. */
  layers?: string[] | undefined;
  outcome?: { price: number; r: number; y: 0 | 1 | 2; resolvedAt: number } | undefined;
  /** Set when no price for the target time could be obtained (counted, never silently dropped). */
  expired?: boolean | undefined;
}

export interface Accum {
  n: number;
  logLoss: number;
  logLossBase: number;
  brier: number;
  brierBase: number;
  hits: number;
  dirN: number;
  dirHits: number;
  covered: number;
  absErrPct: number;
  /** Per-class calibration: 10 bins × [count, Σp, Σhit] for the three classes pooled. */
  calib: Array<[number, number, number]>;
}

export interface SeriesStats {
  all: Accum;
  byRegime: Partial<Record<Regime, Accum>>;
  byBasis: Partial<Record<Decision, Accum>>;
  /** Split by engine: base model, climatology or multi-source model (optional for older files). */
  byEngine?: Partial<Record<"model" | "baseline" | "multi_source", Accum>>;
  expired: number;
  firstResolved: number | null;
  lastResolved: number | null;
}

export interface ForecastsFile {
  version: 1;
  updatedAt: string;
  pending: ForecastRecord[];
  /** Latest resolved records, at most RECENT_PER_SERIES per asset×horizon. */
  recent: ForecastRecord[];
  stats: Record<string, SeriesStats>;
}

export const RECENT_PER_SERIES = 100;
const MAX_PENDING_AGE_MS = 10 * 86_400_000;

export const emptyAccum = (): Accum => ({
  n: 0,
  logLoss: 0,
  logLossBase: 0,
  brier: 0,
  brierBase: 0,
  hits: 0,
  dirN: 0,
  dirHits: 0,
  covered: 0,
  absErrPct: 0,
  calib: Array.from({ length: 10 }, () => [0, 0, 0] as [number, number, number]),
});

export const emptyForecasts = (): ForecastsFile => ({ version: 1, updatedAt: new Date(0).toISOString(), pending: [], recent: [], stats: {} });

export const seriesKey = (asset: string, horizon: HorizonId) => `${asset}:${horizon}`;
export const recordId = (f: { asset: string; horizon: HorizonId; origin: number }) => `${f.asset}:${f.horizon}:${f.origin}`;

export function addToAccum(a: Accum, rec: ForecastRecord): void {
  const o = rec.outcome;
  if (!o) return;
  const p = rec.p as Probs;
  a.n++;
  a.logLoss += logLoss(p, o.y);
  a.logLossBase += logLoss(rec.pBase, o.y);
  a.brier += brier(p, o.y);
  a.brierBase += brier(rec.pBase, o.y);
  if (argmax(p) === o.y) a.hits++;
  if (o.y !== 1 && p[0] !== p[2]) {
    a.dirN++;
    if ((p[2] > p[0]) === (o.y === 2)) a.dirHits++;
  }
  if (o.price >= rec.lo && o.price <= rec.hi) a.covered++;
  a.absErrPct += (Math.abs(o.price - rec.mid) / rec.price) * 100;
  for (let k = 0; k < 3; k++) {
    const bin = a.calib[Math.min(9, Math.floor((p[k] as number) * 10))] as [number, number, number];
    bin[0]++;
    bin[1] += p[k] as number;
    bin[2] += o.y === k ? 1 : 0;
  }
}

function statsFor(file: ForecastsFile, key: string): SeriesStats {
  file.stats[key] ??= { all: emptyAccum(), byRegime: {}, byBasis: {}, expired: 0, firstResolved: null, lastResolved: null };
  return file.stats[key] as SeriesStats;
}

/** Stores new on-time forecasts (one per asset × horizon × origin). Returns how many were added. */
export function recordForecasts(file: ForecastsFile, forecasts: readonly HorizonForecast[], engineVersion: string, now: number): number {
  const known = new Set([...file.pending, ...file.recent].map((r) => r.id));
  let added = 0;
  for (const f of forecasts) {
    if (f.status !== "ok" || !f.onTime || !f.p || !f.pBase || !f.range || !f.regime || f.sigmaHPct === null) continue;
    const id = recordId(f);
    if (known.has(id)) continue;
    file.pending.push({
      id,
      asset: f.asset,
      horizon: f.horizon,
      origin: f.origin,
      target: f.target,
      issuedAt: now,
      price: f.price,
      p: f.p,
      pBase: f.pBase,
      basis: f.basis,
      lo: f.range.lo,
      mid: f.range.mid,
      hi: f.range.hi,
      sigmaH: f.sigmaHPct / 100,
      regime: f.regime,
      engineVersion,
      modelTrainedAt: f.modelTrainedAt,
      ...(f.analysis?.layers.length ? { layers: f.analysis.layers } : {}),
    });
    known.add(id);
    added++;
  }
  return added;
}

/** Close price at exactly `target` from any of the series (bar with close time == target). */
export function closeAt(target: number, series: ReadonlyArray<{ tfMs: number; bars: readonly Bar[] }>): number | null {
  for (const s of series) {
    const want = target - s.tfMs;
    // Bars are sorted; binary search by open time.
    let lo = 0;
    let hi = s.bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = (s.bars[mid] as Bar).t;
      if (t === want) return (s.bars[mid] as Bar).c;
      if (t < want) lo = mid + 1;
      else hi = mid - 1;
    }
  }
  return null;
}

export interface ResolveResult {
  resolved: number;
  expired: number;
  /** Pending records whose target passed but no price is available yet. */
  waiting: ForecastRecord[];
}

/**
 * Resolves pending forecasts whose target time has passed. `priceAt` returns the
 * close at the target (from bars already fetched this run) or null.
 */
export function resolvePending(file: ForecastsFile, priceAt: (asset: string, target: number) => number | null, now: number): ResolveResult {
  const still: ForecastRecord[] = [];
  const waiting: ForecastRecord[] = [];
  let resolved = 0;
  let expired = 0;
  for (const rec of file.pending) {
    if (rec.target + TF_MS["5m"] > now) {
      still.push(rec);
      continue;
    }
    const price = priceAt(rec.asset, rec.target);
    const key = seriesKey(rec.asset, rec.horizon);
    if (price === null) {
      if (now - rec.target > MAX_PENDING_AGE_MS) {
        rec.expired = true;
        statsFor(file, key).expired++;
        expired++;
        pushRecent(file, rec);
      } else {
        still.push(rec);
        waiting.push(rec);
      }
      continue;
    }
    const r = Math.log(price / rec.price);
    rec.outcome = { price, r, y: classify(r / rec.sigmaH), resolvedAt: now };
    const st = statsFor(file, key);
    addToAccum(st.all, rec);
    addToAccum((st.byRegime[rec.regime] ??= emptyAccum()), rec);
    addToAccum((st.byBasis[rec.basis] ??= emptyAccum()), rec);
    addToAccum(((st.byEngine ??= {})[rec.layers?.length ? "multi_source" : rec.basis] ??= emptyAccum()), rec);
    st.firstResolved ??= rec.target;
    st.lastResolved = Math.max(st.lastResolved ?? 0, rec.target);
    pushRecent(file, rec);
    resolved++;
  }
  file.pending = still;
  return { resolved, expired, waiting };
}

function pushRecent(file: ForecastsFile, rec: ForecastRecord): void {
  file.recent.push(rec);
  const key = seriesKey(rec.asset, rec.horizon);
  const same = file.recent.filter((r) => seriesKey(r.asset, r.horizon) === key);
  if (same.length > RECENT_PER_SERIES) {
    const drop = new Set(
      same
        .sort((a, b) => a.target - b.target)
        .slice(0, same.length - RECENT_PER_SERIES)
        .map((r) => r.id),
    );
    file.recent = file.recent.filter((r) => !drop.has(r.id));
  }
}

export interface AccumView {
  n: number;
  logLoss: number | null;
  logLossBase: number | null;
  brier: number | null;
  brierBase: number | null;
  accuracy: number | null;
  directionalAccuracy: number | null;
  directionalN: number;
  rangeCoverage: number | null;
  maePct: number | null;
  calibration: Array<{ from: number; n: number; predicted: number; observed: number }>;
}

export function viewAccum(a: Accum): AccumView {
  const d = a.n || Number.NaN;
  const v = (x: number) => (a.n ? x / d : null);
  return {
    n: a.n,
    logLoss: v(a.logLoss),
    logLossBase: v(a.logLossBase),
    brier: v(a.brier),
    brierBase: v(a.brierBase),
    accuracy: v(a.hits),
    directionalAccuracy: a.dirN ? a.dirHits / a.dirN : null,
    directionalN: a.dirN,
    rangeCoverage: v(a.covered),
    maePct: v(a.absErrPct),
    calibration: a.calib.flatMap(([n, ps, os], k) => (n ? [{ from: k / 10, n, predicted: ps / n, observed: os / n }] : [])),
  };
}

export const regimeKeys = REGIMES;

export function validateForecastsFile(raw: unknown): ForecastsFile {
  const f = raw as Partial<ForecastsFile> | null;
  if (!f || f.version !== 1 || !Array.isArray(f.pending) || !Array.isArray(f.recent) || typeof f.stats !== "object" || f.stats === null) {
    throw new Error("crypto-forecasts: invalid structure");
  }
  return f as ForecastsFile;
}
