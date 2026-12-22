import { RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { DerivativesCard } from "../components/live/DerivativesCard";
import { FactorsCard } from "../components/live/FactorsCard";
import { ForecastCard } from "../components/live/ForecastCard";
import { IndicatorsCard } from "../components/live/IndicatorsCard";
import { isKnownCoin, Pickers } from "../components/live/Pickers";
import { JournalCard } from "../components/live/JournalCard";
import { PriceChart } from "../components/live/PriceChart";
import { SignalCard } from "../components/live/SignalCard";
import { useCoinView, useJournal, useSignals, type useTickers } from "../hooks/useLiveMarket";
import { useNow } from "../hooks/usePolling";
import { liveRu as L } from "../i18n/live-ru";
import { formatAge, formatPct, formatPrice } from "../live/format";
import { MODEL, type Direction, type TfSignal } from "../live/signal";
import { statFor, verdictsByTf } from "../live/stats";
import { TFS, type Tf } from "../live/types";
import { haptic } from "../services/telegram";
import type { ForecastFile } from "../types/crypto-forecast";

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, v: string) => {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* storage unavailable: selection is not remembered */
  }
};

interface Props {
  tickers: ReturnType<typeof useTickers>;
  forecast: ForecastFile | null;
}

/** Live crypto terminal: pick a coin on top, everything about it below. Data comes straight from the exchanges. */
export function LiveCryptoScreen({ tickers, forecast }: Props) {
  const [coinId, setCoinId] = useState(() => {
    const saved = read("live.coin");
    return isKnownCoin(saved) ? saved : "BTC";
  });
  const [tf, setTf] = useState<Tf>(() => {
    const saved = read("live.tf") as Tf | null;
    return saved && TFS.includes(saved) ? saved : "1h";
  });
  const byTf = useSignals(tf);
  const dirs = useMemo(() => new Map<string, Direction>([...(byTf[tf] ?? [])].map(([id, s]) => [id, s.direction])), [byTf, tf]);
  const signals = useMemo(() => Object.fromEntries(TFS.flatMap((v) => (byTf[v]?.has(coinId) ? [[v, byTf[v].get(coinId)]] : []))) as Partial<Record<Tf, TfSignal>>, [byTf, coinId]);
  const view = useCoinView(coinId);
  const journal = useJournal();
  const now = useNow(1000);

  const ticker = tickers.tickers.get(coinId);
  const lastCandle = view.candles["15m"]?.value.at(-1);
  const price = ticker?.price ?? lastCandle?.c ?? null;
  const updatedAt = ticker ? tickers.fetchedAt : (view.candles["15m"]?.fetchedAt ?? null);
  const source = ticker ? tickers.source : (view.candles["15m"]?.source ?? null);

  return (
    <div className="space-y-3.5">
      <Pickers
        coinId={coinId}
        onCoin={(id) => {
          setCoinId(id);
          write("live.coin", id);
        }}
        tf={tf}
        onTf={(v) => {
          setTf(v);
          write("live.tf", v);
        }}
        tickers={tickers.tickers}
        dirs={dirs}
      />
      {tickers.error && tickers.tickers.size === 0 && <p className="rounded-[14px] border border-no/40 p-3 text-[13px] text-no">{L.noTickers}</p>}

      <header className="flex items-end justify-between gap-3 px-1 pt-1">
        <div className="min-w-0">
          <h1 className="sr-only">
            {coinId} {L.names[coinId]}
          </h1>
          <p className="num mt-0.5 text-[34px] font-semibold leading-none tracking-[-0.03em]">{formatPrice(price)}</p>
          <p className="mt-1.5 text-[12px] text-muted">
            {ticker && <span className={`num mr-2 font-medium ${ticker.change24hPct >= 0 ? "text-yes" : "text-no"}`}>{formatPct(ticker.change24hPct)} за 24 ч</span>}
            {updatedAt && source ? L.updated(formatAge(updatedAt, now), L.source[source] ?? source) : L.loading}
          </p>
        </div>
        <button
          onClick={() => {
            haptic();
            view.refresh();
          }}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-phosphor"
          aria-label={L.refresh}
        >
          <RefreshCw size={17} aria-hidden />
        </button>
      </header>

      <SignalCard
        tf={tf}
        onTf={(v) => {
          setTf(v);
          write("live.tf", v);
        }}
        coinId={coinId}
        signals={signals}
        stat={statFor(view.stats, coinId, tf, signals[tf], MODEL.id)}
        verdicts={verdictsByTf(view.stats, coinId, signals, MODEL.id)}
      />
      <FactorsCard tf={tf} signal={signals[tf]} />
      <JournalCard file={journal} coinId={coinId} tf={tf} />
      <PriceChart
        tf={tf}
        candles={view.candles[tf]}
        analysis={view.analyses[tf]}
        error={view.candleErrors[tf]}
      />
      <IndicatorsCard tf={tf} a={view.analyses[tf]} />
      <DerivativesCard d={view.derivatives} now={now} />
      <ForecastCard file={forecast} coin={coinId} now={now} />
      <p className="px-1 pb-2 text-[11.5px] leading-relaxed text-muted">{L.disclaimer}</p>
    </div>
  );
}
