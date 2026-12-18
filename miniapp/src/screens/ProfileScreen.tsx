import { BarChart3, BookOpen, ChevronRight, Scale, ShieldAlert, Sigma, Star, Users } from "lucide-react";
import { CategoryBadge } from "../components/CategoryBadge";
import { Chips } from "../components/Chips";
import type { Settings } from "../hooks/useSettings";
import { getUnsafeUser } from "../services/telegramAuth";
import type { AppData } from "../types";
import { walletName } from "../utils/format";

export type InfoPage = "smart-money" | "consensus" | "signal-score" | "performance" | "disclaimer";

const PAGES: Array<{ id: InfoPage; title: string; Icon: typeof BookOpen }> = [
  { id: "smart-money", title: "How smart money is selected", Icon: Users },
  { id: "consensus", title: "How consensus is measured", Icon: Scale },
  { id: "signal-score", title: "How the signal score works", Icon: Sigma },
  { id: "performance", title: "Signal performance", Icon: BarChart3 },
  { id: "disclaimer", title: "Disclaimer", Icon: ShieldAlert },
];

interface Props {
  data: AppData;
  settings: Settings;
  update: (p: Partial<Settings>) => void;
  favorites: string[];
  onOpenWallet: (a: string) => void;
  onOpenPage: (p: InfoPage) => void;
}

export function ProfileScreen({ data, settings, update, favorites, onOpenWallet, onOpenPage }: Props) {
  const user = getUnsafeUser();
  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-[22px] font-semibold leading-tight">{user ? `Hi, ${user.firstName}` : "Profile"}</h1>
        <p className="text-[12px] text-muted">Settings are saved to your Telegram account.</p>
      </header>

      <section className="space-y-4 rounded-xl bg-surface p-4" aria-label="Feed settings">
        <h2 className="font-semibold">Default feed filters</h2>
        <label className="block">
          <span className="flex justify-between text-[13px]">
            <span>Minimum trade size</span>
            <span className="num font-semibold">${settings.minVolume.toLocaleString("en-US")}</span>
          </span>
          <input type="range" min={0} max={100000} step={1000} value={settings.minVolume} onChange={(e) => update({ minVolume: Number(e.target.value) })} className="mt-2 w-full" />
        </label>
        <label className="block">
          <span className="flex justify-between text-[13px]">
            <span>Minimum signal score</span>
            <span className="num font-semibold">{settings.minScore}</span>
          </span>
          <input type="range" min={0} max={95} step={5} value={settings.minScore} onChange={(e) => update({ minScore: Number(e.target.value) })} className="mt-2 w-full" />
        </label>
        <div>
          <span className="text-[13px]">Theme</span>
          <div className="mt-2">
            <Chips
              label="Theme"
              value={settings.theme}
              onChange={(theme) => update({ theme })}
              options={[
                { value: "system", label: "Telegram" },
                { value: "dark", label: "Dark" },
                { value: "light", label: "Light" },
              ]}
            />
          </div>
        </div>
        <label className="flex items-center justify-between gap-4 text-[13px]">
          <span>
            Personal notifications
            <span className="block text-[12px] text-muted">
              Alerts are sent by the bot. Send /start to the bot to receive them, /stop to turn them off.
            </span>
          </span>
          <input type="checkbox" checked={settings.notifications} onChange={(e) => update({ notifications: e.target.checked })} className="h-5 w-5 shrink-0 accent-[var(--c-accent)]" />
        </label>
      </section>

      <section className="rounded-xl bg-surface p-4">
        <h2 className="flex items-center gap-2 font-semibold">
          <Star size={16} className="text-accent" aria-hidden /> Favorite wallets
        </h2>
        {favorites.length === 0 ? (
          <p className="mt-1 text-[13px] text-muted">Open any wallet in Smart Money and add it to favorites.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {favorites.map((a) => {
              const w = data.wallets.find((x) => x.address === a);
              return (
                <li key={a}>
                  <button onClick={() => onOpenWallet(a)} className="flex w-full items-center justify-between py-2 text-left">
                    <span className="flex items-center gap-2 text-[14px]">
                      {w && <CategoryBadge category={w.category} />}
                      {walletName(w?.name ?? null, a)}
                    </span>
                    <ChevronRight size={16} className="text-muted" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <nav className="overflow-hidden rounded-xl bg-surface" aria-label="Methodology">
        {PAGES.map(({ id, title, Icon }) => (
          <button key={id} onClick={() => onOpenPage(id)} className="flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left last:border-0">
            <Icon size={18} className="text-muted" aria-hidden />
            <span className="flex-1 text-[14px]">{title}</span>
            <ChevronRight size={16} className="text-muted" aria-hidden />
          </button>
        ))}
      </nav>

      {data.status && (
        <p className="text-[11px] text-muted">
          Engine: {data.status.trackedWallets} tracked wallets, {data.status.qualifiedWallets} qualified, baseline {data.status.baselineCompleted ? "complete" : "pending"}.
        </p>
      )}
    </div>
  );
}
