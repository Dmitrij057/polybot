import { Settings2 } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { getUnsafeUser } from "../services/telegramAuth";
import { ago } from "../utils/format";

/** Data older than this is shown as stale (the worker polls every ~5 minutes, Pages deploys can lag). */
const STALE_MS = 60 * 60_000;

type Status = { tone: "ok" | "warn" | "bad" | "idle"; text: string };

function feedStatus(loading: boolean, failed: boolean, updatedAt: number | null, now: number): Status {
  if (failed) return { tone: "bad", text: t.header.offline };
  if (updatedAt === null) return loading ? { tone: "idle", text: t.header.syncing } : { tone: "idle", text: t.header.waiting };
  const age = ago(Math.floor(updatedAt / 1000), now);
  return now - updatedAt > STALE_MS ? { tone: "warn", text: t.header.stale(age) } : { tone: "ok", text: t.header.fresh(age) };
}

const DOT: Record<Status["tone"], string> = {
  ok: "bg-phosphor text-phosphor/40 live-dot",
  warn: "bg-warn text-warn/40",
  bad: "bg-no text-no/40",
  idle: "bg-muted text-muted/40 live-dot",
};

interface Props {
  loading: boolean;
  failed: boolean;
  updatedAt: number | null;
  onOpenProfile: () => void;
}

/** Compact glass top bar: Telegram user, honest data-feed status, shortcut to profile & settings. */
export function AppHeader({ loading, failed, updatedAt, onOpenProfile }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const user = getUnsafeUser();
  const name = user ? [user.firstName, user.lastName].filter(Boolean).join(" ") : t.header.guest;
  const initials = user ? (user.firstName[0] ?? "") + (user.lastName?.[0] ?? "") : "";
  const status = feedStatus(loading, failed, updatedAt, now);

  return (
    <header className="glass flex items-center gap-3 rounded-[20px] bg-solid/70 py-2 pl-2 pr-2">
      <button onClick={onOpenProfile} className="flex min-w-0 flex-1 items-center gap-2.5 text-left" aria-label={t.header.openProfile}>
        {user?.photoUrl ? (
          <img src={user.photoUrl} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-line-strong" />
        ) : (
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-emerald/40 to-bg-2 text-[13px] font-semibold text-mint ring-1 ring-line-strong">
            {initials ? initials.toUpperCase() : <span className="num text-[12px]">01</span>}
          </span>
        )}
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-semibold leading-tight">{name}</span>
          <span className="flex items-center gap-1.5 text-[11.5px] leading-tight text-muted" role="status" aria-live="polite">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[status.tone]}`} aria-hidden />
            <span className="truncate">{status.text}</span>
          </span>
        </span>
      </button>
      <button
        onClick={onOpenProfile}
        aria-label={t.profile.title}
        className="grid h-10 w-10 shrink-0 place-items-center rounded-[14px] border border-line bg-raised text-muted transition-colors hover:text-ink"
      >
        <Settings2 size={18} aria-hidden />
      </button>
    </header>
  );
}
