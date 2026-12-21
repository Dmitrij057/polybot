import type { TfAnalysis } from "../../live/indicators";
import { formatPct, formatPrice } from "../../live/format";
import type { Tf } from "../../live/types";
import { liveRu as L } from "../../i18n/live-ru";
import { Row } from "./Row";

const dist = (level: number, price: number) => formatPct(((level - price) / price) * 100);

export function IndicatorsCard({ tf, a }: { tf: Tf; a: TfAnalysis | undefined }) {
  return (
    <section className="glass rounded-[22px] p-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{L.ind.title}</h2>
        <span className="text-[12px] text-muted">{L.tf[tf]}</span>
      </div>
      {!a ? (
        <p className="mt-2 text-[13px] text-muted">{L.signal.unavailable}</p>
      ) : (
        <dl className="mt-1">
          <Row label={L.ind.trend} value={L.ind.trendV[a.trend]} tone={a.trend === "up" ? "yes" : a.trend === "down" ? "no" : undefined} />
          <Row label={L.ind.rsi} value={a.rsi.toLocaleString("ru-RU", { maximumFractionDigits: 0 })} note={L.ind.rsiV(a.rsi)} tone={a.rsi >= 70 ? "no" : a.rsi <= 30 ? "yes" : undefined} />
          <Row label={L.ind.macd} value={L.ind.macdV(a.macdHist, a.macdHistPrev)} tone={a.macdHist > 0 ? "yes" : a.macdHist < 0 ? "no" : undefined} />
          <Row label={L.ind.atr} value={L.ind.atrV(formatPct(a.atrPct, 2, false))} />
          <Row label={L.ind.vol} value={a.volRatio === null ? "—" : `×${a.volRatio.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}`} tone={a.volRatio !== null && a.volRatio >= 1.5 ? "warn" : undefined} />
          <Row label={L.ind.bb} value={L.ind.bbV(a.bbPos)} />
          <Row label={L.ind.support} value={a.support === null ? L.ind.none : formatPrice(a.support)} note={a.support === null ? undefined : L.ind.away(dist(a.support, a.last))} tone={a.support === null ? "muted" : undefined} />
          <Row label={L.ind.resistance} value={a.resistance === null ? L.ind.none : formatPrice(a.resistance)} note={a.resistance === null ? undefined : L.ind.away(dist(a.resistance, a.last))} tone={a.resistance === null ? "muted" : undefined} />
        </dl>
      )}
    </section>
  );
}
