import { t } from "../i18n";

interface Props {
  score: number;
  size?: "sm" | "lg";
  label?: string;
}

/**
 * Ten-segment gauge: the signature element of the app. Segments light up in
 * amber for very strong scores (≥80), in ink for strong (≥65), muted otherwise.
 */
export function ScoreGauge({ score, size = "sm", label }: Props) {
  const filled = Math.max(0, Math.min(10, Math.round(score / 10)));
  const tone = score >= 80 ? "bg-accent" : score >= 65 ? "bg-ink" : "bg-muted";
  const h = size === "lg" ? "h-5" : "h-3.5";
  return (
    <div className="flex items-end gap-2" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(score)} aria-label={label ?? t.common.score}>
      <span className={`num font-semibold leading-none ${size === "lg" ? "text-2xl" : "text-base"} ${score >= 80 ? "text-accent" : "text-ink"}`}>
        {Math.round(score)}
      </span>
      <div className={`flex items-end gap-[2px] ${h}`} aria-hidden>
        {Array.from({ length: 10 }, (_, i) => (
          <span
            key={i}
            className={`gauge-seg w-[5px] rounded-[1px] ${i < filled ? tone : "bg-line"}`}
            style={{ height: `${45 + i * 6}%`, animationDelay: `${i * 28}ms` }}
          />
        ))}
      </div>
    </div>
  );
}
