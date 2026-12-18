import { motion } from "motion/react";
import { useId } from "react";
import { haptic } from "../services/telegram";

interface Props<T extends string> {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
  label: string;
  /** "scroll": horizontally scrolling pills (categories); "segmented": equal-width track (sort, period). */
  variant?: "scroll" | "segmented";
}

const SPRING = { type: "spring" as const, stiffness: 420, damping: 36 };

/** Radio group with a sliding active indicator (shared layoutId per instance). */
export function Chips<T extends string>({ options, value, onChange, label, variant = "scroll" }: Props<T>) {
  const id = useId();
  const segmented = variant === "segmented";
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={
        segmented
          ? "glass flex rounded-[14px] p-1"
          : "no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4 py-0.5"
      }
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            role="radio"
            aria-checked={active}
            onClick={() => {
              if (active) return;
              haptic("select");
              onChange(o.value);
            }}
            className={`relative shrink-0 whitespace-nowrap text-[13px] font-medium transition-colors duration-200 ${
              segmented ? "min-h-9 flex-1 rounded-[10px] px-2" : "min-h-9 rounded-full border border-line px-3.5"
            } ${active ? "text-ink" : "text-muted hover:text-ink"}`}
          >
            {active && (
              <motion.span
                layoutId={`${id}-pill`}
                transition={SPRING}
                className={`absolute inset-0 border border-line-strong bg-raised ${segmented ? "rounded-[10px]" : "rounded-full"}`}
                style={{ boxShadow: "inset 0 1px 0 rgba(110,231,183,0.12)" }}
              />
            )}
            <span className="relative">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}
