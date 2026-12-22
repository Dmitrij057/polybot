import { verdictOf, won, type JournalFile } from "../../live/journal";
import { isModelTf, setupOf, SETUPS } from "../../live/signal";
import type { Tf } from "../../live/types";
import { liveRu as L } from "../../i18n/live-ru";

const when = (t: number) => new Date(t).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** The signal's record since it went live: promised chance against what happened, and this coin's last signals. */
export function JournalCard({ file, coinId, tf }: { file: JournalFile | null; coinId: string; tf: Tf }) {
  if (!file || !isModelTf(tf)) return null;
  const id = setupOf(tf);
  const { label } = SETUPS[id];
  const totals = file.totals[id];
  const verdict = verdictOf(totals);
  const mine = (e: { setup: string; coin: string }) => e.setup === id && e.coin === coinId;
  const open = file.open.find(mine);
  const last = file.last.filter(mine);
  return (
    <section className="glass rounded-[22px] p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{L.journal.title}</h2>
        <span className="shrink-0 text-[12px] text-muted">{L.journal.since(file.since)}</span>
      </div>
      <p className="mt-2 text-[13px] leading-snug">{totals?.closed ? L.journal.result(totals) : L.journal.empty(file.since, label)}</p>
      {totals && verdict === "early" && <p className="mt-1 text-[12px] leading-snug text-muted">{L.journal.early(totals.periods, label)}</p>}
      {verdict === "weak" && <p className="mt-1 text-[13px] leading-snug text-no">{L.journal.weak}</p>}

      <h3 className="mt-3 text-[12px] text-muted">{open || last.length ? L.journal.coin(coinId) : L.journal.none(coinId)}</h3>
      <ul>
        {[...(open ? [{ ...open, move: null }] : []), ...last].map((e) => (
          <li key={e.at} className="flex items-baseline justify-between gap-3 border-b border-line py-2 text-[13px]">
            <span className="min-w-0">
              <span className={`font-medium ${e.side === "LONG" ? "text-yes" : "text-no"}`}>{L.signal.direction[e.side]}</span>
              <span className="num text-muted"> {e.chance} %</span>
              <span className="text-[12px] text-muted"> {when(e.at)}</span>
            </span>
            {e.move === null ? (
              <span className="shrink-0 text-[12px] text-muted">{L.journal.open}</span>
            ) : (
              <span className="shrink-0">
                <span className="num">{L.journal.move(e.move)}</span> <span className={`text-[12px] ${won({ ...e, move: e.move }) ? "text-yes" : "text-no"}`}>{won({ ...e, move: e.move }) ? L.journal.won : L.journal.lost}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-2.5 text-[11.5px] leading-snug text-muted">{L.journal.note}</p>
    </section>
  );
}
