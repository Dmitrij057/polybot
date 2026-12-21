import { useCallback, useMemo, useRef, useState } from "react";
import { applyOiHistory, fetchCandles, fetchDerivatives, fetchOiFile, fetchTickers, type OiFile } from "../live/api";
import { COINS, coinById, type Coin } from "../live/coins";
import { analyzeTf, type TfAnalysis } from "../live/indicators";
import { latestOnly, mapLimit, STALE } from "../live/latest";
import { scoreTf, type Direction, type TfSignal } from "../live/signal";
import { TFS, type Candle, type Derivatives, type Sourced, type Tf, type Ticker } from "../live/types";
import { usePolling } from "./usePolling";

const REFRESH_MS = 15_000;
const STRIP_REFRESH_MS = 60_000;
const OI_FILE_TTL_MS = 5 * 60_000;
const EMPTY_DIRS = new Map<string, Direction>();
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useTickers(): { tickers: Map<string, Ticker>; fetchedAt: number | null; source: string | null; error: string | null } {
  const [state, setState] = useState<{ tickers: Map<string, Ticker>; fetchedAt: number | null; source: string | null; error: string | null }>({ tickers: new Map(), fetchedAt: null, source: null, error: null });
  usePolling(
    async () => {
      try {
        const r = await fetchTickers();
        setState({ tickers: new Map(r.value.map((t) => [t.coin, t])), fetchedAt: r.fetchedAt, source: r.source, error: null });
      } catch (e) {
        setState((s) => ({ ...s, error: errText(e) }));
      }
    },
    REFRESH_MS,
    [],
  );
  return state;
}

/** Verdict of every coin on the selected timeframe for the dots of the coin list (no derivatives: one candle request per coin). */
export function useStripSignals(tf: Tf): Map<string, Direction> {
  const [state, setState] = useState<{ tf: Tf; dirs: Map<string, Direction> }>({ tf, dirs: new Map() });
  const guard = useRef(latestOnly());
  usePolling(
    async () => {
      const res = await guard.current(
        mapLimit(COINS, 4, async (c) => {
          const a = analyzeTf(tf, (await fetchCandles(c, tf, undefined, 120)).value);
          return a ? scoreTf(a, null).direction : null;
        }),
      );
      if (res === STALE) return;
      setState((prev) => {
        const next = new Map(prev.tf === tf ? prev.dirs : undefined);
        res.forEach((r, i) => {
          const id = (COINS[i] as Coin).id;
          if (r.status === "fulfilled" && r.value) next.set(id, r.value);
        });
        return { tf, dirs: next };
      });
    },
    STRIP_REFRESH_MS,
    [tf],
  );
  // Dots of another timeframe are not shown while the new ones load.
  return state.tf === tf ? state.dirs : EMPTY_DIRS;
}

export interface CoinView {
  coin: Coin;
  candles: Partial<Record<Tf, Sourced<Candle[]>>>;
  candleErrors: Partial<Record<Tf, string>>;
  analyses: Partial<Record<Tf, TfAnalysis>>;
  signals: Partial<Record<Tf, TfSignal>>;
  derivatives: Derivatives | null;
  loading: boolean;
}

interface Raw {
  coinId: string;
  candles: Partial<Record<Tf, Sourced<Candle[]>>>;
  candleErrors: Partial<Record<Tf, string>>;
  derivatives: Derivatives | null;
}

/** Everything about one coin, refreshed every 15 s. A late answer for a previously selected coin is dropped. */
export function useCoinView(coinId: string): CoinView & { refresh: () => void } {
  const coin = coinById(coinId) ?? (COINS[0] as Coin);
  const [raw, setRaw] = useState<Raw>({ coinId: coin.id, candles: {}, candleErrors: {}, derivatives: null });
  const guard = useRef(latestOnly());
  const oiCache = useRef<{ at: number; file: OiFile | null } | null>(null);

  const load = useCallback(async () => {
    const oiFile =
      oiCache.current && Date.now() - oiCache.current.at < OI_FILE_TTL_MS
        ? Promise.resolve(oiCache.current.file)
        : fetchOiFile().then((file) => ((oiCache.current = { at: Date.now(), file }), file));
    const round = Promise.all([Promise.allSettled(TFS.map((tf) => fetchCandles(coin, tf))), fetchDerivatives(coin), oiFile]);
    const res = await guard.current(round);
    if (res === STALE) return;
    const [candleRes, liveDeriv, file] = res;
    const derivatives = applyOiHistory(liveDeriv, file, coin.id, Date.now());
    setRaw((prev) => {
      const same = prev.coinId === coin.id;
      const candles: Raw["candles"] = same ? { ...prev.candles } : {};
      const candleErrors: Raw["candleErrors"] = {};
      candleRes.forEach((r, i) => {
        const tf = TFS[i] as Tf;
        if (r.status === "fulfilled") candles[tf] = r.value;
        else candleErrors[tf] = errText(r.reason);
      });
      return { coinId: coin.id, candles, candleErrors, derivatives };
    });
  }, [coin]);

  const { refresh } = usePolling(load, REFRESH_MS, [coin.id]);

  const view = useMemo(() => {
    const current = raw.coinId === coin.id ? raw : { coinId: coin.id, candles: {}, candleErrors: {}, derivatives: null };
    const analyses: CoinView["analyses"] = {};
    const signals: CoinView["signals"] = {};
    for (const tf of TFS) {
      const c = current.candles[tf];
      const a = c ? analyzeTf(tf, c.value) : null;
      if (!a) continue;
      analyses[tf] = a;
      signals[tf] = scoreTf(a, current.derivatives);
    }
    const hasAny = Object.keys(signals).length > 0;
    return {
      coin,
      candles: current.candles,
      candleErrors: current.candleErrors,
      analyses,
      signals,
      derivatives: current.derivatives,
      loading: !hasAny && Object.keys(current.candleErrors).length === 0,
    };
  }, [raw, coin]);

  return { ...view, refresh };
}
