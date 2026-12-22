import { marketFactors, WINDOW, type FactorReading } from "./factors";
import { scoreSetup, SETUPS, type ModelFile, type ModelTf, type SetupId, type TfSignal } from "./signal";
import { TF_MS, type Candle } from "./types";

/** Recorded market of one timeframe. A moment sees only the candles that had ended by then. */
export interface Tape {
  /** Start of the first candle and end of the last one, over all coins. */
  start: number;
  end: number;
  /** Factors of every coin with a full window at that moment. */
  readings(at: number): Map<string, FactorReading[]>;
  /** Close of the candle that ended exactly then. */
  closeAt(coin: string, at: number): number | undefined;
  /** Close of the last candle that had ended by then. */
  closeBy(coin: string, at: number): number | undefined;
  /** Return from `at` to `at + horizonMs`; null when a candle in between is missing. */
  forward(coin: string, at: number, horizonMs: number): number | null;
}
export type Tapes = Partial<Record<ModelTf, Tape>>;

export function tape(tf: ModelTf, series: ReadonlyMap<string, readonly Candle[]>): Tape {
  const ms = TF_MS[tf];
  const closed = new Map([...series].map(([id, c]) => [id, c.filter((x) => x.closed)] as const).filter(([, c]) => c.length));
  const index = new Map([...closed].map(([id, c]) => [id, new Map(c.map((x, i) => [x.t + ms, i]))]));
  const closeAt = (coin: string, at: number) => closed.get(coin)?.[index.get(coin)?.get(at) ?? -1]?.c;
  return {
    start: Math.min(...[...closed.values()].map((c) => (c[0] as Candle).t)),
    end: Math.max(...[...closed.values()].map((c) => (c.at(-1) as Candle).t + ms)),
    readings(at) {
      const end = Math.floor(at / ms) * ms;
      const windows = new Map<string, Candle[]>();
      for (const [id, c] of closed) {
        const i = index.get(id)?.get(end);
        // A gap would silently stretch the window: leave the coin out.
        if (i === undefined || i < WINDOW - 1 || (c[i - WINDOW + 1] as Candle).t !== end - WINDOW * ms) continue;
        windows.set(id, c.slice(i - WINDOW + 1, i + 1));
      }
      return marketFactors(windows);
    },
    closeAt,
    closeBy: (coin, at) => closeAt(coin, at) ?? closed.get(coin)?.filter((c) => c.t + ms <= at).at(-1)?.c,
    forward(coin, at, horizonMs) {
      const i = index.get(coin)?.get(at);
      const j = index.get(coin)?.get(at + horizonMs);
      const c = closed.get(coin);
      if (!c || i === undefined || j === undefined || j - i !== horizonMs / ms) return null;
      return (c[j] as Candle).c / (c[i] as Candle).c - 1;
    },
  };
}

export function groupBy<T, K>(xs: readonly T[], key: (x: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const x of xs) {
    const k = key(x);
    const own = out.get(k);
    if (own) own.push(x);
    else out.set(k, [x]);
  }
  return out;
}

/** Signals of all coins as the app would have shown them at `at`. */
export function signalsAt(id: SetupId, tapes: Tapes, at: number, model: ModelFile): Map<string, TfSignal> {
  const { tfs } = SETUPS[id];
  const base = tfs[0] as ModelTf;
  const readings = tfs.map((tf) => [tf, tapes[tf]?.readings(at)] as const);
  const out = new Map<string, TfSignal>();
  for (const coin of readings[0]?.[1]?.keys() ?? []) {
    const s = scoreSetup(id, Object.fromEntries(readings.map(([tf, r]) => [tf, r?.get(coin)])), at, model)?.[base];
    if (s) out.set(coin, s);
  }
  return out;
}
