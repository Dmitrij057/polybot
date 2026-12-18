import { RefreshCw, Radar } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "../i18n";

export function Empty({ title, children, onRetry, icon }: { title: string; children?: ReactNode; onRetry?: () => void; icon?: ReactNode }) {
  return (
    <div className="glass rounded-[20px] px-6 py-9 text-center">
      <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-full border border-line-strong text-mint">{icon ?? <Radar size={20} aria-hidden />}</div>
      <p className="text-[16px] font-semibold">{title}</p>
      {children && <div className="mx-auto mt-1.5 max-w-sm text-[13px] leading-relaxed text-muted">{children}</div>}
      {onRetry && (
        <button
          onClick={onRetry}
          className="mt-5 inline-flex min-h-10 items-center gap-2 rounded-full border border-line-strong bg-raised px-4 text-[13px] font-medium"
        >
          <RefreshCw size={14} aria-hidden /> {t.common.reload}
        </button>
      )}
    </div>
  );
}

export function Skeleton({ rows = 4, height = "h-32" }: { rows?: number; height?: string }) {
  return (
    <div className="space-y-2.5" aria-busy="true" aria-label={t.common.loading}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`shimmer ${height} rounded-[20px] border border-line`} />
      ))}
    </div>
  );
}

export function Stat({ label, value, tone, hint, text }: { label: string; value: ReactNode; tone?: "yes" | "no" | "accent"; hint?: ReactNode; text?: boolean }) {
  const color = tone === "yes" ? "text-yes" : tone === "no" ? "text-no" : tone === "accent" ? "text-phosphor" : "text-ink";
  return (
    <div className="min-w-0">
      <div className="line-clamp-2 text-[11.5px] leading-[1.3] text-muted">{label}</div>
      <div className={`${text ? "" : "num"} mt-1 truncate text-[15px] font-semibold ${color}`}>{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

/** Thin horizontal bar for a real 0..1 value (component scores, win rate, completeness). */
export function Bar({ value, tone = "mint", delay = 0 }: { value: number | null; tone?: "mint" | "phosphor" | "yes" | "no"; delay?: number }) {
  const color = { mint: "bg-mint", phosphor: "bg-phosphor", yes: "bg-yes", no: "bg-no" }[tone];
  const w = value === null ? 0 : Math.max(0, Math.min(1, value)) * 100;
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-line">
      {value !== null && (
        <span
          className={`block h-full origin-left rounded-full ${color} transition-[width] duration-700 ease-out`}
          style={{ width: `${w}%`, transitionDelay: `${delay}ms` }}
        />
      )}
    </span>
  );
}

export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{children}</h2>
      {aside && <span className="num shrink-0 text-[12px] text-muted">{aside}</span>}
    </div>
  );
}
