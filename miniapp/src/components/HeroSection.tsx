import { motion } from "motion/react";
import { ArrowUpRight, Users } from "lucide-react";
import type { Signal } from "../types";
import { t } from "../i18n";
import type { Overview } from "../utils/insights";
import { ago, outcomeLabel, signalCategory, signalTitle, usd, walletName } from "../utils/format";
import { CategoryBadge } from "./CategoryBadge";
import { Direction } from "./Direction";
import { ScoreGauge } from "./ScoreGauge";
import { ScrambleText } from "./ScrambleText";

interface Props {
  ov: Overview;
  loading: boolean;
  onOpenSignal: (s: Signal) => void;
}

/** Overview hero: today's activity in one line, then the strongest real signal. */
export function HeroSection({ ov, loading, onOpenSignal }: Props) {
  const top = ov.top;
  const c = top?.consensus && top.consensus.level !== "NONE" ? top.consensus : null;
  return (
    <motion.section
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 200, damping: 28 }}
      className="glass relative overflow-hidden rounded-[28px] p-5"
      aria-labelledby="hero-title"
    >
      <div className="scanline" aria-hidden />
      <div
        aria-hidden
        className="pointer-events-none absolute -right-16 -top-24 h-56 w-56 rounded-full bg-phosphor/10 blur-3xl"
      />
      <h1 id="hero-title" className="text-[28px] font-semibold leading-[1.05] tracking-[-0.035em]">
        <ScrambleText text={t.hero.title} />
      </h1>
      <p className="mt-2 flex flex-wrap gap-x-3 text-[13.5px] text-mint/90">
        <span>{t.hero.last24h(ov.recent.length)}</span>
        {ov.volume24h > 0 && <span className="text-muted">{t.hero.volume24h(usd(ov.volume24h))}</span>}
      </p>

      {top ? (
        <motion.button
          whileTap={{ scale: 0.985 }}
          onClick={() => onOpenSignal(top)}
          className={`mt-5 block w-full rounded-[20px] border bg-bg/50 p-4 text-left ${top.tier === "VERY_STRONG" ? "border-phosphor/30" : "border-line-strong"}`}
        >
          <div className="flex items-center justify-between gap-3 text-[12px]">
            <span className="text-mint">{ov.topIsRecent ? t.hero.topSignal24h : t.hero.topSignalAll}</span>
            <ArrowUpRight size={16} className="shrink-0 text-muted" aria-hidden />
          </div>
          <p className="mt-2 line-clamp-3 text-[19px] font-semibold leading-snug tracking-[-0.02em]">{signalTitle(top)}</p>
          <p className="mt-1 text-[12px] text-muted">
            {signalCategory(top)}
            <span className="mx-1.5 text-line-strong">/</span>
            <span>{ago(top.tradeTimestamp)}</span>
          </p>
          <div className="mt-4 flex items-end justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Direction outcome={top.outcome} label={outcomeLabel(top).text} price={top.entryPrice} size="lg" />
              <span className="num text-[20px] font-semibold tracking-[-0.02em]">{usd(top.usd)}</span>
            </div>
            <ScoreGauge score={top.score} size="lg" label={t.card.signalScore} />
          </div>
          <div className="mt-3 flex min-w-0 items-center gap-2 border-t border-line pt-3 text-[13px]">
            <CategoryBadge category={top.walletCategory} />
            <span className="min-w-0 flex-1 truncate text-ink/85">{walletName(top.walletName, top.wallet)}</span>
            {c && (
              <span className="inline-flex shrink-0 items-center gap-1 text-phosphor">
                <Users size={13} aria-hidden />
                {t.card.wallets(c.uniqueWallets)}
              </span>
            )}
          </div>
        </motion.button>
      ) : loading ? (
        <div className="shimmer mt-5 h-44 rounded-[20px] border border-line" aria-busy="true" aria-label={t.common.loading} />
      ) : (
        <div className="mt-5 rounded-[20px] border border-dashed border-line-strong p-4">
          <p className="font-semibold">{t.hero.emptyTitle}</p>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">{t.hero.emptyText}</p>
        </div>
      )}
    </motion.section>
  );
}
