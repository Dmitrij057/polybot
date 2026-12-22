import { COINS, type Coin } from "./coins";
import { marketFactors, WINDOW, type FactorReading } from "./factors";
import { mapLimit } from "./latest";
import { MODEL, scoreFactors, versionAt, type TfSignal } from "./signal";
import { TF_MS, type Candle, type Tf } from "./types";

/** Factor readings of all coins at one closed candle. */
export interface MarketFrame {
  tf: Tf;
  /** Open time of that candle. */
  t: number;
  loadedAt: number;
  factors: Map<string, FactorReading[]>;
}

/** Closed window plus the candle still open. */
export const FRAME_CANDLES = WINDOW + 1;

const RETRY_MS = 60_000;

/** Readings change only when a candle closes, so a full frame lives until the next one has; one with coins missing is retried in a minute. */
export const isStale = (f: MarketFrame | undefined, tf: Tf, nowMs: number): boolean =>
  !f || nowMs >= f.t + 2 * TF_MS[tf] || (f.factors.size < COINS.length && nowMs >= f.loadedAt + RETRY_MS);

/** One request per coin; coins that fail are left out, null when too few answered to compare them. */
export async function loadFrame(tf: Tf, fetchOne: (coin: Coin) => Promise<Candle[]>): Promise<MarketFrame | null> {
  const res = await mapLimit(COINS, 5, fetchOne);
  const windows = new Map<string, Candle[]>();
  res.forEach((r, i) => {
    if (r.status === "fulfilled") windows.set((COINS[i] as Coin).id, r.value);
  });
  const factors = marketFactors(windows);
  if (!factors.size) return null;
  const t = Math.max(...[...factors.keys()].map((id) => windows.get(id)?.filter((c) => c.closed).at(-1)?.t ?? 0));
  return { tf, t, loadedAt: Date.now(), factors };
}

/** Frames after a load attempt. A failed one keeps the last frame, but not past a whole missed candle: an outdated signal is worse than none. */
export function withFrame<F extends Partial<Record<Tf, MarketFrame>>>(frames: F, tf: Tf, next: MarketFrame | null, nowMs: number): F {
  if (next) return { ...frames, [tf]: next };
  const f = frames[tf];
  if (!f || nowMs < f.t + 3 * TF_MS[tf]) return frames;
  const { [tf]: _expired, ...rest } = frames;
  return rest as F;
}

/** Signals of every coin in the frame. */
export function frameSignals(f: MarketFrame): Map<string, TfSignal> {
  const v = versionAt(f.tf, f.t + TF_MS[f.tf], MODEL);
  return new Map(v ? [...f.factors].map(([id, r]) => [id, scoreFactors(f.tf, r, v)]) : []);
}
