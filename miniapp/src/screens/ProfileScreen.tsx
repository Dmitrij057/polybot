import { motion } from "motion/react";
import { BarChart3, BookOpen, ChevronRight, Scale, ShieldAlert, Sigma, Star, Users } from "lucide-react";
import { CategoryBadge } from "../components/CategoryBadge";
import { Chips } from "../components/Chips";
import { GlassCard } from "../components/GlassCard";
import { SectionTitle } from "../components/States";
import { Range, Toggle } from "../components/Toggle";
import { WalletAvatar } from "../components/WalletAvatar";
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
  const fullName = user ? [user.firstName, user.lastName].filter(Boolean).join(" ") : null;
  return (
    <div className="space-y-3">
      <GlassCard radius="hero" className="relative overflow-hidden p-5" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
        <div aria-hidden className="pointer-events-none absolute -left-16 -top-24 h-52 w-52 rounded-full bg-phosphor/10 blur-3xl" />
        <div className="flex items-center gap-3.5">
          {user?.photoUrl ? (
            <img src={user.photoUrl} alt="" className="h-14 w-14 shrink-0 rounded-full object-cover ring-2 ring-phosphor/40" />
          ) : (
            <span className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-gradient-to-br from-emerald/45 to-bg-2 text-[18px] font-semibold text-mint ring-2 ring-line-strong">
              {user ? `${user.firstName[0] ?? ""}${user.lastName?.[0] ?? ""}`.toUpperCase() : <span className="num">01</span>}
            </span>
          )}
          <div className="min-w-0">
            <h1 className="truncate text-[24px] font-semibold leading-tight tracking-[-0.03em]">{fullName ? t.profile.greeting(user!.firstName) : t.profile.title}</h1>
            <p className="mt-0.5 truncate text-[12.5px] text-muted">
              {user?.username ? `@${user.username}` : user ? t.profile.telegramUser : t.header.guest}
            </p>
          </div>
        </div>
        <p className="mt-4 border-t border-line pt-3 text-[12.5px] text-muted">{user ? t.profile.subtitle : t.profile.browserUser}</p>
      </GlassCard>

      <GlassCard className="space-y-5 p-4" aria-label={t.profile.feedSettings}>
        <SectionTitle>{t.profile.defaultFilters}</SectionTitle>
        <Range
          label={t.signals.minTradeSize}
          value={settings.minVolume}
          display={`$${int(settings.minVolume)}`}
          min={0}
          max={100000}
          step={1000}
          onChange={(v) => update({ minVolume: v })}
        />
        <Range label={t.signals.minSignalScore} value={settings.minScore} display={String(settings.minScore)} min={0} max={95} step={5} onChange={(v) => update({ minScore: v })} />
      </GlassCard>

      <GlassCard className="space-y-5 p-4">
        <div className="space-y-2.5">
          <SectionTitle>{t.profile.theme}</SectionTitle>
          <Chips
            label={t.profile.theme}
            variant="segmented"
            value={settings.theme}
            onChange={(theme) => update({ theme })}
            options={[
              { value: "system", label: t.profile.themes.system },
              { value: "dark", label: t.profile.themes.dark },
              { value: "light", label: t.profile.themes.light },
            ]}
          />
        </div>
        <Toggle label={t.profile.ambient} hint={t.profile.ambientHint} checked={settings.ambient} onChange={(ambient) => update({ ambient })} />
        <Toggle label={t.profile.notifications} hint={t.profile.notificationsHint} checked={settings.notifications} onChange={(notifications) => update({ notifications })} />
      </GlassCard>

      <GlassCard className="p-4">
        <SectionTitle aside={favorites.length > 0 ? favorites.length : undefined}>
          <span className="inline-flex items-center gap-2">
            <Star size={16} className="text-phosphor" aria-hidden /> {t.profile.favoriteWallets}
          </span>
        </SectionTitle>
        {favorites.length === 0 ? (
          <p className="mt-2 text-[13px] leading-relaxed text-muted">{t.profile.noFavorites}</p>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {favorites.map((a) => {
              const w = data.wallets.find((x) => x.address === a);
              return (
                <li key={a}>
                  <motion.button whileTap={{ scale: 0.985 }} onClick={() => onOpenWallet(a)} className="flex min-h-12 w-full items-center gap-3 py-2 text-left">
                    <WalletAvatar address={a} image={w?.profileImage} category={w?.category} size={32} />
                    <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{walletName(w?.name ?? null, a)}</span>
                    {w && <CategoryBadge category={w.category} />}
                    <ChevronRight size={16} className="shrink-0 text-muted" aria-hidden />
                  </motion.button>
                </li>
              );
            })}
          </ul>
        )}
      </GlassCard>

      <GlassCard className="overflow-hidden p-0">
        <nav aria-label={t.profile.methodology}>
          <h2 className="px-4 pb-1 pt-4 text-[17px] font-semibold">{t.profile.methodology}</h2>
          {PAGES.map(({ id, title, Icon }) => (
            <motion.button
              key={id}
              whileTap={{ scale: 0.99 }}
              onClick={() => onOpenPage(id)}
              className="flex min-h-12 w-full items-center gap-3 border-b border-line px-4 py-3 text-left transition-colors last:border-0 hover:bg-raised"
            >
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] border border-line bg-raised text-mint">
                <Icon size={16} aria-hidden />
              </span>
              <span className="flex-1 text-[14px]">{title}</span>
              <ChevronRight size={16} className="text-muted" aria-hidden />
            </motion.button>
          ))}
        </nav>
      </GlassCard>

      {data.status && (
        <p className="px-1 text-[11.5px] leading-relaxed text-muted">
          {t.profile.engine(data.status.trackedWallets, data.status.qualifiedWallets, data.status.baselineCompleted)}
        </p>
      )}
    </div>
  );
}
