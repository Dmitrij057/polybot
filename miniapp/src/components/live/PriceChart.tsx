import { useMemo } from "react";
import { Chips } from "../Chips";
import { ema, type TfAnalysis } from "../../live/indicators";
import { formatPrice } from "../../live/format";
import { TFS, type Candle, type Sourced, type Tf } from "../../live/types";
import { liveRu as L } from "../../i18n/live-ru";

const W = 360;
const H = 210;
const PAD_R = 58;
const SHOWN = 80;
const TF_OPTIONS = TFS.map((value) => ({ value, label: L.tf[value] }));

interface Props {
  tf: Tf;
  onTf: (tf: Tf) => void;
  candles: Sourced<Candle[]> | undefined;
  analysis: TfAnalysis | undefined;
  error: string | undefined;
}

/** Candles of the chosen timeframe with EMA20/EMA50 and the nearest support/resistance. */
export function PriceChart({ tf, onTf, candles, analysis, error }: Props) {
  const geo = useMemo(() => {
    const all = candles?.value ?? [];
    if (all.length < 2) return null;
    const closes = all.map((c) => c.c);
    const e20 = ema(closes, 20).slice(-SHOWN);
    const e50 = ema(closes, 50).slice(-SHOWN);
    const c = all.slice(-SHOWN);
    let lo = Math.min(...c.map((x) => x.l));
    let hi = Math.max(...c.map((x) => x.h));
    const pad = (hi - lo) * 0.06 || hi * 0.001;
    lo -= pad;
    hi += pad;
    const plotW = W - PAD_R;
    const step = plotW / c.length;
    const x = (i: number) => i * step + step / 2;
    const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
    const line = (vals: number[]) =>
      vals
        .map((v, i) => (Number.isFinite(v) ? `${x(i).toFixed(1)},${y(v).toFixed(1)}` : null))
        .filter(Boolean)
        .join(" ");
    const inRange = (v: number | null | undefined): v is number => v !== null && v !== undefined && v > lo && v < hi;
    return { c, x, y, step, plotW, e20: line(e20), e50: line(e50), last: (c.at(-1) as Candle).c, lo, hi, inRange };
  }, [candles]);

  return (
    <section className="glass space-y-3 rounded-[22px] p-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{L.chart.title}</h2>
        <span className="flex items-center gap-3 text-[11.5px] text-muted">
          <span className="flex items-center gap-1">
            <span className="h-0.5 w-3 rounded bg-mint" aria-hidden />
            EMA20
          </span>
          <span className="flex items-center gap-1">
            <span className="h-0.5 w-3 rounded bg-warn" aria-hidden />
            EMA50
          </span>
        </span>
      </div>
      <Chips label={L.tfLabel} options={TF_OPTIONS} value={tf} onChange={onTf} variant="segmented" />
      {error && !candles ? (
        <p className="text-[13px] text-no">{L.chart.error(error)}</p>
      ) : !geo ? (
        <div className="shimmer h-[210px] rounded-[14px] bg-raised" />
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={`${L.chart.title}, ${L.tf[tf]}`}>
          {geo.c.map((k, i) => {
            const upC = k.c >= k.o;
            const cls = upC ? "fill-yes stroke-yes" : "fill-no stroke-no";
            const bw = Math.max(1, geo.step * 0.62);
            const top = geo.y(Math.max(k.o, k.c));
            const bh = Math.max(0.8, Math.abs(geo.y(k.o) - geo.y(k.c)));
            return (
              <g key={k.t} className={cls} opacity={k.closed ? 0.9 : 0.55}>
                <line x1={geo.x(i)} x2={geo.x(i)} y1={geo.y(k.h)} y2={geo.y(k.l)} strokeWidth={1} />
                <rect x={geo.x(i) - bw / 2} y={top} width={bw} height={bh} strokeWidth={0} />
              </g>
            );
          })}
          <polyline points={geo.e20} fill="none" className="stroke-mint" strokeWidth={1.3} />
          <polyline points={geo.e50} fill="none" className="stroke-warn" strokeWidth={1.3} />
          {[
            { v: analysis?.support, label: L.chart.support, cls: "stroke-yes fill-yes" },
            { v: analysis?.resistance, label: L.chart.resistance, cls: "stroke-no fill-no" },
          ].map(({ v, label, cls }) =>
            geo.inRange(v) ? (
              <g key={label} className={cls}>
                <line x1={0} x2={geo.plotW} y1={geo.y(v)} y2={geo.y(v)} strokeDasharray="3 4" strokeWidth={1} opacity={0.7} />
                <text x={4} y={geo.y(v) - 4} fontSize={9.5} strokeWidth={0} opacity={0.9}>
                  {label}
                </text>
              </g>
            ) : null,
          )}
          <line x1={0} x2={geo.plotW} y1={geo.y(geo.last)} y2={geo.y(geo.last)} className="stroke-ink" strokeWidth={0.6} opacity={0.35} />
          <rect x={geo.plotW + 3} y={geo.y(geo.last) - 9} width={PAD_R - 4} height={18} rx={5} className="fill-ink" />
          <text x={geo.plotW + 3 + (PAD_R - 4) / 2} y={geo.y(geo.last) + 3.5} fontSize={10} textAnchor="middle" className="num fill-bg" fontWeight={600}>
            {formatPrice(geo.last)}
          </text>
          <text x={W - 2} y={10} fontSize={9.5} textAnchor="end" className="num fill-muted">
            {formatPrice(geo.hi)}
          </text>
          <text x={W - 2} y={H - 3} fontSize={9.5} textAnchor="end" className="num fill-muted">
            {formatPrice(geo.lo)}
          </text>
        </svg>
      )}
    </section>
  );
}
