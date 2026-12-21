import { motion } from "motion/react";
import { Activity, Bitcoin, UserRound, Wallet } from "lucide-react";
import { t } from "../i18n";

export type Tab = "signals" | "wallets" | "crypto" | "profile";

const TABS: Array<{ id: Tab; label: string; Icon: typeof Activity }> = [
  { id: "signals", label: t.nav.signals, Icon: Activity },
  { id: "wallets", label: t.nav.wallets, Icon: Wallet },
  { id: "crypto", label: t.nav.crypto, Icon: Bitcoin },
  { id: "profile", label: t.nav.profile, Icon: UserRound },
];

/** Floating glass navigation above Telegram's bottom safe area. */
export function BottomNav({ tab, onChange, tabs }: { tab: Tab; onChange: (t: Tab) => void; tabs?: readonly Tab[] }) {
  const shown = tabs ? TABS.filter((x) => tabs.includes(x.id)) : TABS;
  return (
    <nav className="bottom-safe pointer-events-none fixed inset-x-0 z-30 px-4" aria-label={t.nav.label}>
      <div className="glass pointer-events-auto mx-auto flex max-w-sm gap-1 rounded-[22px] bg-solid/80 p-1.5 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.9)]">
        {shown.map(({ id, label, Icon }) => {
          const active = id === tab;
          return (
            <button
              key={id}
              onClick={() => onChange(id)}
              aria-current={active ? "page" : undefined}
              className={`relative flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 rounded-[16px] text-[11px] font-medium transition-colors duration-200 ${
                active ? "text-phosphor" : "text-muted"
              }`}
            >
              {active && (
                <motion.span
                  layoutId="bottom-nav-active"
                  transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  className="absolute inset-0 rounded-[16px] border border-phosphor/25 bg-phosphor/[0.08]"
                />
              )}
              <motion.span className="relative" animate={{ y: active ? -1 : 0 }} transition={{ type: "spring", stiffness: 500, damping: 30 }}>
                <Icon size={21} strokeWidth={active ? 2.2 : 1.7} aria-hidden />
              </motion.span>
              <span className="relative">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
