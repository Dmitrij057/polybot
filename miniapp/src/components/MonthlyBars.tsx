import { t } from "../i18n";
import { usd } from "../utils/format";

/** Monthly realized PnL as diverging bars (green above zero, red below). */
export function MonthlyBars({ data }: { data: Array<{ month: string; pnl: number }> }) {
  if (data.length < 2) return <p className="text-sm text-muted">{t.wallet.monthlyEmpty}</p>;
  const max = Math.max(...data.map((d) => Math.abs(d.pnl)), 1);
  const w = 100 / data.length;
  return (
    <figure>
      <svg viewBox="0 0 100 60" preserveAspectRatio="none" className="h-32 w-full" role="img" aria-label={t.wallet.monthlyAria}>
        <line x1="0" x2="100" y1="30" y2="30" stroke="var(--c-line)" strokeWidth="0.4" />
        {data.map((d, i) => {
          const h = (Math.abs(d.pnl) / max) * 28;
          return (
            <rect
              key={d.month}
              x={i * w + w * 0.18}
              width={w * 0.64}
              y={d.pnl >= 0 ? 30 - h : 30}
              height={Math.max(h, 0.4)}
              fill={d.pnl >= 0 ? "var(--c-yes)" : "var(--c-no)"}
              rx="0.6"
            >
              <title>{`${d.month}: ${usd(d.pnl, true)}`}</title>
            </rect>
          );
        })}
      </svg>
      <figcaption className="mt-1 flex justify-between text-[11px] text-muted">
        <span>{data[0]?.month}</span>
        <span>{data[data.length - 1]?.month}</span>
      </figcaption>
    </figure>
  );
}
