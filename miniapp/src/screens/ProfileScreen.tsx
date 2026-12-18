import { BarChart3, BookOpen, ChevronRight, Scale, ShieldAlert, Sigma, Star, Users } from "lucide-react";
import { CategoryBadge } from "../components/CategoryBadge";
import { Chips } from "../components/Chips";
import type { Settings } from "../hooks/useSettings";
import { getUnsafeUser } from "../services/telegramAuth";
import type { AppData } from "../types";
import { t } from "../i18n";
import { int, walletName } from "../utils/format";

export type InfoPage = "smart-money" | "consensus" | "signal-score" | "performance" | "disclaimer";

const PAGES: Array<{ id: InfoPage; title: string; Icon: typeof BookOpen }> = [
  { id: "smart-money", title: t.profile.pages["smart-money"], Icon: Users },
  { id: "consensus", title: t.profile.pages.consensus, Icon: Scale },
  { id: "signal-score", title: t.profile.pages["signal-score"], Icon: Sigma },
  { id: "performance", title: t.profile.pages.performance, Icon: BarChart3 },
  { id: "disclaimer", title: t.profile.pages.disclaimer, Icon: ShieldAlert },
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
        <h1 className="text-[22px] font-semibold leading-tight">{user ? t.profile.greeting(user.firstName) : t.profile.title}</h1>
        <p className="text-[12px] text-muted">{t.profile.subtitle}</p>
      </header>

      <section className="space-y-4 rounded-xl bg-surface p-4" aria-label={t.profile.feedSettings}>
        <h2 className="font-semibold">{t.profile.defaultFilters}</h2>
        <label className="block">
          <span className="flex justify-between text-[13px]">
            <span>{t.signals.minTradeSize}</span>
            <span className="num font-semibold">${int(settings.minVolume)}</span>
          </span>
          <input type="range" min={0} max={100000} step={1000} value={settings.minVolume} onChange={(e) => update({ minVolume: Number(e.target.value) })} className="mt-2 w-full" />
        </label>
        <label className="block">
          <span className="flex justify-between text-[13px]">
            <span>{t.signals.minSignalScore}</span>
            <span className="num font-semibold">{settings.minScore}</span>
          </span>
          <input type="range" min={0} max={95} step={5} value={settings.minScore} onChange={(e) => update({ minScore: Number(e.target.value) })} className="mt-2 w-full" />
        </label>
        <div>
          <span className="text-[13px]">{t.profile.theme}</span>
          <div className="mt-2">
            <Chips
              label={t.profile.theme}
              value={settings.theme}
              onChange={(theme) => update({ theme })}
              options={[
                { value: "system", label: t.profile.themes.system },
                { value: "dark", label: t.profile.themes.dark },
                { value: "light", label: t.profile.themes.light },
              ]}
            />
          </div>
        </div>
        <label className="flex items-center justify-between gap-4 text-[13px]">
          <span>
            {t.profile.notifications}
            <span className="block text-[12px] text-muted">{t.profile.notificationsHint}</span>
          </span>
          <input type="checkbox" checked={settings.notifications} onChange={(e) => update({ notifications: e.target.checked })} className="h-5 w-5 shrink-0 accent-[var(--c-accent)]" />
        </label>
      </section>

      <section className="rounded-xl bg-surface p-4">
        <h2 className="flex items-center gap-2 font-semibold">
          <Star size={16} className="text-accent" aria-hidden /> {t.profile.favoriteWallets}
        </h2>
        {favorites.length === 0 ? (
          <p className="mt-1 text-[13px] text-muted">{t.profile.noFavorites}</p>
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

      <nav className="overflow-hidden rounded-xl bg-surface" aria-label={t.profile.methodology}>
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
          {t.profile.engine(data.status.trackedWallets, data.status.qualifiedWallets, data.status.baselineCompleted)}
        </p>
      )}
    </div>
  );
}
