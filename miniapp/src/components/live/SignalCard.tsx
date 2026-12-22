import { motion } from "motion/react";
import type { Verdict } from "../../live/backtest";
import { chance, isModelTf, setupOf, SETUPS, topReasons, type Direction, type TfSignal } from "../../live/signal";
import type { StatLine } from "../../live/stats";
import { TFS, type Tf } from "../../live/types";
import { haptic } from "../../services/telegram";
import { liveRu as L } from "../../i18n/live-ru";

const TONE: Record<Direction, string> = { LONG: "text-yes", SHORT: "text-no", NEUTRAL: "text-ink" };
const BG: Record<Direction, string> = { LONG: "bg-yes", SHORT: "bg-no", NEUTRAL: "bg-muted" };

interface Props {
  coinId: string;
  tf: Tf;
  onTf: (tf: Tf) => void;
  signals: Partial<Record<Tf, TfSignal>>;
  /** Historical accuracy of the selected tf's signal (null: none to show). */
  stat: StatLine | null;
  verdicts: Partial<Record<Tf, Verdict>>;
}

/** Verdict of the selected timeframe: long, short or out of position in big type, its chance, its record and the reasons behind it. */
export function SignalCard({ coinId, tf, onTf, signals, stat, verdicts }: Props) {
  const head = signals[tf];
  const noEdge = stat?.verdict === "none";
  const fee = stat && !noEdge ? L.stat.fee(stat.bucket.avgMovePct, stat.horizon) : null;
  const reasons = head ? topReasons(head) : [];
  const pos = head ? (head.score + 100) / 2 : 50; // 0…100 %
  return (
    <section className="glass rounded-[22px] p-4" aria-live="polite">
      <h2 className="text-[13px] text-muted">{L.signal.titleFor(tf)}</h2>
      {!head ? (
        <p className="mt-2 text-[14px] text-muted">{L.signal.unavailable}</p>
      ) : (
        <>
      <p className={`mt-1 font-semibold leading-none tracking-[-0.04em] ${noEdge ? "text-[34px] text-ink" : `text-[40px] ${TONE[head.direction]}`}`}>{noEdge ? L.stat.noEdge : L.signal.direction[head.direction]}</p>
      <p className="mt-1.5 text-[13px] text-muted">{isModelTf(tf) ? L.signal.chance(chance(head), head.direction, SETUPS[setupOf(tf)].label) : L.signal.noModel}</p>
      {stat && (
        <p className={`mt-2 text-[13px] leading-snug ${stat.verdict === "edge" ? "text-ink" : "text-muted"}`}>
          {stat.verdict === "edge" ? L.stat.edge(stat, coinId) : stat.verdict === "none" ? L.stat.none(stat, coinId) : L.stat.few}
        </p>
      )}
      {fee && <p className="mt-1 text-[12px] leading-snug text-muted">{fee}</p>}

      {isModelTf(tf) && (
        <>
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
        {reasons.length === 0 && !head.other ? (
          <li className="text-[13.5px] text-muted">{L.signal.noReasons}</li>
        ) : (
          reasons.map((r) => (
            <li key={r.key} className="flex gap-2.5 text-[13.5px] leading-snug">
              <span className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${r.points > 0 ? "bg-yes" : "bg-no"}`} aria-hidden />
              <span>{L.reason(r)}</span>
            </li>
          ))
        )}
        {head.other && (
          <li className="flex gap-2.5 text-[13.5px] leading-snug">
            <span className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${head.other.points > 0 ? "bg-yes" : "bg-no"}`} aria-hidden />
            <span>{L.other(head.other)}</span>
          </li>
        )}
      </ul>
        </>
      )}
        </>
      )}

      <div className="mt-4 grid grid-cols-4 gap-1.5 border-t border-line pt-3" role="radiogroup" aria-label={L.tfLabel}>
        {TFS.map((v) => {
          const s = signals[v];
          const active = v === tf;
          const cellNoEdge = verdicts[v] === "none" && s && s.direction !== "NEUTRAL";
          return (
            <button
              key={v}
              role="radio"
              aria-checked={active}
              onClick={() => {
                if (active) return;
                haptic("select");
                onTf(v);
              }}
              className={`min-w-0 rounded-[12px] border px-0.5 py-1.5 text-center transition-colors focus-visible:outline-2 focus-visible:outline-phosphor ${active ? "border-line-strong bg-raised" : "border-transparent hover:bg-raised"}`}
            >
              <div className={`text-[11.5px] ${active ? "text-ink" : "text-muted"}`}>{L.tf[v]}</div>
              <div className={`mt-0.5 truncate text-[12px] font-semibold tracking-[-0.02em] ${s && !cellNoEdge ? TONE[s.direction] : "text-muted"}`}>{cellNoEdge ? L.stat.noEdgeShort : s ? L.signal.directionShort[s.direction] : "—"}</div>
              <div className="num text-[11.5px] text-muted">{s && isModelTf(v) ? `${chance(s)} %` : ""}</div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
