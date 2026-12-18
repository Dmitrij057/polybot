import { Star } from "lucide-react";
import { useMemo, useState } from "react";
import { CategoryBadge } from "../components/CategoryBadge";
import { Chips } from "../components/Chips";
import { Empty, Skeleton } from "../components/States";
import type { AppData, Period } from "../types";
import { t } from "../i18n";
import { pct, usd, walletName } from "../utils/format";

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
    <div className="space-y-3">
      <header className="flex items-end justify-between">
        <div>
          <h1 className="text-[22px] font-semibold leading-tight">{t.smartMoney.title}</h1>
          <p className="text-[12px] text-muted">
            {data.status ? t.smartMoney.subtitle(data.status.qualifiedWallets, data.status.trackedWallets) : t.smartMoney.subtitleFallback}
          </p>
        </div>
        <button
          onClick={() => setFavOnly((v) => !v)}
          aria-pressed={favOnly}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium ${favOnly ? "bg-accent text-accent-ink" : "bg-surface"}`}
        >
          <Star size={15} aria-hidden fill={favOnly ? "currentColor" : "none"} /> {t.smartMoney.favorites}
        </button>
      </header>
      <Chips label={t.smartMoney.periodLabel} options={PERIODS} value={period} onChange={setPeriod} />

      {loading && data.wallets.length === 0 ? (
        <Skeleton rows={6} />
      ) : rows.length === 0 ? (
        <Empty title={favOnly ? t.smartMoney.emptyFavoritesTitle : t.smartMoney.emptyTitle}>
          {favOnly ? t.smartMoney.emptyFavoritesText : t.smartMoney.emptyText}
        </Empty>
      ) : (
        <ol className="overflow-hidden rounded-xl bg-surface">
          <li className="grid grid-cols-[2rem_1fr_4.5rem_3.5rem_2.5rem] gap-2 border-b border-line px-3 py-2 text-[11px] text-muted" aria-hidden>
            <span>#</span>
            <span>{t.smartMoney.colWallet}</span>
            <span className="text-right">{t.smartMoney.colPnl}</span>
            <span className="text-right">{t.smartMoney.colWin}</span>
            <span className="text-right">{t.smartMoney.colScore}</span>
          </li>
          {rows.map((w, i) => {
            const p = w.periods[period];
            return (
              <li key={w.address} className="border-b border-line last:border-0">
                <button onClick={() => onOpenWallet(w.address)} className="grid w-full grid-cols-[2rem_1fr_4.5rem_3.5rem_2.5rem] items-center gap-2 px-3 py-2.5 text-left">
                  <span className="num text-[13px] text-muted">{i + 1}</span>
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-[14px] font-medium">{walletName(w.name, w.address)}</span>
                      {favorites.includes(w.address) && <Star size={12} className="shrink-0 text-accent" fill="currentColor" aria-label={t.common.favorite} />}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
                      <CategoryBadge category={w.category} />
                      <span className="num whitespace-nowrap">{t.smartMoney.closed(p.closedMarkets)}{p.limited ? "*" : ""}</span>
                    </span>
                  </span>
                  <span className={`num text-right text-[13px] font-semibold ${p.realizedPnl >= 0 ? "text-yes" : "text-no"}`}>{usd(p.realizedPnl, true)}</span>
                  <span className="num text-right text-[13px]">{pct(p.winRate)}</span>
                  <span className={`num text-right text-[14px] font-semibold ${w.score >= 80 ? "text-accent" : ""}`}>{Math.round(w.score)}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <p className="text-[11px] text-muted">{t.smartMoney.footnote}</p>
    </div>
  );
}
