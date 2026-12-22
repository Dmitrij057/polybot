import { useCallback, useMemo, useRef, useState } from "react";
import { applyOiHistory, fetchCandles, fetchDataFile, fetchDerivatives, fetchOiFile, fetchTickers, type OiFile } from "../live/api";
import type { StatsFile } from "../live/backtest";
import type { JournalFile } from "../live/journal";
import { COINS, coinById, type Coin } from "../live/coins";
import { WINDOW } from "../live/factors";
import { analyzeTf, closedOnly, type TfAnalysis } from "../live/indicators";
import { latestOnly, STALE } from "../live/latest";
import { FRAME_CANDLES, isStale, loadFrame, signalsOf, withFrame, type MarketFrame, type SignalsByTf } from "../live/market";
import { MODEL_TFS, noSignal, type ModelTf } from "../live/signal";
import { TFS, type Candle, type Derivatives, type Sourced, type Tf, type Ticker } from "../live/types";
import { usePolling } from "./usePolling";

const REFRESH_MS = 15_000;
const OI_FILE_TTL_MS = 5 * 60_000;
const STATS_TTL_MS = 60 * 60_000;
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

/** Signals of all coins on every timeframe. The market is reloaded only when a new candle has closed, the selected timeframe first. */
export function useSignals(tf: Tf): SignalsByTf {
  const [frames, setFrames] = useState<Partial<Record<ModelTf, MarketFrame>>>({});
  const latest = useRef(frames);
  latest.current = frames;
  usePolling(
    async () => {
      const order = [...MODEL_TFS].sort((a, b) => Number(b === tf) - Number(a === tf));
      for (const v of order) {
        if (!isStale(latest.current[v], v, Date.now())) continue;
        const next = await loadFrame(v, async (c) => (await fetchCandles(c, v, undefined, FRAME_CANDLES)).value);
        setFrames((prev) => withFrame(prev, v, next, Date.now()));
      }
    },
    REFRESH_MS,
    [],
  );
  return useMemo(() => ({ ...signalsOf(frames), "1d": new Map(COINS.map((c) => [c.id, noSignal("1d")])) }), [frames]);
}

export interface CoinView {
  coin: Coin;
  candles: Partial<Record<Tf, Sourced<Candle[]>>>;
  candleErrors: Partial<Record<Tf, string>>;
  analyses: Partial<Record<Tf, TfAnalysis>>;
  derivatives: Derivatives | null;
  stats: StatsFile | null;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const loadStats = () => fetchDataFile<StatsFile>("signal-stats.json", (x) => isObj(x) && isObj(x.pooled) && isObj(x.coins) && isObj(x.horizons), STATS_TTL_MS);

const JOURNAL_TTL_MS = 5 * 60_000;

/** Signals given since the journal began and how they ended; null until loaded. */
export function useJournal(): JournalFile | null {
  const [file, setFile] = useState<JournalFile | null>(null);
  usePolling(
    async () => {
      const next = await fetchDataFile<JournalFile>("signal-journal.json", (x) => isObj(x) && isObj(x.totals) && Array.isArray(x.open) && Array.isArray(x.last), JOURNAL_TTL_MS);
      if (next) setFile(next);
    },
    JOURNAL_TTL_MS,
    [],
  );
  return file;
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
  const [stats, setStats] = useState<StatsFile | null>(null);
  const guard = useRef(latestOnly());
  const oiCache = useRef<{ at: number; file: OiFile | null } | null>(null);
  const statsAt = useRef(0);

  const load = useCallback(async () => {
    const oiFile =
      oiCache.current && Date.now() - oiCache.current.at < OI_FILE_TTL_MS
        ? Promise.resolve(oiCache.current.file)
        : fetchOiFile().then((file) => ((oiCache.current = { at: Date.now(), file }), file));
    if (Date.now() - statsAt.current >= STATS_TTL_MS) {
      statsAt.current = Date.now();
      void loadStats().then((next) => {
        // A failed load keeps what we had and retries in 5 minutes instead of an hour.
        if (next) setStats(next);
        else statsAt.current = Date.now() - STATS_TTL_MS + 5 * 60_000;
      });
    }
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
    const current: Raw = raw.coinId === coin.id ? raw : { coinId: coin.id, candles: {}, candleErrors: {}, derivatives: null };
    const analyses: CoinView["analyses"] = {};
    for (const tf of TFS) {
      const c = current.candles[tf];
      const a = c ? analyzeTf(tf, closedOnly(c.value).slice(-WINDOW)) : null;
      if (a) analyses[tf] = a;
    }
    return { coin, candles: current.candles, candleErrors: current.candleErrors, analyses, derivatives: current.derivatives, stats };
  }, [raw, coin, stats]);

  return { ...view, refresh };
}
