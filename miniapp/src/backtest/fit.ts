import { FACTOR_KEYS, type FactorKey } from "../live/factors";
import type { ModelVersion } from "../live/signal";

/** One coin at one moment: factor readings and whether the price was higher at the end of the horizon. */
export interface Row {
  /** Moment of the decision, ms. */
  t: number;
  x: number[];
  up: boolean;
}

/** Below this many rows the weights would be noise. */
const MIN_ROWS = 1000;

/** Ridge regression of ±1 (up/down) on the factors, kept as running sums so history never has to fit in memory. */
export class Ridge {
  n = 0;
  private readonly k: number;
  private readonly xx: Float64Array;
  private readonly xy: Float64Array;

  constructor(readonly factors: number) {
    this.k = factors + 1;
    this.xx = new Float64Array(this.k * this.k);
    this.xy = new Float64Array(this.k);
  }

  add(x: readonly number[], up: boolean): void {
    const v = [...x, 1];
    const y = up ? 1 : -1;
    for (let i = 0; i < this.k; i++) {
      this.xy[i] = (this.xy[i] as number) + (v[i] as number) * y;
      for (let j = 0; j < this.k; j++) this.xx[i * this.k + j] = (this.xx[i * this.k + j] as number) + (v[i] as number) * (v[j] as number);
    }
    this.n++;
  }

  /** `lambda` is per row, so the shrinkage does not fade as history grows; the bias is not shrunk. */
  solve(lambda: number): { bias: number; w: number[] } {
    const k = this.k;
    const a = Array.from({ length: k }, (_, i) => [...this.xx.slice(i * k, (i + 1) * k), this.xy[i] as number]);
    for (let i = 0; i < k - 1; i++) (a[i] as number[])[i] = ((a[i] as number[])[i] as number) + lambda * this.n;
    for (let i = 0; i < k; i++) {
      const pivot = a.slice(i).reduce((best, row, j) => (Math.abs(row[i] as number) > Math.abs((a[best] as number[])[i] as number) ? i + j : best), i);
      [a[i], a[pivot]] = [a[pivot] as number[], a[i] as number[]];
      const head = a[i] as number[];
      for (let r = 0; r < k; r++) {
        if (r === i) continue;
        const row = a[r] as number[];
        const f = (row[i] as number) / (head[i] as number);
        for (let c = i; c <= k; c++) row[c] = (row[c] as number) - f * (head[c] as number);
      }
    }
    const s = a.map((row, i) => (row[k] as number) / (row[i] as number));
    return { bias: s[k - 1] as number, w: s.slice(0, -1) };
  }
}

/** Weights for each start date, fitted only on rows whose outcome (t + horizon) was known before it. */
export function walkForward(rows: Iterable<Row>, starts: readonly number[], horizonMs: number, lambda: number): ModelVersion[] {
  const sorted = [...rows].sort((a, b) => a.t - b.t);
  const fit = new Ridge(FACTOR_KEYS.length);
  const out: ModelVersion[] = [];
  let i = 0;
  for (const from of [...starts].sort((a, b) => a - b)) {
    for (; i < sorted.length && (sorted[i] as Row).t + horizonMs < from; i++) fit.add((sorted[i] as Row).x, (sorted[i] as Row).up);
    if (fit.n < MIN_ROWS) continue;
    const { bias, w } = fit.solve(lambda);
    out.push({ from, bias, w: Object.fromEntries(FACTOR_KEYS.map((k, j) => [k, w[j]])) as Record<FactorKey, number> });
  }
  return out;
}
