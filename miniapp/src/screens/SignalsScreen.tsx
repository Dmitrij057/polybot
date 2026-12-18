import { motion } from "motion/react";
import { Activity, Crown, Gauge, SlidersHorizontal, Users, Wallet } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { AnimatedNumber } from "../components/AnimatedNumber";
import { BottomSheet } from "../components/BottomSheet";
import { Chips } from "../components/Chips";
import { HeroSection } from "../components/HeroSection";
import { MetricCard } from "../components/MetricCard";
import { SignalCard } from "../components/SignalCard";
import { Bar, Empty, SectionTitle, Skeleton } from "../components/States";
import { Range, Toggle } from "../components/Toggle";
import type { Settings } from "../hooks/useSettings";
import { haptic } from "../services/telegram";
import type { AppData, Signal, WalletCategory } from "../types";
import { t } from "../i18n";
import { hasConsensus, overview } from "../utils/insights";
import { int, marketCategory, pp, usd } from "../utils/format";

type CategoryFilter = "all" | "Politics" | "Crypto" | "Sports" | "Macro / Finance" | "Culture";
type Sort = "new" | "large" | "strong";

const CATEGORIES: ReadonlyArray<{ value: CategoryFilter; label: string }> = [
  { value: "all", label: t.signals.allCategories },
  ...(["Politics", "Crypto", "Sports", "Macro / Finance", "Culture"] as const).map((value) => ({ value, label: marketCategory(value) })),
];

const SORTS: ReadonlyArray<{ value: Sort; label: string }> = (["new", "large", "strong"] as const).map((value) => ({ value, label: t.signals.sort[value] }));

const fmtInt = (v: number) => int(v);
const fmtUsd = (v: number) => usd(v);

interface Props {
  data: AppData;
  loading: boolean;
  failed: boolean;
  settings: Settings;
  reload: () => void;
  onOpenWallet: (a: string) => void;
  onOpenSignal: (s: Signal) => void;
}

