import { t } from "../../i18n";
import type { Probs } from "../../types/crypto-forecast";

const pctTxt = (x: number) => `${Math.round(x * 100)}%`;

/** Three-segment probability bar: down (red) · flat (grey) · up (green). */
export function ProbBar({ p, size = "sm" }: { p: Probs; size?: "sm" | "lg" }) {
  const [d, f, u] = p;
  const h = size === "lg" ? "h-3" : "h-2";
  return (
    <div className="min-w-0">
      <div className={`flex ${h} w-full overflow-hidden rounded-full bg-line`} role="img" aria-label={`${t.crypto.forecast.outcome.down} ${pctTxt(d)}, ${t.crypto.forecast.outcome.flat} ${pctTxt(f)}, ${t.crypto.forecast.outcome.up} ${pctTxt(u)}`}>
        <span className="h-full bg-no/80" style={{ width: `${d * 100}%` }} />
        <span className="h-full bg-muted/35" style={{ width: `${f * 100}%` }} />
        <span className="h-full bg-yes/80" style={{ width: `${u * 100}%` }} />
      </div>
      {size === "lg" && (
        <div className="num mt-2 grid grid-cols-3 text-[12.5px]">
          <span className="text-no">
            {t.crypto.forecast.outcome.down} <b className="font-semibold">{pctTxt(d)}</b>
          </span>
          <span className="text-center text-muted">
            {t.crypto.forecast.outcome.flat} <b className="font-semibold text-ink">{pctTxt(f)}</b>
          </span>
          <span className="text-right text-yes">
            {t.crypto.forecast.outcome.up} <b className="font-semibold">{pctTxt(u)}</b>
          </span>
        </div>
      )}
    </div>
  );
}

/** Compact "↑ 34%" label of the most likely outcome. */
export function TopOutcome({ p }: { p: Probs }) {
  const k = p[0] >= p[1] && p[0] >= p[2] ? 0 : p[2] >= p[1] ? 2 : 1;
  const tone = k === 0 ? "text-no" : k === 2 ? "text-yes" : "text-muted";
  return (
    <span className={`num whitespace-nowrap text-[12.5px] font-semibold ${tone}`}>
      {t.crypto.forecast.outcomeShort[k]} {pctTxt(p[k] as number)}
    </span>
  );
}

export function BasisTag({ basis }: { basis: "model" | "baseline" }) {
  const tone = basis === "model" ? "border-phosphor/35 bg-phosphor/[0.08] text-phosphor" : "border-line-strong text-muted";
  return (
    <span title={t.crypto.forecast.basisHint[basis]} className={`inline-flex shrink-0 rounded-full border px-1.5 py-px text-[10.5px] font-medium ${tone}`}>
      {t.crypto.forecast.basis[basis]}
    </span>
  );
}
