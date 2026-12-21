import type { ReactNode } from "react";

export type Tone = "yes" | "no" | "warn" | "muted" | undefined;
const TONE: Record<string, string> = { yes: "text-yes", no: "text-no", warn: "text-warn", muted: "text-muted" };

/** One "label — value (note)" line of a data list. */
export function Row({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: Tone }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line py-2.5 last:border-b-0">
      <dt className="text-[13.5px] text-muted">{label}</dt>
      <dd className="text-right">
        <span className={`num text-[14px] font-medium ${tone ? TONE[tone] : ""}`}>{value}</span>
        {note && <span className="block text-[11.5px] text-muted">{note}</span>}
      </dd>
    </div>
  );
}
