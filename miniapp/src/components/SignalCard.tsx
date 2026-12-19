import { motion } from "motion/react";
import { ChevronRight, Users } from "lucide-react";
import type { Signal } from "../types";
import { t } from "../i18n";
import { ago, outcomeLabel, signalCategory, signalTitle, usd, walletName } from "../utils/format";
import { CategoryBadge } from "./CategoryBadge";
import { Direction } from "./Direction";
import { reveal } from "./GlassCard";
import { ScoreGauge } from "./ScoreGauge";

interface Props {
  signal: Signal;
  onOpenWallet: (address: string) => void;
  onOpen: (signal: Signal) => void;
  index?: number;
}

/**
 * Feed card. Reading order: score + market (what), direction, size and price
 * (how much), wallet (who), consensus (how many agree).
 */
export function SignalCard({ signal: s, onOpenWallet, onOpen, index = 0 }: Props) {
  const c = s.consensus && s.consensus.level !== "NONE" ? s.consensus : null;
  const veryStrong = s.tier === "VERY_STRONG";
  const o = outcomeLabel(s);
  return (
    <motion.article {...reveal(index)} className={`glass overflow-hidden rounded-[20px] ${veryStrong ? "edge-glow" : ""}`}>
      <motion.button whileTap={{ scale: 0.985 }} onClick={() => onOpen(s)} className="block w-full p-4 pb-3 text-left">
        <div className="flex items-center justify-between gap-3 text-[12px] text-muted">
          <span className="truncate">
            {signalCategory(s)}
            <span className="mx-1.5 text-line-strong">/</span>
            <span>{ago(s.tradeTimestamp)}</span>
          </span>
          <span className={`shrink-0 text-[11.5px] font-medium ${veryStrong ? "text-phosphor" : s.tier === "STRONG" ? "text-mint" : "text-muted"}`}>
            {t.tier[s.tier] ?? s.tier}
          </span>
        </div>
        <div className="mt-2 flex items-start justify-between gap-4">
          <h3 className="line-clamp-2 text-[15.5px] font-semibold leading-snug tracking-[-0.01em]">{signalTitle(s)}</h3>
          <ScoreGauge score={s.score} label={t.card.signalScore} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Direction outcome={s.outcome} label={o.text} price={s.entryPrice} />
          <span className="num text-[17px] font-semibold tracking-[-0.02em]">{usd(s.usd)}</span>
          {s.side === "SELL" && <span className="text-[12px] text-no">{t.side.SELL}</span>}
        </div>
        {!o.certain && <p className="mt-1.5 text-[11.5px] text-muted">{t.signal.outcomeUncertain}</p>}
        {c && (
          <div className="mt-3 flex items-center gap-2 rounded-[12px] border border-phosphor/20 bg-phosphor/[0.06] px-2.5 py-1.5 text-[12.5px]">
            <Users size={14} className="shrink-0 text-phosphor" aria-hidden />
            <span className="font-semibold text-phosphor">{t.card.wallets(c.uniqueWallets)}</span>
            <span className="truncate text-mint/90">{t.consensusLevel[c.level]}</span>
          </div>
        )}
      </motion.button>
      <button
        onClick={() => onOpenWallet(s.wallet)}
        className="flex w-full items-center gap-2 border-t border-line px-4 py-2.5 text-left transition-colors hover:bg-raised"
      >
        <CategoryBadge category={s.walletCategory} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{walletName(s.walletName, s.wallet)}</span>
        <span className="shrink-0 text-[12px] text-muted">{t.card.walletScore(Math.round(s.walletScore))}</span>
        <ChevronRight size={15} className="shrink-0 text-muted" aria-hidden />
      </button>
    </motion.article>
  );
}
