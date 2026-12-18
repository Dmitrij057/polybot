import { motion } from "motion/react";
import { useMemo, useState } from "react";
import { t } from "../i18n";
import { usd } from "../utils/format";
import { Chips } from "./Chips";

type Mode = "monthly" | "cumulative";
const W = 300;
const H = 120;
const PAD = 6;

/** Realized PnL by month (diverging bars) or cumulated over time (area line). Real monthly data only. */
export function PnlChart({ data }: { data: Array<{ month: string; pnl: number }> }) {
  const [mode, setMode] = useState<Mode>("cumulative");
  const cumulative = useMemo(() => {
    let acc = 0;
    return data.map((d) => (acc += d.pnl));
  }, [data]);

  if (data.length < 2) return <p className="text-[13px] text-muted">{t.wallet.monthlyEmpty}</p>;

  const total = cumulative[cumulative.length - 1] ?? 0;
  let body;
  if (mode === "monthly") {
    const max = Math.max(...data.map((d) => Math.abs(d.pnl)), 1);
    const bw = W / data.length;
    const mid = H / 2;
    body = (
      <>
        <line x1="0" x2={W} y1={mid} y2={mid} stroke="var(--c-line-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {data.map((d, i) => {
          const h = (Math.abs(d.pnl) / max) * (mid - PAD);
          return (
            <motion.rect
              key={d.month}
              x={i * bw + bw * 0.2}
              width={bw * 0.6}
              y={d.pnl >= 0 ? mid - h : mid}
              height={Math.max(h, 1)}
              rx="1.5"
              fill={d.pnl >= 0 ? "var(--c-yes)" : "var(--c-no)"}
              initial={{ scaleY: 0 }}
              animate={{ scaleY: 1 }}
              style={{ transformOrigin: `0px ${mid}px`, transformBox: "view-box" }}
              transition={{ type: "spring", stiffness: 220, damping: 26, delay: i * 0.02 }}
            >
              <title>{`${d.month}: ${usd(d.pnl, true)}`}</title>
            </motion.rect>
          );
        })}
      </>
    );
  } else {
    const min = Math.min(0, ...cumulative);
    const max = Math.max(0, ...cumulative);
    const span = max - min || 1;
    const x = (i: number) => (i / (cumulative.length - 1)) * W;
    const y = (v: number) => PAD + (1 - (v - min) / span) * (H - PAD * 2);
    const line = cumulative.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const area = `${line} L${W},${y(min)} L0,${y(min)} Z`;
    const stroke = total >= 0 ? "var(--c-phosphor)" : "var(--c-no)";
    body = (
      <>
        <defs>
          <linearGradient id="pnl-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--c-line-strong)" strokeDasharray="3 4" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        <motion.path d={area} fill="url(#pnl-fill)" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.3 }} />
        <motion.path
          d={line}
          fill="none"
          stroke={stroke}
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1] }}
        />
      </>
    );
  }

  return (
    <figure className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <span className={`num text-[22px] font-semibold tracking-[-0.02em] ${total >= 0 ? "text-yes" : "text-no"}`}>{usd(total, true)}</span>
        <div className="w-48">
          <Chips
            label={t.wallet.monthlyTitle}
            variant="segmented"
            value={mode}
            onChange={setMode}
            options={[
              { value: "cumulative", label: t.wallet.chartCumulative },
              { value: "monthly", label: t.wallet.chartMonthly },
            ]}
          />
        </div>
      </div>
      <svg key={mode} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-36 w-full overflow-visible" role="img" aria-label={t.wallet.monthlyAria}>
        {body}
      </svg>
      <figcaption className="num flex justify-between text-[11px] text-muted">
        <span>{data[0]?.month}</span>
        <span>{data[data.length - 1]?.month}</span>
      </figcaption>
    </figure>
  );
}
