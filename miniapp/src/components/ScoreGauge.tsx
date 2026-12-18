import { t } from "../i18n";

interface Props {
  score: number;
  size?: "sm" | "lg" | "xl";
  label?: string;
}

/**
 * Ten-segment phosphor gauge: the signature element of the app.
 * ≥80 lights in Matrix Emerald with a soft glow, ≥65 in mint, lower in sage.
 */
export function ScoreGauge({ score, size = "sm", label }: Props) {
  const filled = Math.max(0, Math.min(10, Math.round(score / 10)));
  const hot = score >= 80;
  const tone = hot ? "gauge-lit-hot" : score >= 65 ? "bg-mint" : "bg-muted";
  const h = size === "xl" ? "h-9" : size === "lg" ? "h-6" : "h-4";
  const seg = size === "xl" ? "w-[7px]" : size === "lg" ? "w-[5px]" : "w-[4px]";
  const text = size === "xl" ? "text-[44px]" : size === "lg" ? "text-[26px]" : "text-[17px]";
  return (
    <div
      className="flex items-end gap-2"
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(score)}
      aria-label={label ?? t.common.score}
    >
      <span className={`num font-semibold leading-[0.8] ${text} ${hot ? "text-phosphor text-glow" : "text-ink"}`}>{Math.round(score)}</span>
      <div className={`flex items-end gap-[2px] ${h}`} aria-hidden>
        {Array.from({ length: 10 }, (_, i) => (
          <span
            key={i}
            className={`gauge-seg ${seg} rounded-[1.5px] ${i < filled ? tone : "bg-line-strong"}`}
            style={{ height: `${40 + i * 6.6}%`, animationDelay: `${i * 30}ms` }}
          />
        ))}
      </div>
    </div>
  );
}
