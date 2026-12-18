/**
 * Point-in-time series. Every observation carries two times:
 *  - `t`: the moment the value describes (snapshot time / end of its period);
 *  - `a`: the earliest moment the value could have been known to the forecaster
 *         (exchange publication, archive upload, statistical release).
 * Lookups are always "as of" a forecast origin and only see points with a ≤ origin,
 * so historical features use exactly what was available at the time and the same
 * code computes live features. Missing data stays missing (null), never zero.
 */

export interface PitPoint {
  t: number;
  a: number;
  v: number;
}

export interface PitSeries {
  /** Stable id, e.g. "binance-um:BTCUSDT:oi". */
  id: string;
  /** Human-readable source (venue, instrument, dataset). */
  source: string;
  /** Points sorted by availability time `a` (ties by t). */
  points: PitPoint[];
}

export function makeSeries(id: string, source: string, points: PitPoint[]): PitSeries {
  const clean = points.filter((p) => Number.isFinite(p.v) && Number.isFinite(p.t) && Number.isFinite(p.a) && p.a >= p.t);
  clean.sort((x, y) => x.a - y.a || x.t - y.t);
  // Deduplicate by t, keeping the first-available copy (later re-publications are ignored).
  const seen = new Set<number>();
  const out: PitPoint[] = [];
  for (const p of clean) {
    if (seen.has(p.t)) continue;
    seen.add(p.t);
    out.push(p);
  }
  return { id, source, points: out };
}

/** Index of the last point with a ≤ time, or -1. */
export function lastAvailableIndex(s: PitSeries, time: number): number {
  const pts = s.points;
  let lo = 0;
  let hi = pts.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((pts[mid] as PitPoint).a <= time) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/**
 * Latest value known at `time` whose own timestamp is not older than `maxAgeMs`
 * (stale values count as missing).
 */
export function asOf(s: PitSeries, time: number, maxAgeMs: number): PitPoint | null {
  const i = lastAvailableIndex(s, time);
  if (i < 0) return null;
  // With out-of-order publication the newest *observation* among available points can sit a bit earlier.
  let best = s.points[i] as PitPoint;
  for (let k = i - 1; k >= Math.max(0, i - 8); k--) {
    const p = s.points[k] as PitPoint;
    if (p.t > best.t) best = p;
  }
  return time - best.t <= maxAgeMs ? best : null;
}

/** Value at observation time ≤ `t0` (closest), among points available by `time`. */
export function asOfAt(s: PitSeries, time: number, t0: number, toleranceMs: number): PitPoint | null {
  const i = lastAvailableIndex(s, time);
  if (i < 0) return null;
  // Points are sorted by availability; for one source availability is monotone in t, so search backwards.
  for (let k = i; k >= 0; k--) {
    const p = s.points[k] as PitPoint;
    if (p.t <= t0) return t0 - p.t <= toleranceMs ? p : null;
  }
  return null;
}

/** Points with observation time in (from, to], available by `time`. */
export function windowValues(s: PitSeries, time: number, from: number, to: number): number[] {
  const i = lastAvailableIndex(s, time);
  const out: number[] = [];
  for (let k = i; k >= 0; k--) {
    const p = s.points[k] as PitPoint;
    if (p.t <= from) break;
    if (p.t <= to) out.push(p.v);
  }
  return out;
}

export const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

export function std(xs: readonly number[]): number | null {
  const m = mean(xs);
  if (m === null || xs.length < 2) return null;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

/** First and last observation times (for the history-depth report). */
export function coverage(s: PitSeries): { from: number | null; to: number | null; n: number } {
  if (s.points.length === 0) return { from: null, to: null, n: 0 };
  let from = Infinity;
  let to = -Infinity;
  for (const p of s.points) {
    from = Math.min(from, p.t);
    to = Math.max(to, p.t);
  }
  return { from, to, n: s.points.length };
}

/**
 * Derived series: each point is replaced by f(window) where window holds the values
 * of points with observation time in (t − windowMs, t] (sorted by t). Within one
 * source availability is monotone in t, so the derived value is available at the
 * same moment as the point itself. Points without enough history are dropped.
 */
export function rolling(s: PitSeries, id: string, windowMs: number, minPoints: number, f: (cur: PitPoint, window: readonly number[]) => number | null): PitSeries {
  const byT = [...s.points].sort((x, y) => x.t - y.t);
  const out: PitPoint[] = [];
  let lo = 0;
  for (let i = 0; i < byT.length; i++) {
    const p = byT[i] as PitPoint;
    while ((byT[lo] as PitPoint).t <= p.t - windowMs) lo++;
    if (i - lo + 1 < minPoints) continue;
    const w: number[] = [];
    for (let k = lo; k <= i; k++) w.push((byT[k] as PitPoint).v);
    const v = f(p, w);
    if (v !== null && Number.isFinite(v)) out.push({ t: p.t, a: p.a, v });
  }
  return makeSeries(id, s.source, out);
}

/** Rolling z-score of the latest value against the window (fast O(n) running sums). */
export function rollingZ(s: PitSeries, id: string, windowMs: number, minPoints: number): PitSeries {
  const byT = [...s.points].sort((x, y) => x.t - y.t);
  const out: PitPoint[] = [];
  let lo = 0;
  let sum = 0;
  let sum2 = 0;
  for (let i = 0; i < byT.length; i++) {
    const p = byT[i] as PitPoint;
    sum += p.v;
    sum2 += p.v * p.v;
    while ((byT[lo] as PitPoint).t <= p.t - windowMs) {
      sum -= (byT[lo] as PitPoint).v;
      sum2 -= (byT[lo] as PitPoint).v ** 2;
      lo++;
    }
    const n = i - lo + 1;
    if (n < minPoints) continue;
    const m = sum / n;
    const sd = Math.sqrt(Math.max(sum2 / n - m * m, 0));
    if (sd <= 1e-12) continue;
    out.push({ t: p.t, a: p.a, v: (p.v - m) / sd });
  }
  return makeSeries(id, s.source, out);
}

/** Point-wise change against the value `lagMs` earlier (by observation time): f(cur, prev). */
export function changeOver(s: PitSeries, id: string, lagMs: number, toleranceMs: number, f: (cur: number, prev: number) => number): PitSeries {
  const byT = [...s.points].sort((x, y) => x.t - y.t);
  const out: PitPoint[] = [];
  let j = 0;
  for (const p of byT) {
    const target = p.t - lagMs;
    while (j + 1 < byT.length && (byT[j + 1] as PitPoint).t <= target) j++;
    const q = byT[j] as PitPoint;
    if (q.t > target || target - q.t > toleranceMs) continue;
    const v = f(p.v, q.v);
    if (Number.isFinite(v)) out.push({ t: p.t, a: Math.max(p.a, q.a), v });
  }
  return makeSeries(id, s.source, out);
}
