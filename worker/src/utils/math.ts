export function clamp(value: number, min = 0, max = 1): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function round(value: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function sum(values: readonly number[]): number {
  let s = 0;
  for (const v of values) s += v;
  return s;
}

export function mean(values: readonly number[]): number | null {
  return values.length === 0 ? null : sum(values) / values.length;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const lo = sorted[mid - 1];
  const hi = sorted[mid];
  return lo === undefined || hi === undefined ? null : (lo + hi) / 2;
}

/** Wilson score lower bound for a binomial proportion (z = 1.96 → 95%). */
export function wilsonLowerBound(successes: number, total: number, z = 1.96): number {
  if (total <= 0) return 0;
  const p = successes / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const centre = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return Math.max(0, (centre - margin) / denom);
}

/**
 * Maps a positive quantity onto [0,1] on a log scale between `low` and `high`.
 * Values ≤ low → 0, ≥ high → 1. Used to dampen outliers (PnL, volume).
 */
export function logScale(value: number, low: number, high: number): number {
  if (!(value > low)) return 0;
  if (value >= high) return 1;
  return clamp(Math.log(value / low) / Math.log(high / low));
}

/** Linear map of value in [from, to] → [0,1] (supports inverted ranges). */
export function linearScale(value: number, from: number, to: number): number {
  if (from === to) return value >= to ? 1 : 0;
  return clamp((value - from) / (to - from));
}

export function winsorize(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
