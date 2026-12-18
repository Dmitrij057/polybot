import { t } from "../i18n";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";

export function Empty({ title, children, onRetry }: { title: string; children?: ReactNode; onRetry?: () => void }) {
  return (
    <div className="rounded-xl border border-dashed border-line px-5 py-8 text-center">
      <p className="font-semibold">{title}</p>
      {children && <div className="mx-auto mt-1.5 max-w-sm text-sm text-muted">{children}</div>}
      {onRetry && (
        <button onClick={onRetry} className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-surface px-3 py-1.5 text-sm font-medium">
          <RefreshCw size={14} aria-hidden /> {t.common.reload}
        </button>
      )}
    </div>
  );
}

export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy="true" aria-label={t.common.loading}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-28 animate-pulse rounded-xl bg-surface motion-reduce:animate-none" />
      ))}
    </div>
  );
}

export function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: "yes" | "no" | "accent" }) {
  const color = tone === "yes" ? "text-yes" : tone === "no" ? "text-no" : tone === "accent" ? "text-accent" : "text-ink";
  return (
    <div>
      <div className="text-[12px] text-muted">{label}</div>
      <div className={`num text-[15px] font-semibold ${color}`}>{value}</div>
    </div>
  );
}
