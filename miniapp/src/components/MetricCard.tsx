import type { ReactNode } from "react";
import { GlassCard } from "./GlassCard";

interface Props {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  children?: ReactNode;
  className?: string;
  index?: number;
}

/** Bento tile: label, one mono figure, an optional real-data visual underneath. */
export function MetricCard({ label, value, hint, icon, children, className = "", index = 0 }: Props) {
  return (
    <GlassCard
      className={`flex min-w-0 flex-col p-4 ${className}`}
      initial={{ opacity: 0, y: 14, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 240, damping: 28, delay: 0.08 + index * 0.05 }}
    >
      <div className="flex items-center justify-between gap-2 text-[12px] text-muted">
        <span className="truncate">{label}</span>
        {icon && <span className="shrink-0 text-mint/80">{icon}</span>}
      </div>
      <div className="num mt-2 text-[26px] font-semibold leading-none tracking-[-0.03em]">{value}</div>
      {hint && <div className="mt-1.5 text-[12px] leading-snug text-muted">{hint}</div>}
      {children && <div className="mt-auto pt-3">{children}</div>}
    </GlassCard>
  );
}
