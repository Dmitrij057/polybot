import type { ToolReport } from "../../live/backtest";
import type { Direction } from "../../live/signal";
import { toolEffect } from "../../live/stats";
import { ACCEPTED_TOOLS, TOOL_KEYS, type ToolReading } from "../../live/tools";
import type { Tf } from "../../live/types";
import { liveRu as L } from "../../i18n/live-ru";

interface Props {
  tf: Tf;
  coinId: string;
  readings: ToolReading[] | undefined;
  direction: Direction | undefined;
  report: ToolReport | null;
}

/** Extra forecasting tools for the selected coin/tf: what each one reads now and what it proved on history. */
export function ToolsCard({ tf, coinId, readings, direction, report }: Props) {
  const want = direction === "LONG" ? 1 : direction === "SHORT" ? -1 : 0;
  const accepted = ACCEPTED_TOOLS[tf] ?? [];
  return (
    <section className="glass rounded-[22px] p-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{L.tools.title}</h2>
        <span className="text-[12px] text-muted">{L.tf[tf]}</span>
      </div>
      {!readings ? (
        <p className="mt-2 text-[13px] text-muted">{L.signal.unavailable}</p>
      ) : (
        <ul className="mt-1">
          {TOOL_KEYS.filter((k) => !(k === "btc" && coinId === "BTC")).map((key) => {
            const r = readings.find((x) => x.key === key);
            if (!r) return null;
            const used = accepted.includes(key);
            const e = toolEffect(report, key, tf);
            const side = Math.sign(r.vote);
            const rel = key === "regime" || side === 0 || want === 0 ? null : side === want ? "agree" : "against";
            const dot = side > 0 ? "bg-yes" : side < 0 ? "bg-no" : "bg-line-strong";
            const effect = !e
              ? L.tools.notTested
              : used
                ? key === "regime"
                  ? L.tools.usedRegime(e.hitAgree, e.hitDisagree)
                  : L.tools.used(e.hitAgree, e.hitDisagree)
                : e.nAgree < 100 || (key !== "regime" && e.nDisagree < 100)
                  ? L.tools.unusedFew
                  : L.tools.unused(e.hitAgree, e.hitDisagree);
            return (
              <li key={key} className="border-b border-line py-2.5 last:border-b-0">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[13px] text-muted">{L.tools.name[key]}</span>
                  {rel && <span className={`shrink-0 text-[11.5px] ${rel === "agree" ? "text-yes" : "text-no"}`}>{rel === "agree" ? L.tools.agree : L.tools.against}</span>}
                </div>
                <p className="mt-0.5 flex items-center gap-1.5 text-[14px] font-medium">
                  {key !== "regime" && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />}
                  {L.tools.reading(r, L.tools.higherTf[tf] ?? "")}
                </p>
                <p className={`mt-0.5 text-[11.5px] leading-snug ${used ? "text-ink" : "text-muted"}`}>{effect}</p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
