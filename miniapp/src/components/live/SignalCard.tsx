import { motion } from "motion/react";
import type { headline as headlineFn, Direction, TfSignal } from "../../live/signal";
import type { Tf } from "../../live/types";
import { liveRu as L } from "../../i18n/live-ru";

const TONE: Record<Direction, string> = { LONG: "text-yes", SHORT: "text-no", NEUTRAL: "text-ink" };
const BG: Record<Direction, string> = { LONG: "bg-yes", SHORT: "bg-no", NEUTRAL: "bg-muted" };

interface Props {
  head: ReturnType<typeof headlineFn> | null;
  signals: Partial<Record<Tf, TfSignal>>;
}

/** The verdict: direction in big type and a −100…+100 scale from short to long. */
export function SignalCard({ head, signals }: Props) {
  if (!head) {
    return (
      <section className="glass rounded-[22px] p-4">
        <h2 className="text-[13px] text-muted">{L.signal.title}</h2>
        <p className="mt-2 text-[14px] text-muted">{L.signal.unavailable}</p>
      </section>
    );
  }
  const pos = (head.score + 100) / 2; // 0…100 %
  return (
    <section className="glass rounded-[22px] p-4" aria-live="polite">
      <h2 className="text-[13px] text-muted">{L.signal.title}</h2>
      <p className={`mt-1 text-[40px] font-semibold leading-none tracking-[-0.04em] ${TONE[head.direction]}`}>{L.signal.direction[head.direction]}</p>
      <p className="mt-1.5 text-[13px] text-muted">{L.signal.strength(head.strength, head.grade)}</p>

      <div className="mt-4" aria-hidden>
        <div className="relative h-2 rounded-full bg-gradient-to-r from-no/50 via-line to-yes/50">
          <div className="absolute inset-y-[-3px] left-1/2 w-px bg-line-strong" />
          <motion.div
            className={`absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg ${BG[head.direction]}`}
            initial={false}
            animate={{ left: `${pos}%` }}
            transition={{ type: "spring", stiffness: 200, damping: 26 }}
          />
        </div>
        <div className="mt-1.5 flex justify-between text-[11.5px] text-muted">
          <span>{L.signal.scaleShort}</span>
          <span>{L.signal.scaleLong}</span>
        </div>
      </div>

      <ul className="mt-4 space-y-2">
        {head.topReasons.length === 0 ? (
          <li className="text-[13.5px] text-muted">{L.signal.noReasons}</li>
        ) : (
          head.topReasons.map((r) => (
            <li key={r.key} className="flex gap-2.5 text-[13.5px] leading-snug">
              <span className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${r.vote > 0 ? "bg-yes" : "bg-no"}`} aria-hidden />
              <span>{L.reason(r)}</span>
            </li>
          ))
        )}
      </ul>

      <div className="mt-4 grid grid-cols-4 gap-1.5 border-t border-line pt-3">
        {(["15m", "1h", "4h", "1d"] as const).map((tf) => {
          const s = signals[tf];
          return (
            <div key={tf} className="text-center">
              <div className="text-[11.5px] text-muted">{L.tf[tf]}</div>
              <div className={`mt-0.5 text-[13px] font-semibold ${s ? TONE[s.direction] : "text-muted"}`}>{s ? L.signal.direction[s.direction] : "—"}</div>
              <div className="num text-[11.5px] text-muted">{s ? (s.score > 0 ? `+${s.score}` : s.score) : ""}</div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-[11.5px] leading-relaxed text-muted">{L.signal.hint}</p>
    </section>
  );
}
