import { Users } from "lucide-react";
import type { Signal } from "../types";
import { t } from "../i18n";
import { ago, marketCategory, usd, walletName } from "../utils/format";
import { CategoryBadge } from "./CategoryBadge";
import { Direction } from "./Direction";
import { ScoreGauge } from "./ScoreGauge";

interface Props {
  signal: Signal;
  onOpenWallet: (address: string) => void;
  onOpen: (signal: Signal) => void;
}

export function SignalCard({ signal: s, onOpenWallet, onOpen }: Props) {
  const c = s.consensus && s.consensus.level !== "NONE" ? s.consensus : null;
  return (
    <article className="rounded-xl bg-surface p-3.5">
      <button onClick={() => onOpen(s)} className="block w-full text-left">
        <div className="flex items-start justify-between gap-3">
          <h3 className="line-clamp-2 text-[15px] font-semibold leading-snug">{s.market.question}</h3>
          <ScoreGauge score={s.score} label={t.card.signalScore} />
        </div>
        <div className="mt-1 text-[12px] text-muted">
          {marketCategory(s.market.category)} · {ago(s.tradeTimestamp)}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Direction outcome={s.outcome} price={s.entryPrice} />
          <span className="num text-[15px] font-semibold">{usd(s.usd)}</span>
          {c && (
            <span className="inline-flex items-center gap-1 text-[13px] font-medium text-accent">
              <Users size={14} aria-hidden />
              {t.card.wallets(c.uniqueWallets)} · {t.consensusLevel[c.level]}
            </span>
          )}
        </div>
      </button>
      <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5">
        <button onClick={() => onOpenWallet(s.wallet)} className="flex min-w-0 items-center gap-2 text-left">
          <CategoryBadge category={s.walletCategory} />
          <span className="truncate text-[13px] font-medium">{walletName(s.walletName, s.wallet)}</span>
        </button>
        <span className="num shrink-0 text-[12px] text-muted">{t.card.walletScore(Math.round(s.walletScore))}</span>
      </div>
    </article>
  );
}
