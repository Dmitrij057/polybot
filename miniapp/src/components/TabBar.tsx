import { t } from "../i18n";
import { Activity, Settings2, Users } from "lucide-react";

export type Tab = "signals" | "wallets" | "profile";

const TABS: Array<{ id: Tab; label: string; Icon: typeof Activity }> = [
  { id: "signals", label: t.nav.signals, Icon: Activity },
  { id: "wallets", label: t.nav.wallets, Icon: Users },
  { id: "profile", label: t.nav.profile, Icon: Settings2 },
];

export function TabBar({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  return (
    <nav className="pb-safe fixed inset-x-0 bottom-0 z-20 border-t border-line bg-bg/95 backdrop-blur" aria-label={t.nav.label}>
      <div className="mx-auto flex max-w-xl">
        {TABS.map(({ id, label, Icon }) => {
          const active = id === tab;
          return (
            <button
              key={id}
              onClick={() => onChange(id)}
              aria-current={active ? "page" : undefined}
              className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium ${active ? "text-ink" : "text-muted"}`}
            >
              <Icon size={21} strokeWidth={active ? 2.2 : 1.7} aria-hidden />
              {label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
