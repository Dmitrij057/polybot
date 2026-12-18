import { SlidersHorizontal, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Chips } from "../components/Chips";
import { SignalCard } from "../components/SignalCard";
import { Empty, Skeleton } from "../components/States";
import type { Settings } from "../hooks/useSettings";
import type { AppData, Signal, WalletCategory } from "../types";
import { ago } from "../utils/format";

type CategoryFilter = "all" | "Politics" | "Crypto" | "Sports" | "Macro / Finance" | "Culture";
type Sort = "new" | "large" | "strong";

const CATEGORIES = [
  { value: "all", label: "All" },
  { value: "Politics", label: "Politics" },
  { value: "Crypto", label: "Crypto" },
  { value: "Sports", label: "Sports" },
  { value: "Macro / Finance", label: "Macro / Finance" },
  { value: "Culture", label: "Culture" },
] as const;

const SORTS = [
  { value: "new", label: "Newest" },
  { value: "large", label: "Largest" },
  { value: "strong", label: "Strongest" },
] as const;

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
          <h1 className="text-[22px] font-semibold leading-tight">Signals</h1>
          <p className="text-[12px] text-muted">
            {data.updatedAt ? `Updated ${ago(Math.floor(data.updatedAt / 1000))}` : "Waiting for the first worker run"}
          </p>
        </div>
        <button
          onClick={() => setShowFilters((v) => !v)}
          aria-expanded={showFilters}
          className="relative inline-flex items-center gap-1.5 rounded-lg bg-surface px-3 py-1.5 text-[13px] font-medium"
        >
          <SlidersHorizontal size={15} aria-hidden /> Filters
          {activeFilters > 0 && <span className="num rounded bg-accent px-1 text-[11px] text-accent-ink">{activeFilters}</span>}
        </button>
      </header>

      <Chips label="Market category" options={CATEGORIES} value={category} onChange={setCategory} />

      {showFilters && (
        <section className="space-y-4 rounded-xl bg-surface p-4" aria-label="Filters">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Filters</h2>
            <button onClick={() => setShowFilters(false)} aria-label="Close filters" className="text-muted">
              <X size={18} />
            </button>
          </div>
          <label className="block">
            <span className="flex justify-between text-[13px]">
              <span>Minimum trade size</span>
              <span className="num font-semibold">${vol.toLocaleString("en-US")}</span>
            </span>
            <input type="range" min={0} max={100000} step={1000} value={vol} onChange={(e) => setMinVolume(Number(e.target.value))} className="mt-2 w-full" />
          </label>
          <label className="block">
            <span className="flex justify-between text-[13px]">
              <span>Minimum signal score</span>
              <span className="num font-semibold">{score}</span>
            </span>
            <input type="range" min={0} max={95} step={5} value={score} onChange={(e) => setMinScore(Number(e.target.value))} className="mt-2 w-full" />
          </label>
          <div>
            <span className="text-[13px]">Wallet category</span>
            <div className="mt-2">
              <Chips
                label="Wallet category"
                value={walletCat}
                onChange={setWalletCat}
                options={[
                  { value: "any", label: "Any" },
                  { value: "ELITE", label: "Elite" },
                  { value: "EXPERT", label: "Expert" },
                  { value: "PROFESSIONAL", label: "Professional" },
                ]}
              />
            </div>
          </div>
          <label className="flex items-center justify-between text-[13px]">
            <span>Consensus signals only</span>
            <input type="checkbox" checked={consensusOnly} onChange={(e) => setConsensusOnly(e.target.checked)} className="h-5 w-5 accent-[var(--c-accent)]" />
          </label>
          <div>
            <span className="text-[13px]">Sort by</span>
            <div className="mt-2">
              <Chips label="Sort" options={SORTS} value={sort} onChange={setSort} />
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
              Clear filters
            </button>
          )}
        </section>
      )}

      {loading && data.signals.length === 0 ? (
        <Skeleton />
      ) : failed ? (
        <Empty title="Data could not be loaded" onRetry={reload}>
          Check your connection. If this is a fresh install, the worker has not published data yet.
        </Empty>
      ) : list.length === 0 ? (
        <Empty title={data.signals.length === 0 ? "No signals yet" : "No signals match these filters"}>
          {data.signals.length === 0
            ? "Signals appear when tracked wallets open qualifying positions. Quiet periods are normal: the engine never invents signals."
            : "Lower the minimum size or score, or pick another category."}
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
