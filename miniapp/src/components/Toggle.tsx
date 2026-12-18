import { motion } from "motion/react";
import type { ReactNode } from "react";
import { haptic } from "../services/telegram";

/** Accessible switch with a spring knob. */
export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4">
      <span className="min-w-0 text-[14px]">
        {label}
        {hint && <span className="mt-0.5 block text-[12px] leading-snug text-muted">{hint}</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="peer sr-only"
        checked={checked}
        onChange={(e) => {
          haptic("select");
          onChange(e.target.checked);
        }}
      />
      <span
        aria-hidden
        className={`relative flex h-7 w-12 shrink-0 items-center rounded-full border p-0.5 transition-colors duration-200 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent ${
          checked ? "justify-end border-phosphor/50 bg-phosphor/20" : "justify-start border-line-strong bg-raised"
        }`}
      >
        <motion.span
          layout
          transition={{ type: "spring", stiffness: 500, damping: 34 }}
          className={`block h-[22px] w-[22px] rounded-full ${checked ? "bg-phosphor shadow-[0_0_10px_var(--c-glow)]" : "bg-muted"}`}
        />
      </span>
    </label>
  );
}

/** Styled range with an emerald fill up to the current value. */
export function Range({ label, value, display, min, max, step, onChange }: { label: string; value: number; display: string; min: number; max: number; step: number; onChange: (v: number) => void }) {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-3 text-[14px]">
        <span>{label}</span>
        <span className="num text-[14px] font-semibold text-mint">{display}</span>
      </span>
      <input
        type="range"
        className="range mt-1.5"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ["--fill" as string]: `${fill}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}