/** Hourly signal counts over the last 24 hours (real timestamps). */
function HourlyBars({ hourly }: { hourly: number[] }) {
  const max = Math.max(1, ...hourly);
  return (
    <figure>
      <div className="flex h-12 items-end gap-[3px]" role="img" aria-label={t.metrics.hourlyAria}>
        {hourly.map((n, i) => (
          <motion.span
            key={i}
            className={`flex-1 rounded-[2px] ${n > 0 ? (i >= 21 ? "bg-phosphor" : "bg-emerald/70") : "bg-line"}`}
            initial={{ scaleY: 0 }}
            animate={{ scaleY: 1 }}
            transition={{ type: "spring", stiffness: 260, damping: 26, delay: 0.2 + i * 0.012 }}
            style={{ height: n > 0 ? `${18 + (n / max) * 82}%` : "6%", transformOrigin: "bottom" }}
          />
        ))}
      </div>
      <figcaption className="mt-1.5 flex justify-between text-[10.5px] text-muted">
        <span>{t.metrics.hoursAgo24}</span>
        <span>{t.metrics.now}</span>
      </figcaption>
    </figure>
  );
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

  const ov = useMemo(() => overview(data), [data]);

  const list = useMemo(() => {
    const filtered = data.signals.filter(
      (s) =>
        (category === "all" || s.market.category === category) &&
        s.usd >= vol &&
        s.score >= score &&
        (walletCat === "any" || s.walletCategory === walletCat) &&
        (!consensusOnly || hasConsensus(s)),
    );
    const by: Record<Sort, (a: Signal, b: Signal) => number> = {
      new: (a, b) => b.tradeTimestamp - a.tradeTimestamp,
      large: (a, b) => b.usd - a.usd,
      strong: (a, b) => b.score - a.score,
    };
    return filtered.sort(by[sort]);
  }, [data.signals, category, vol, score, walletCat, consensusOnly, sort]);

  const activeFilters = (vol > 0 ? 1 : 0) + (score > 0 ? 1 : 0) + (walletCat !== "any" ? 1 : 0) + (consensusOnly ? 1 : 0);
  const closeFilters = useCallback(() => setShowFilters(false), []);

  const status = data.status;
  const perf = data.performance;
  const perf24 = perf?.horizons.h24;

  return (
    <div className="space-y-4">
      <HeroSection ov={ov} loading={loading && data.signals.length === 0} onOpenSignal={onOpenSignal} />

      {!failed && (
        <section className="grid grid-cols-2 gap-2.5" aria-label={t.hero.title}>
          <MetricCard
            index={0}
            className="col-span-2"
            label={t.metrics.signals24h}
            icon={<Activity size={15} aria-hidden />}
            value={<AnimatedNumber value={ov.recent.length} format={fmtInt} />}
            hint={ov.volume24h > 0 ? t.metrics.volumeHint(ov.recent.length) : undefined}
          >
            <HourlyBars hourly={ov.hourly} />
          </MetricCard>

          <MetricCard
            index={1}
            label={t.metrics.qualified}
            icon={<Wallet size={15} aria-hidden />}
            value={status ? <AnimatedNumber value={status.qualifiedWallets} format={fmtInt} /> : "—"}
            hint={status ? t.metrics.ofTracked(status.trackedWallets) : undefined}
          >
            {status && status.trackedWallets > 0 && <Bar value={status.qualifiedWallets / status.trackedWallets} tone="phosphor" delay={300} />}
          </MetricCard>

          <MetricCard
            index={2}
            label={t.metrics.consensus}
            icon={<Users size={15} aria-hidden />}
            value={<AnimatedNumber value={ov.consensusCount} format={fmtInt} />}
            hint={t.metrics.consensusHint(data.signals.length)}
          >
            {data.signals.length > 0 && <Bar value={ov.consensusCount / data.signals.length} delay={360} />}
          </MetricCard>

          <MetricCard
            index={3}
            label={t.metrics.topTier}
            icon={<Crown size={15} aria-hidden />}
            value={<AnimatedNumber value={ov.elite + ov.expert} format={fmtInt} />}
            hint={data.wallets.length > 0 ? t.metrics.topTierHint(ov.elite, ov.expert) : undefined}
          >
            {data.wallets.length > 0 && (
              <div className="flex h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
                <span className="bg-phosphor" style={{ width: `${(ov.elite / data.wallets.length) * 100}%` }} />
                <span className="bg-mint/70" style={{ width: `${(ov.expert / data.wallets.length) * 100}%` }} />
              </div>
            )}
          </MetricCard>

          {perf24 && perf24.sufficient ? (
            <MetricCard
              index={4}
              label={t.metrics.performance}
              icon={<Gauge size={15} aria-hidden />}
              value={<span className={(perf24.avgChangePp ?? 0) >= 0 ? "text-yes" : "text-no"}>{pp(perf24.avgChangePp)}</span>}
              hint={t.metrics.performanceHint(perf24.count)}
            />
          ) : (
            <MetricCard
              index={4}
              label={t.metrics.performance}
              icon={<Gauge size={15} aria-hidden />}
              value={<span className="font-sans text-[18px] tracking-[-0.01em] text-muted">{t.metrics.collecting}</span>}
              hint={t.metrics.collectingHint(perf24?.count ?? 0, perf?.minSample ?? 10)}
            >
              <Bar value={Math.min(1, (perf24?.count ?? 0) / (perf?.minSample ?? 10))} delay={420} />
            </MetricCard>
          )}

          {ov.volume24h > 0 && (
            <MetricCard
              index={5}
              className="col-span-2"
              label={t.metrics.volume}
              value={<AnimatedNumber value={ov.volume24h} format={fmtUsd} />}
            />
          )}
        </section>
      )}

      <section className="space-y-3 pt-2" aria-labelledby="feed-title">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 id="feed-title" className="text-[20px] font-semibold tracking-[-0.02em]">
              {t.feed.title}
            </h2>
            {data.signals.length > 0 && <p className="text-[12px] text-muted">{t.feed.shown(list.length)}</p>}
          </div>
          <motion.button
            whileTap={{ scale: 0.95 }}
            onClick={() => {
              haptic();
              setShowFilters(true);
            }}
            aria-expanded={showFilters}
            aria-haspopup="dialog"
            className="glass inline-flex min-h-10 items-center gap-2 rounded-[14px] px-3.5 text-[13px] font-medium"
          >
            <SlidersHorizontal size={15} aria-hidden /> {t.signals.filters}
            {activeFilters > 0 && (
              <span className="num grid h-5 min-w-5 place-items-center rounded-full bg-phosphor px-1 text-[11px] font-semibold text-accent-ink">{activeFilters}</span>
            )}
          </motion.button>
        </div>

        <Chips label={t.signals.categoryLabel} options={CATEGORIES} value={category} onChange={setCategory} />
        <Chips label={t.signals.sortBy} options={SORTS} value={sort} onChange={setSort} variant="segmented" />

        {loading && data.signals.length === 0 ? (
          <Skeleton />
        ) : failed ? (
          <Empty title={t.signals.loadFailedTitle} onRetry={reload}>
            {t.signals.loadFailedText}
          </Empty>
        ) : list.length === 0 ? (
          <Empty title={data.signals.length === 0 ? t.signals.emptyTitle : t.signals.noMatchTitle}>
            {data.signals.length === 0 ? t.signals.emptyText : t.signals.noMatchText}
          </Empty>
        ) : (
          <div className="space-y-2.5">
            {list.map((s, i) => (
              <SignalCard key={s.id} index={i} signal={s} onOpenWallet={onOpenWallet} onOpen={onOpenSignal} />
            ))}
          </div>
        )}
      </section>

      <BottomSheet open={showFilters} onClose={closeFilters} title={t.signals.filters}>
        <div className="space-y-5 pt-1">
          <Range label={t.signals.minTradeSize} value={vol} display={`$${int(vol)}`} min={0} max={100000} step={1000} onChange={setMinVolume} />
          <Range label={t.signals.minSignalScore} value={score} display={String(score)} min={0} max={95} step={5} onChange={setMinScore} />
          <div className="space-y-2">
            <SectionTitle>{t.signals.walletCategory}</SectionTitle>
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
          <Toggle label={t.signals.consensusOnly} checked={consensusOnly} onChange={setConsensusOnly} />
          {activeFilters > 0 && (
            <button
              onClick={() => {
                haptic();
                setMinVolume(0);
                setMinScore(0);
                setWalletCat("any");
                setConsensusOnly(false);
              }}
              className="min-h-11 w-full rounded-[14px] border border-line-strong text-[14px] font-medium text-muted"
            >
              {t.signals.clearFilters}
            </button>
          )}
        </div>
      </BottomSheet>
    </div>
  );
}
