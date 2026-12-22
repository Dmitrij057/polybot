import type { Bucket, BySide, Side, StatsFile, Verdict } from "./backtest";
import { isModelTf, setupOf, type TfSignal } from "./signal";
import type { Tf } from "./types";

export interface CoinRecord {
  n: number;
  hit: number;
  base: number;
}
export interface StatLine {
  /** Signals of the same direction, all coins together. */
  bucket: Bucket;
  verdict: Verdict;
  /** Every such signal of this coin, both directions. */
  coin: CoinRecord | null;
  /** Horizon label from the file: 4h, 24h. */
  horizon: string;
  dir: Side;
}

/** Cases of one coin needed to overrule what all coins together show. */
const COIN_MIN_N = 100;

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const validBucket = (b: unknown): b is Bucket => {
  const x = b as Partial<Bucket> | null;
  return !!x && num(x.n) && num(x.hit) && num(x.base) && num(x.avgMovePct) && (x.verdict === "edge" || x.verdict === "none" || x.verdict === "few");
};

function recordOf(m: BySide | undefined): CoinRecord | null {
  const bs = Object.values(m ?? {}).filter(validBucket);
  const n = bs.reduce((s, b) => s + b.n, 0);
  if (!n) return null;
  return { n, hit: bs.reduce((s, b) => s + b.hit * b.n, 0) / n, base: bs.reduce((s, b) => s + b.base * b.n, 0) / n };
}

/**
 * Historical accuracy of a signal like this one; null when there is nothing to compare (out of position, no data, statistics of another model).
 * One model serves all coins, so they are judged together; a coin where it demonstrably did not work overrules that.
 */
export function statFor(file: StatsFile | null, coinId: string, tf: Tf, signal: TfSignal | undefined, modelId: string): StatLine | null {
  if (!file || !signal || signal.direction === "NEUTRAL" || !isModelTf(tf) || file.model !== modelId) return null;
  const dir = signal.direction;
  const setup = setupOf(tf);
  const bucket = file.pooled?.[setup]?.[dir];
  const horizon = file.horizons?.[setup];
  if (!validBucket(bucket) || !horizon) return null;
  const coin = recordOf(file.coins?.[coinId]?.[setup]);
  const failed = coin !== null && coin.n >= COIN_MIN_N && coin.hit <= coin.base;
  return { bucket, verdict: failed ? "none" : bucket.verdict, coin, horizon, dir };
}

export function verdictsByTf(file: StatsFile | null, coinId: string, signals: Partial<Record<Tf, TfSignal>>, modelId: string): Partial<Record<Tf, Verdict>> {
  const out: Partial<Record<Tf, Verdict>> = {};
  for (const [tf, s] of Object.entries(signals) as Array<[Tf, TfSignal]>) {
    const st = statFor(file, coinId, tf, s, modelId);
    if (st) out[tf] = st.verdict;
  }
  return out;
}
