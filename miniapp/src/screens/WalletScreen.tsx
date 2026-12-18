import { motion } from "motion/react";
import { Check, Copy, ExternalLink, Star } from "lucide-react";
import { useState } from "react";
import { CategoryBadge } from "../components/CategoryBadge";
import { Chips } from "../components/Chips";
import { Direction } from "../components/Direction";
import { GlassCard } from "../components/GlassCard";
import { PnlChart } from "../components/PnlChart";
import { ScoreGauge } from "../components/ScoreGauge";
import { SignalCard } from "../components/SignalCard";
import { Bar, Empty, SectionTitle, Stat } from "../components/States";
import { WalletAvatar } from "../components/WalletAvatar";
import { haptic, openExternal } from "../services/telegram";
import type { AppData, Period, Signal } from "../types";
import { t, translateReason } from "../i18n";
import { ago, int, pct, shortAddr, usd, walletName } from "../utils/format";

interface Props {
  address: string;
  data: AppData;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onOpenWallet: (a: string) => void;
  onOpenSignal: (s: Signal) => void;
}

const PERIOD_OPTIONS = (["30d", "90d", "365d", "all"] as const).map((value) => ({ value, label: t.wallet.periodsShort[value] ?? value }));

export function WalletScreen({ address, data, isFavorite, onToggleFavorite, onOpenWallet, onOpenSignal }: Props) {
  const [period, setPeriod] = useState<Period>("all");
  const [copied, setCopied] = useState(false);
  const d = data.walletDetails[address];
  const row = data.wallets.find((w) => w.address === address);
  const category = d?.score.category ?? row?.category;
  const signals = data.signals.filter((s) => s.wallet === address || s.consensus?.participants.some((p) => p.wallet === address)).slice(0, 10);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      haptic();
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable */
    }
  };

  const identity = (
    <div className="flex items-center gap-3">
      <WalletAvatar address={address} image={row?.profileImage} category={category} size={56} />
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[22px] font-semibold leading-tight tracking-[-0.025em]">{walletName(d?.name ?? row?.name ?? null, address)}</h1>
        <button onClick={copy} className="num mt-0.5 inline-flex max-w-full items-center gap-1.5 text-[12px] text-muted" aria-label={t.wallet.copyAddress}>
          <span className="truncate">{shortAddr(address)}</span>
          {copied ? <Check size={13} className="text-phosphor" aria-hidden /> : <Copy size={12} aria-hidden />}
          <span className="sr-only" role="status">
            {copied ? t.wallet.copied : ""}
          </span>
        </button>
      </div>
      <motion.button
        whileTap={{ scale: 0.92 }}
        onClick={onToggleFavorite}
        aria-pressed={isFavorite}
        aria-label={isFavorite ? t.wallet.inFavorites : t.wallet.addFavorite}
        className={`grid h-11 w-11 shrink-0 place-items-center rounded-[14px] border transition-colors ${
          isFavorite ? "border-phosphor/40 bg-phosphor/10 text-phosphor" : "border-line bg-raised text-muted"
        }`}
      >
        <Star size={18} aria-hidden fill={isFavorite ? "currentColor" : "none"} />
      </motion.button>
    </div>
  );

  if (!d) {
    return (
      <div className="space-y-4">
        <GlassCard radius="hero" className="p-5" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
          {identity}
        </GlassCard>
        <Empty title={t.wallet.noProfileTitle}>{t.wallet.noProfileText}</Empty>
        <button
          onClick={() => openExternal(`https://polymarket.com/profile/${address}`)}
          className="glass flex min-h-12 w-full items-center justify-center gap-2 rounded-[16px] text-[14px] font-medium"
        >
          {t.wallet.viewPolymarket} <ExternalLink size={15} aria-hidden />
        </button>
      </div>
    );
  }

  const p = d.stats[period];
  const decided = p.wins + p.losses;
  const quality: Array<[string, string]> = [];
  if (d.stability !== null) quality.push([t.wallet.stability, pct(d.stability)]);
  if (d.positiveMonthsRatio !== null) quality.push([t.wallet.positiveMonths, pct(d.positiveMonthsRatio)]);
  if (d.topMarketShare !== null) quality.push([t.wallet.topMarketShare, pct(d.topMarketShare)]);
  if (d.medianPositionUsd !== null) quality.push([t.wallet.medianPosition, usd(d.medianPositionUsd)]);

  return (
    <div className="space-y-3">
      <GlassCard
        radius="hero"
        glow={d.score.category === "ELITE"}
        className="relative overflow-hidden p-5"
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 220, damping: 28 }}
      >
        <div aria-hidden className="pointer-events-none absolute -right-20 -top-20 h-56 w-56 rounded-full bg-phosphor/10 blur-3xl" />
        {identity}
        <div className="mt-5 flex items-end justify-between gap-3 border-t border-line pt-4">
          <div className="min-w-0">
            <p className="text-[12px] text-muted">{t.wallet.score}</p>
            <div className="mt-2">
              <CategoryBadge category={d.score.category} />
            </div>
          </div>
          <ScoreGauge score={d.score.score} size="xl" label={t.wallet.score} />
        </div>
        {d.score.reasons.length > 0 && (
          <p className="mt-3 text-[12px] leading-relaxed text-muted">{t.wallet.notes(d.score.reasons.map(translateReason).join("; "))}</p>
        )}
      </GlassCard>

      <Chips label={t.smartMoney.periodLabel} options={PERIOD_OPTIONS} value={period} onChange={setPeriod} variant="segmented" />

      <div className="grid grid-cols-2 gap-2.5">
        <GlassCard className="col-span-2 p-4">
          <p className="text-[12px] text-muted">{t.wallet.realizedPnl}</p>
          <p className={`num mt-1.5 text-[32px] font-semibold leading-none tracking-[-0.035em] ${p.realizedPnl >= 0 ? "text-yes" : "text-no"}`}>{usd(p.realizedPnl, true)}</p>
          <p className="num mt-2 text-[12px] text-muted">
            {t.wallet.roi} {p.roi === null ? t.common.na : pct(p.roi, 1)}
          </p>
        </GlassCard>
        <GlassCard className="p-4">
          <Stat label={t.wallet.winRate} value={pct(p.winRate)} />
          <div className="mt-3">
            <Bar value={p.winRate} tone="phosphor" />
          </div>
        </GlassCard>
        <GlassCard className="p-4">
          <Stat label={t.wallet.winsLosses} value={`${p.wins} / ${p.losses}`} />
          {decided > 0 && (
            <div className="mt-3 flex h-1.5 overflow-hidden rounded-full" aria-hidden>
              <span className="bg-yes" style={{ width: `${(p.wins / decided) * 100}%` }} />
              <span className="flex-1 bg-no/70" />
            </div>
          )}
        </GlassCard>
        <GlassCard className="col-span-2 grid grid-cols-3 gap-x-3 gap-y-4 p-4">
          <Stat label={t.wallet.closedMarkets} value={p.closedMarkets} />
          <Stat label={t.wallet.openPositions} value={d.openPositions ?? "—"} />
          <Stat label={t.wallet.lastActive} value={ago(d.lastActivityTs)} text />
          <Stat label={t.wallet.leaderboardPnl} value={usd(d.leaderboard.pnl, true)} />
          <Stat label={t.wallet.volumeShares} value={d.leaderboard.volume === null ? "—" : int(d.leaderboard.volume)} />
        </GlassCard>
      </div>
      {(p.limited || d.historyTruncated) && <p className="px-1 text-[12px] leading-relaxed text-muted">{t.wallet.truncated}</p>}

      <GlassCard className="p-4">
        <SectionTitle>{t.wallet.monthlyTitle}</SectionTitle>
        <div className="mt-3">
          <PnlChart data={d.monthlyPnl} />
        </div>
      </GlassCard>

      <GlassCard className="p-4">
        <SectionTitle aside={`${Math.round(d.score.dataCompleteness * 100)}%`}>{t.wallet.breakdownTitle}</SectionTitle>
        <ul className="mt-3 space-y-2.5">
          {Object.entries(d.score.components).map(([k, c], i) => (
            <li key={k} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-[13px]">
              <span className="truncate text-muted">{t.wallet.components[k] ?? k}</span>
              <span className="num row-span-2 text-right text-ink">
                {c.normalized === null ? t.common.na : Math.round(c.normalized * 100)}
                <span className="ml-1 text-[11px] text-muted">×{c.weight}</span>
              </span>
              <Bar value={c.normalized} tone={(c.normalized ?? 0) >= 0.8 ? "phosphor" : "mint"} delay={100 + i * 40} />
            </li>
          ))}
        </ul>
      </GlassCard>

      <GlassCard className="p-4">
        <SectionTitle>{t.wallet.qualityTitle}</SectionTitle>
        <div className="mt-3">
          <Bar value={d.score.dataCompleteness} tone="mint" />
          <p className="mt-2 text-[12px] text-muted">{t.wallet.completeness(Math.round(d.score.dataCompleteness * 100))}</p>
        </div>
        {quality.length > 0 && (
          <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-4 border-t border-line pt-4">
            {quality.map(([label, value]) => (
              <Stat key={label} label={label} value={value} />
            ))}
          </div>
        )}
      </GlassCard>

      <section className="space-y-2.5 pt-2">
        <SectionTitle aside={signals.length > 0 ? signals.length : undefined}>{t.wallet.recentSignals}</SectionTitle>
        {signals.length === 0 ? (
          <p className="text-[13px] text-muted">{t.wallet.noSignals}</p>
        ) : (
          signals.map((s, i) => <SignalCard key={s.id} index={i} signal={s} onOpenWallet={onOpenWallet} onOpen={onOpenSignal} />)
        )}
      </section>

      <GlassCard className="p-4">
        <SectionTitle>{t.wallet.tradeHistory}</SectionTitle>
        {d.recentTrades.length === 0 ? (
          <p className="mt-1 text-[13px] text-muted">{t.wallet.noTrades}</p>
        ) : (
          <ol className="relative mt-3 space-y-0">
            {d.recentTrades.map((tr, i) => (
              <li key={`${tr.ts}-${i}`} className="relative flex gap-3 pb-3 last:pb-0">
                <span className="relative flex w-3 shrink-0 justify-center" aria-hidden>
                  <span className={`mt-1.5 h-2 w-2 rounded-full ${tr.side === "BUY" ? "bg-yes" : "bg-no"}`} />
                  {i < d.recentTrades.length - 1 && <span className="absolute bottom-[-6px] top-4 w-px bg-line-strong" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-1 text-[13.5px]">{tr.title ?? t.wallet.unknownMarket}</span>
                  <span className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
                    <span className="flex items-center gap-2">
                      <span className={tr.side === "BUY" ? "text-yes" : "text-no"}>{tr.side === "BUY" ? t.wallet.bought : t.wallet.sold}</span>
                      <Direction outcome={tr.outcome} price={tr.price} />
                    </span>
                    <span className="num">
                      {usd(tr.usd)}
                      <span className="mx-1.5 text-line-strong">/</span>
                      {ago(tr.ts)}
                    </span>
                  </span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </GlassCard>

      <motion.button
        whileTap={{ scale: 0.98 }}
        onClick={() => openExternal(`https://polymarket.com/profile/${address}`)}
        className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[16px] bg-phosphor font-semibold text-accent-ink shadow-[0_10px_30px_-12px_var(--c-glow)]"
      >
        {t.wallet.openProfile} <ExternalLink size={16} aria-hidden />
      </motion.button>
    </div>
  );
}
