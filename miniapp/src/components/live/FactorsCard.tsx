import { FACTOR_KEYS } from "../../live/factors";
import { isModelTf, type TfSignal } from "../../live/signal";
import type { Tf } from "../../live/types";
import { liveRu as L } from "../../i18n/live-ru";

/** Points that fill half of the bar. */
const FULL = 40;

/** Every indicator behind the signal: what it reads now and how far it moves the chance of growth. */
export function FactorsCard({ tf, signal }: { tf: Tf; signal: TfSignal | undefined }) {
  if (!isModelTf(tf)) return null;
  return (
    <section className="glass rounded-[22px] p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{L.factor.title}</h2>
        <span className="shrink-0 text-[12px] text-muted">{L.factor.unit}</span>
      </div>
      {!signal ? (
        <p className="mt-2 text-[13px] text-muted">{L.signal.unavailable}</p>
      ) : (
        <ul className="mt-1">
          {FACTOR_KEYS.map((key) => {
            const r = signal.reasons.find((x) => x.key === key);
            if (!r) return null;
            const width = Math.min(50, (Math.abs(r.points) / FULL) * 50);
            return (
              <li key={key} className="border-b border-line py-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[14px] font-medium">{L.factor.name[key]}</span>
                  <span className={`num shrink-0 text-[13px] font-medium ${r.points > 0 ? "text-yes" : r.points < 0 ? "text-no" : "text-muted"}`}>{L.factor.effect(r.points)}</span>
                </div>
                <p className="mt-0.5 text-[12.5px] leading-snug text-muted">{L.factor.fact(key, r.value)}</p>
                <div className="relative mt-1.5 h-1 rounded-full bg-line" aria-hidden>
                  <div className={`absolute inset-y-0 rounded-full ${r.points > 0 ? "bg-yes" : "bg-no"}`} style={r.points > 0 ? { left: "50%", width: `${width}%` } : { right: "50%", width: `${width}%` }} />
                </div>
              </li>
            );
          })}
          {signal.other && <li className="border-b border-line py-2.5 text-[13px] leading-snug">{L.other(signal.other)}</li>}
        </ul>
      )}
      <p className="mt-2.5 text-[11.5px] leading-snug text-muted">{L.factor.note}</p>
    </section>
  );
}
