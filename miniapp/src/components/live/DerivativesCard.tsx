import { formatCompactUsd, formatPct } from "../../live/format";
import type { Derivatives } from "../../live/types";
import { liveRu as L } from "../../i18n/live-ru";
import { Row } from "./Row";

/** Funding per 8 h beyond which one side is overcrowded. */
const FUNDING_HIGH = 0.0005;
const FUNDING_LOW = -0.0003;

const fund = (v: number | null) => (v === null ? L.deriv.noData : `${(v * 100).toLocaleString("ru-RU", { minimumFractionDigits: 4, maximumFractionDigits: 4 })}%`);
const fundTone = (v: number | null) => (v === null ? "muted" : v >= FUNDING_HIGH ? "no" : v <= FUNDING_LOW ? "yes" : undefined);
const fundNote = (v: number | null) => (v === null ? undefined : v >= FUNDING_HIGH ? L.deriv.hot.long : v <= FUNDING_LOW ? L.deriv.hot.short : undefined);

function until(ts: number, now: number): string {
  const m = Math.max(0, Math.round((ts - now) / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} ч ${m % 60} мин` : `${m} мин`;
}

export function DerivativesCard({ d, now }: { d: Derivatives | null; now: number }) {
  return (
    <section className="glass rounded-[22px] p-4">
      <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{L.deriv.title}</h2>
      {!d ? (
        <div className="shimmer mt-3 h-40 rounded-[14px] bg-raised" />
      ) : (
        <>
          <dl className="mt-1">
            <Row label={L.deriv.funding} value={fund(d.funding8h)} tone={fundTone(d.funding8h)} note={[fundNote(d.funding8h), d.nextFundingTime ? L.deriv.next(until(d.nextFundingTime, now)) : null].filter(Boolean).join(", ") || undefined} />
            <Row label={L.deriv.hlFunding} value={fund(d.hlFunding8h)} tone={fundTone(d.hlFunding8h)} note={fundNote(d.hlFunding8h)} />
            <Row label={L.deriv.oi} value={d.oiUsd === null ? L.deriv.noData : formatCompactUsd(d.oiUsd)} tone={d.oiUsd === null ? "muted" : undefined} />
            <Row label={L.deriv.oi24} value={d.oiChange24hPct === null ? L.deriv.noData : formatPct(d.oiChange24hPct, 1)} tone={d.oiChange24hPct === null ? "muted" : undefined} note={d.oiChange24hPct === null ? L.deriv.oiMissing : undefined} />
            <Row label={L.deriv.ls} value={d.longShortRatio === null ? L.deriv.noData : d.longShortRatio.toLocaleString("ru-RU", { maximumFractionDigits: 2 })} note={d.longShortRatio === null || d.longShortAt === null ? L.deriv.lsMissing : `${L.deriv.lsV(d.longShortRatio)}, ${L.deriv.asOf(new Date(d.longShortAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }))}`} tone={d.longShortRatio === null ? "muted" : undefined} />
          </dl>
          {d.errors.length > 0 && <p className="mt-2 text-[11.5px] text-warn">{L.deriv.partial}: {d.errors.join("; ")}</p>}
        </>
      )}
    </section>
  );
}
