import type { Candle, CandleInterval, DerivativesSnapshot, FundingPoint, OiPoint } from "../types.js";

/**
 * Pluggable data-source contracts. A new exchange only has to implement one of
 * these interfaces and be registered in `sources/index.ts`; the signal logic
 * never knows which venue the numbers came from (only the `source` tag).
 */
export interface CandleSource {
  readonly id: string;
  candles(asset: string, interval: CandleInterval, limit: number): Promise<Candle[]>;
}

export interface DerivativesSource {
  readonly id: string;
  snapshot(asset: string): Promise<DerivativesSnapshot>;
  /** Funding history since `sinceMs`, normalised to 8h. */
  fundingHistory(asset: string, sinceMs: number): Promise<FundingPoint[]>;
  /** 5-minute OI history. Venues without it return null (own snapshots are used instead). */
  openInterestHistory(asset: string, limit: number): Promise<OiPoint[] | null>;
}

/**
 * Per-run circuit breaker: after the first failure a source is skipped for the
 * rest of the run, so a geo-blocked or down venue costs one request, not dozens.
 */
export class SourceHealth {
  private readonly failed = new Map<string, string>();
  private readonly ok = new Set<string>();

  isDown(id: string): boolean {
    return this.failed.has(id);
  }
  markOk(id: string): void {
    this.ok.add(id);
  }
  markFailed(id: string, error: string): void {
    if (!this.failed.has(id)) this.failed.set(id, error);
  }
  report(): Record<string, { ok: boolean; error: string | null }> {
    const out: Record<string, { ok: boolean; error: string | null }> = {};
    for (const id of this.ok) out[id] = { ok: true, error: null };
    for (const [id, error] of this.failed) out[id] = { ok: false, error };
    return out;
  }
}

/**
 * Tries sources in order; returns the first success with the id that served it.
 * Errors of every tried source are collected; null when all failed.
 */
export async function firstAvailable<S extends { id: string }, T>(
  sources: readonly S[],
  health: SourceHealth,
  call: (s: S) => Promise<T>,
  errors: string[],
  label: string,
): Promise<{ value: T; source: string } | null> {
  for (const s of sources) {
    if (health.isDown(s.id)) continue;
    try {
      const value = await call(s);
      health.markOk(s.id);
      return { value, source: s.id };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      health.markFailed(s.id, msg);
      errors.push(`${label} via ${s.id}: ${msg.slice(0, 160)}`);
    }
  }
  return null;
}
