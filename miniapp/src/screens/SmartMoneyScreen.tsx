import { motion } from "motion/react";
import { Star } from "lucide-react";
import { useMemo, useState } from "react";
import { Chips } from "../components/Chips";
import { Empty, Skeleton } from "../components/States";
import { WalletCard } from "../components/WalletCard";
import { haptic } from "../services/telegram";
import type { AppData, Period } from "../types";
import { t } from "../i18n";

const PERIODS: ReadonlyArray<{ value: Period; label: string }> = (["30d", "90d", "365d", "all"] as const).map((value) => ({ value, label: t.smartMoney.periods[value] ?? value }));

interface Props {
  data: AppData;
  loading: boolean;
  favorites: string[];
  onOpenWallet: (a: string) => void;
}

export function SmartMoneyScreen({ data, loading, favorites, onOpenWallet }: Props) {
  const [period, setPeriod] = useState<Period>("all");
  const [favOnly, setFavOnly] = useState(false);

  const rows = useMemo(() => {
    const list = data.wallets.filter((w) => !favOnly || favorites.includes(w.address));
    // Period filter re-ranks by the realized PnL of that period; "all" keeps the wallet score order.
    if (period === "all") return list;
    return [...list].sort((a, b) => b.periods[period].realizedPnl - a.periods[period].realizedPnl);
  }, [data.wallets, period, favOnly, favorites]);

  return (
    <div className="space-y-3.5">
      <header className="flex items-end justify-between gap-3 px-1 pt-1">
        <div className="min-w-0">
          <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.035em]">{t.smartMoney.title}</h1>
          <p className="mt-0.5 text-[12.5px] text-muted">
            {data.status ? t.smartMoney.subtitle(data.status.qualifiedWallets, data.status.trackedWallets) : t.smartMoney.subtitleFallback}
          </p>
        </div>
        <motion.button
          whileTap={{ scale: 0.95 }}
          onClick={() => {
            haptic("select");
            setFavOnly((v) => !v);
          }}
          aria-pressed={favOnly}
          className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-[14px] border px-3.5 text-[13px] font-medium transition-colors ${
            favOnly ? "border-phosphor/40 bg-phosphor/10 text-phosphor" : "glass"
          }`}
        >
          <Star size={15} aria-hidden fill={favOnly ? "currentColor" : "none"} /> {t.smartMoney.favorites}
        </motion.button>
      </header>

      <Chips label={t.smartMoney.periodLabel} options={PERIODS} value={period} onChange={setPeriod} variant="segmented" />

      {loading && data.wallets.length === 0 ? (
        <Skeleton rows={6} height="h-28" />
      ) : rows.length === 0 ? (
        <Empty title={favOnly ? t.smartMoney.emptyFavoritesTitle : t.smartMoney.emptyTitle}>
          {favOnly ? t.smartMoney.emptyFavoritesText : t.smartMoney.emptyText}
        </Empty>
      ) : (
        <ol className="space-y-2.5" key={`${period}-${favOnly}`}>
          {rows.map((w, i) => (
            <WalletCard key={w.address} wallet={w} rank={i + 1} period={period} favorite={favorites.includes(w.address)} onOpen={onOpenWallet} index={i} />
          ))}
        </ol>
      )}
      <p className="px-1 text-[11.5px] leading-relaxed text-muted">{t.smartMoney.footnote}</p>
    </div>
  );
}
