import { motion } from "motion/react";
import { Star } from "lucide-react";
import type { Period, WalletRow } from "../types";
import { t } from "../i18n";
import { pct, usd, walletName } from "../utils/format";
import { CategoryBadge } from "./CategoryBadge";
import { reveal } from "./GlassCard";
import { ScoreGauge } from "./ScoreGauge";
import { WalletAvatar } from "./WalletAvatar";

interface Props {
  wallet: WalletRow;
  rank: number;
  period: Period;
  favorite: boolean;
  onOpen: (address: string) => void;
  index: number;
}

/** Leaderboard card. Tier is visible at a glance: elite glows, expert has a mint ring, unverified is dashed and dimmer. */
export function WalletCard({ wallet: w, rank, period, favorite, onOpen, index }: Props) {
  const p = w.periods[period];
  const elite = w.category === "ELITE";
  const dim = w.category === "UNVERIFIED";
  return (
    <motion.li {...reveal(index)}>
      <motion.button
        whileTap={{ scale: 0.985 }}
        onClick={() => onOpen(w.address)}
        aria-label={`${t.smartMoney.rank(rank)}: ${walletName(w.name, w.address)}`}
        className={`glass block w-full rounded-[20px] p-3.5 text-left ${elite ? "edge-glow" : ""} ${dim ? "opacity-80" : ""}`}
      >
        <div className="flex items-center gap-3">
          <span className={`num w-6 shrink-0 text-center text-[13px] font-semibold ${rank <= 3 ? "text-phosphor" : "text-muted"}`}>{rank}</span>
          <WalletAvatar address={w.address} image={w.profileImage} category={w.category} size={40} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-[15px] font-semibold">{walletName(w.name, w.address)}</span>
              {favorite && <Star size={13} className="shrink-0 text-phosphor" fill="currentColor" aria-label={t.common.favorite} />}
            </span>
            <span className="mt-1 flex items-center gap-2 text-[11.5px] text-muted">
              <CategoryBadge category={w.category} />
            </span>
          </span>
          <ScoreGauge score={w.score} label={t.smartMoney.colScore} />
        </div>
        <div className="mt-3 grid grid-cols-[1.35fr_1fr_1fr_0.9fr] gap-2 border-t border-line pt-3">
          <span className="min-w-0">
            <span className="block text-[11px] text-muted">{t.smartMoney.colPnl}</span>
            <span className={`num block truncate text-[14px] font-semibold ${p.realizedPnl >= 0 ? "text-yes" : "text-no"}`}>{usd(p.realizedPnl, true)}</span>
          </span>
          <span className="min-w-0">
            <span className="block text-[11px] text-muted">{t.smartMoney.colWin}</span>
            <span className="num block text-[14px] font-semibold">{pct(p.winRate)}</span>
          </span>
          <span className="min-w-0">
            <span className="block text-[11px] text-muted">{t.wallet.roi}</span>
            <span className={`num block text-[14px] font-semibold ${p.roi === null ? "text-muted" : p.roi >= 0 ? "text-ink" : "text-no"}`}>
              {p.roi === null ? t.common.na : pct(p.roi, 1)}
            </span>
          </span>
          <span className="min-w-0 text-right">
            <span className="block text-[11px] text-muted">{t.smartMoney.colClosed}</span>
            <span className="num block text-[14px] font-semibold">
              {p.closedMarkets}
              {p.limited ? "*" : ""}
            </span>
          </span>
        </div>
      </motion.button>
    </motion.li>
  );
}
