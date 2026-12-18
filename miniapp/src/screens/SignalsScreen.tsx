import { SlidersHorizontal, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Chips } from "../components/Chips";
import { SignalCard } from "../components/SignalCard";
import { Empty, Skeleton } from "../components/States";
import type { Settings } from "../hooks/useSettings";
import type { AppData, Signal, WalletCategory } from "../types";
import { t } from "../i18n";
import { ago, int, marketCategory } from "../utils/format";

type CategoryFilter = "all" | "Politics" | "Crypto" | "Sports" | "Macro / Finance" | "Culture";
type Sort = "new" | "large" | "strong";

const CATEGORIES: ReadonlyArray<{ value: CategoryFilter; label: string }> = [
  { value: "all", label: t.signals.allCategories },
  ...(["Politics", "Crypto", "Sports", "Macro / Finance", "Culture"] as const).map((value) => ({ value, label: marketCategory(value) })),
];

const SORTS: ReadonlyArray<{ value: Sort; label: string }> = (["new", "large", "strong"] as const).map((value) => ({ value, label: t.signals.sort[value] }));

interface Props {
  data: AppData;
  loading: boolean;
  failed: boolean;
  settings: Settings;
  reload: () => void;
  onOpenWallet: (a: string) => void;
  onOpenSignal: (s: Signal) => void;
}

export function SignalsScreen({ data, loading, failed, settings, reload, onOpenWallet, onOpenSignal }: Props) {
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [sort, setSort] = useState<Sort>("new");
  const [showFilters, setShowFilters] = useState(false);
  const [minVolume, setMinVolume] = useState<number | null>(null);
  const [minScore, setMinScore] = useState<number | null>(null);
  const [walletCat, setWalletCat] = useState<WalletCategory | "any">("any");
  const [consensusOnly, setConsensusOnly] = useState(false);

  const vol = minVolume ?? settings.minVolume;
  const score = minScore ?? settings.minScore;

  const list = useMemo(() => {
    const filtered = data.signals.filter(
      (s) =>
        (category === "all" || s.market.category === category) &&
        s.usd >= vol &&
        s.score >= score &&
        (walletCat === "any" || s.walletCategory === walletCat) &&
        (!consensusOnly || (s.consensus !== null && s.consensus.level !== "NONE")),
    );
    const by: Record<Sort, (a: Signal, b: Signal) => number> = {
      new: (a, b) => b.tradeTimestamp - a.tradeTimestamp,
      large: (a, b) => b.usd - a.usd,
      strong: (a, b) => b.score - a.score,
    };
    return filtered.sort(by[sort]);
  }, [data.signals, category, vol, score, walletCat, consensusOnly, sort]);

  const activeFilters = (vol > 0 ? 1 : 0) + (score > 0 ? 1 : 0) + (walletCat !== "any" ? 1 : 0) + (consensusOnly ? 1 : 0);

  return (
    <div className="space-y-3">
      <header className="flex items-end justify-between">
        <div>
          <h1 className="text-[22px] font-semibold leading-tight">{t.signals.title}</h1>
          <p className="text-[12px] text-muted">
            {data.updatedAt ? t.signals.updated(ago(Math.floor(data.updatedAt / 1000))) : t.signals.waiting}
          </p>
        </div>
        <button
          onClick={() => setShowFilters((v) => !v)}
          aria-expanded={showFilters}
          className="relative inline-flex items-center gap-1.5 rounded-lg bg-surface px-3 py-1.5 text-[13px] font-medium"
        >
          <SlidersHorizontal size={15} aria-hidden /> {t.signals.filters}
          {activeFilters > 0 && <span className="num rounded bg-accent px-1 text-[11px] text-accent-ink">{activeFilters}</span>}
        </button>
      </header>

      <Chips label={t.signals.categoryLabel} options={CATEGORIES} value={category} onChange={setCategory} />

      {showFilters && (
        <section className="space-y-4 rounded-xl bg-surface p-4" aria-label={t.signals.filters}>
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">{t.signals.filters}</h2>
            <button onClick={() => setShowFilters(false)} aria-label={t.signals.closeFilters} className="text-muted">
              <X size={18} />
            </button>
          </div>
          <label className="block">
            <span className="flex justify-between text-[13px]">
              <span>{t.signals.minTradeSize}</span>
              <span className="num font-semibold">${int(vol)}</span>
            </span>
            <input type="range" min={0} max={100000} step={1000} value={vol} onChange={(e) => setMinVolume(Number(e.target.value))} className="mt-2 w-full" />
          </label>
          <label className="block">
            <span className="flex justify-between text-[13px]">
              <span>{t.signals.minSignalScore}</span>
              <span className="num font-semibold">{score}</span>
            </span>
            <input type="range" min={0} max={95} step={5} value={score} onChange={(e) => setMinScore(Number(e.target.value))} className="mt-2 w-full" />
          </label>
          <div>
            <span className="text-[13px]">{t.signals.walletCategory}</span>
            <div className="mt-2">
              <Chips
                label={t.signals.walletCategory}
                value={walletCat}
                onChange={setWalletCat}
                options={[
                  { value: "any", label: t.signals.anyWallet },
                  { value: "ELITE", label: t.walletCategory.ELITE as string },
                  { value: "EXPERT", label: t.walletCategory.EXPERT as string },
                  { value: "PROFESSIONAL", label: t.walletCategory.PROFESSIONAL as string },
                ]}
              />
            </div>
          </div>
          <label className="flex items-center justify-between text-[13px]">
            <span>{t.signals.consensusOnly}</span>
            <input type="checkbox" checked={consensusOnly} onChange={(e) => setConsensusOnly(e.target.checked)} className="h-5 w-5 accent-[var(--c-accent)]" />
          </label>
          <div>
            <span className="text-[13px]">{t.signals.sortBy}</span>
            <div className="mt-2">
              <Chips label={t.signals.sortBy} options={SORTS} value={sort} onChange={setSort} />
            </div>
          </div>
          {activeFilters > 0 && (
            <button
              onClick={() => {
                setMinVolume(0);
                setMinScore(0);
                setWalletCat("any");
                setConsensusOnly(false);
              }}
              className="text-[13px] font-medium text-muted underline"
            >
              {t.signals.clearFilters}
            </button>
          )}
        </section>
      )}

      {loading && data.signals.length === 0 ? (
        <Skeleton />
      ) : failed ? (
        <Empty title={t.signals.loadFailedTitle} onRetry={reload}>
          {t.signals.loadFailedText}
        </Empty>
      ) : list.length === 0 ? (
        <Empty title={data.signals.length === 0 ? t.signals.emptyTitle : t.signals.noMatchTitle}>
          {data.signals.length === 0
            ? t.signals.emptyText
            : t.signals.noMatchText}
        </Empty>
      ) : (
        <div className="space-y-2">
          {list.map((s) => (
            <SignalCard key={s.id} signal={s} onOpenWallet={onOpenWallet} onOpen={onOpenSignal} />
          ))}
        </div>
      )}
    </div>
  );
}
