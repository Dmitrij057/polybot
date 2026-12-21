import { useCallback, useMemo, useRef, useState } from "react";
import { applyOiHistory, fetchCandles, fetchDataFile, fetchDerivatives, fetchOiFile, fetchTickers, type OiFile } from "../live/api";
import { WINDOW, type StatsFile, type ToolReport } from "../live/backtest";
import { ACCEPTED_TOOLS, HIGHER_TF, readTools, toWeekly, type ToolReading } from "../live/tools";
import { COINS, coinById, type Coin } from "../live/coins";
import { analyzeTf, closedOnly, type TfAnalysis } from "../live/indicators";
import { latestOnly, mapLimit, STALE } from "../live/latest";
import { scoreTf, type Direction, type TfSignal } from "../live/signal";
import { TFS, type Candle, type Derivatives, type Sourced, type Tf, type Ticker } from "../live/types";
import { usePolling } from "./usePolling";

const REFRESH_MS = 15_000;
const STRIP_REFRESH_MS = 60_000;
const OI_FILE_TTL_MS = 5 * 60_000;
const STATS_TTL_MS = 60 * 60_000;
const BTC_ID = "BTC";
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
  /** Signal without derivatives: the one the backtest measured, used to look up its statistics. */
  techSignals: Partial<Record<Tf, TfSignal>>;
  tools: Partial<Record<Tf, ToolReading[]>>;
  derivatives: Derivatives | null;
  stats: StatsFile | null;
  toolReport: ToolReport | null;
  loading: boolean;
}

interface DataFiles {
  at: number;
  stats: StatsFile | null;
  report: ToolReport | null;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const loadDataFiles = async (): Promise<DataFiles> => {
  const [stats, report] = await Promise.all([
    fetchDataFile<StatsFile>("signal-stats.json", (x) => isObj(x) && isObj(x.pooled) && isObj(x.coins) && isObj(x.horizons), STATS_TTL_MS),
    fetchDataFile<ToolReport>("tool-report.json", (x) => isObj(x) && Array.isArray(x.results), STATS_TTL_MS),
  ]);
  return { at: Date.now(), stats, report };
};

interface Raw {
  coinId: string;
  candles: Partial<Record<Tf, Sourced<Candle[]>>>;
  candleErrors: Partial<Record<Tf, string>>;
  btc: Partial<Record<Tf, Candle[]>>;
  derivatives: Derivatives | null;
}

/** Everything about one coin, refreshed every 15 s. A late answer for a previously selected coin is dropped. */
export function useCoinView(coinId: string): CoinView & { refresh: () => void } {
  const coin = coinById(coinId) ?? (COINS[0] as Coin);
  const [raw, setRaw] = useState<Raw>({ coinId: coin.id, candles: {}, candleErrors: {}, btc: {}, derivatives: null });
  const [files, setFiles] = useState<DataFiles | null>(null);
  const guard = useRef(latestOnly());
  const oiCache = useRef<{ at: number; file: OiFile | null } | null>(null);
  const filesAt = useRef(0);

  const load = useCallback(async () => {
    const oiFile =
      oiCache.current && Date.now() - oiCache.current.at < OI_FILE_TTL_MS
        ? Promise.resolve(oiCache.current.file)
        : fetchOiFile().then((file) => ((oiCache.current = { at: Date.now(), file }), file));
    if (Date.now() - filesAt.current >= STATS_TTL_MS) {
      filesAt.current = Date.now();
      void loadDataFiles().then((next) => {
        // A failed load keeps what we had and retries in 5 minutes instead of an hour.
        if (!next.stats || !next.report) filesAt.current = Date.now() - STATS_TTL_MS + 5 * 60_000;
        setFiles((prev) => ({ at: next.at, stats: next.stats ?? prev?.stats ?? null, report: next.report ?? prev?.report ?? null }));
      });
    }
    const btcCoin = coin.id === BTC_ID ? null : coinById(BTC_ID);
    // 1d: 500 candles so the weekly higher timeframe has the 60 weeks its trend needs.
    const limitOf = (tf: Tf) => (tf === "1d" ? 500 : 300);
    const round = Promise.all([
      Promise.allSettled(TFS.map((tf) => fetchCandles(coin, tf, undefined, limitOf(tf)))),
      fetchDerivatives(coin),
      oiFile,
      btcCoin ? Promise.allSettled(TFS.map((tf) => fetchCandles(btcCoin, tf, undefined, 150))) : Promise.resolve(null),
    ]);
    const res = await guard.current(round);
    if (res === STALE) return;
    const [candleRes, liveDeriv, file, btcRes] = res;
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
      const btc: Raw["btc"] = {};
      btcRes?.forEach((r, i) => {
        if (r.status === "fulfilled") btc[TFS[i] as Tf] = r.value.value;
      });
      return { coinId: coin.id, candles, candleErrors, btc, derivatives };
    });
  }, [coin]);

  const { refresh } = usePolling(load, REFRESH_MS, [coin.id]);

  const view = useMemo(() => {
    const current: Raw = raw.coinId === coin.id ? raw : { coinId: coin.id, candles: {}, candleErrors: {}, btc: {}, derivatives: null };
    const analyses: CoinView["analyses"] = {};
    const signals: CoinView["signals"] = {};
    const techSignals: CoinView["techSignals"] = {};
    const tools: CoinView["tools"] = {};
    const isBtc = coin.id === BTC_ID;
    for (const tf of TFS) {
      const c = current.candles[tf];
      // The same 120 closed candles the backtest scored, so the shown statistic matches the signal.
      const win = c ? closedOnly(c.value).slice(-WINDOW) : null;
      const a = win ? analyzeTf(tf, win) : null;
      if (!a || !win) continue;
      analyses[tf] = a;
      const h = HIGHER_TF[tf];
      const higherAll = h === "1w" ? (current.candles["1d"] ? toWeekly(current.candles["1d"].value) : null) : (current.candles[h]?.value ?? null);
      const btcAll = isBtc ? (current.candles[tf]?.value ?? null) : (current.btc[tf] ?? null);
      const higher = higherAll ? closedOnly(higherAll).slice(-WINDOW) : null;
      const btc = btcAll ? closedOnly(btcAll).slice(-WINDOW) : null;
      const readings = readTools({ tf, candles: win, higher, btc, isBtc });
      tools[tf] = readings;
      const arg = { readings, accepted: ACCEPTED_TOOLS[tf] ?? [] };
      signals[tf] = scoreTf(a, current.derivatives, arg);
      techSignals[tf] = scoreTf(a, null, arg);
    }
    const hasAny = Object.keys(signals).length > 0;
    return {
      coin,
      candles: current.candles,
      candleErrors: current.candleErrors,
      analyses,
      signals,
      techSignals,
      tools,
      derivatives: current.derivatives,
      stats: files?.stats ?? null,
      toolReport: files?.report ?? null,
      loading: !hasAny && Object.keys(current.candleErrors).length === 0,
    };
  }, [raw, coin, files]);

  return { ...view, refresh };
}
