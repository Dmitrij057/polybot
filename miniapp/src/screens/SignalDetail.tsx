import { motion } from "motion/react";
import { ChevronRight, ExternalLink, Users } from "lucide-react";
import { CategoryBadge } from "../components/CategoryBadge";
import { Direction } from "../components/Direction";
import { ScoreGauge } from "../components/ScoreGauge";
import { Bar, Stat } from "../components/States";
import { WalletAvatar } from "../components/WalletAvatar";
import { openExternal } from "../services/telegram";
import type { Signal } from "../types";
import { t } from "../i18n";
import { ago, dec, eventWhen, outcomeLabel, pct, price, signalCategory, signalTitle, usd, walletName } from "../utils/format";

/** The market question is shown under the match title only when it says more ("Spread: Rockets (-5.5)"). */
function questionAddsInfo(question: string, title: string): boolean {
  const words = (x: string) => x.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const inTitle = new Set(words(title));
  return words(question).some((w) => !inTitle.has(w));
}

const block = "rounded-[20px] border border-line bg-raised/60 p-4";

/** Full signal breakdown. Rendered inside SignalDetailsSheet; shows only fields present in the data. */
export function SignalDetail({ signal: s, onOpenWallet }: { signal: Signal; onOpenWallet: (a: string) => void }) {
  const c = s.consensus;
  const o = outcomeLabel(s);
  const title = signalTitle(s);
  const when = eventWhen(s);
  const tradeDate = new Date(s.tradeTimestamp * 1000).toLocaleString(t.locale, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="space-y-3">
      <header>
        <p className="text-[12px] text-muted">
          {signalCategory(s)}
          <span className="mx-1.5 text-line-strong">/</span>
          {s.kind === "CONSENSUS" ? t.signal.consensusAlert : t.signal.tradeAlert}
          <span className="mx-1.5 text-line-strong">/</span>
          <span>{ago(s.tradeTimestamp)}</span>
        </p>
        <h1 className="mt-1.5 text-[21px] font-semibold leading-snug tracking-[-0.02em]">{title}</h1>
        {questionAddsInfo(s.market.question, title) && <p className="mt-1 text-[13px] text-muted">{s.market.question}</p>}
        {when && (
          <p className="mt-1 text-[12.5px] text-ink/85">
            {t.signal.start}: {when}
          </p>
        )}
        <p className="mt-1 text-[12px] text-muted">{tradeDate}</p>
      </header>

      <section className={`${block} ${s.tier === "VERY_STRONG" ? "edge-glow" : ""}`}>
        <div className="flex items-end justify-between gap-3">
          <div className="space-y-2">
            <Direction outcome={s.outcome} label={o.text} size="lg" />
            {!o.certain && <p className="text-[12px] text-muted">{t.signal.outcomeUncertain}</p>}
            <p className={`text-[12.5px] font-medium ${s.tier === "VERY_STRONG" ? "text-phosphor" : "text-mint"}`}>{t.signal.tierSignal(t.tier[s.tier] ?? s.tier)}</p>
          </div>
          <ScoreGauge score={s.score} size="xl" label={t.card.signalScore} />
        </div>
        <div className="mt-4 grid grid-cols-3 gap-x-3 gap-y-4 border-t border-line pt-4">
          <Stat label={t.signal.entryPrice} value={price(s.entryPrice)} />
          <Stat label={t.signal.tradeSize} value={usd(s.usd)} />
          <Stat label={t.signal.now} value={price(s.context.midpoint)} />
          <Stat label={t.signal.spread} value={s.context.spread === null ? "—" : `${dec(s.context.spread * 100, 1)}${t.units.cent}`} />
          <Stat label={t.signal.depth} value={usd(s.context.liquidityUsd)} />
          <Stat label={t.signal.side} value={t.side[s.side] ?? s.side} tone={s.side === "SELL" ? "no" : undefined} text />
        </div>
      </section>

      <motion.button whileTap={{ scale: 0.985 }} onClick={() => onOpenWallet(s.wallet)} className={`${block} block w-full text-left`}>
        <div className="flex items-center gap-3">
          <WalletAvatar address={s.wallet} category={s.walletCategory} size={40} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{walletName(s.walletName, s.wallet)}</span>
            <span className="mt-0.5 block">
              <CategoryBadge category={s.walletCategory} />
            </span>
          </span>
          <ScoreGauge score={s.walletScore} label={t.signal.walletScore} />
          <ChevronRight size={16} className="shrink-0 text-muted" aria-hidden />
        </div>
        <div className="mt-4 grid grid-cols-3 gap-3 border-t border-line pt-4">
          <Stat label={t.signal.realizedPnl} value={usd(s.walletStats.realizedPnl, true)} tone={s.walletStats.realizedPnl >= 0 ? "yes" : "no"} />
          <Stat label={t.signal.winRate} value={pct(s.walletStats.winRate)} />
          <Stat label={t.signal.closedMarkets} value={s.walletStats.closedMarkets} />
        </div>
      </motion.button>

      {c && c.uniqueWallets > 0 && (
        <section className={`${block} ${c.level !== "NONE" ? "border-phosphor/25" : ""}`}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 font-semibold">
              <Users size={16} className="text-phosphor" aria-hidden />
              {t.consensusLevel[c.level]}
            </h2>
            {c.level !== "NONE" && <ScoreGauge score={c.score} label={t.signal.consensusScore} />}
          </div>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            {t.signal.consensusSummary(c.uniqueWallets, c.outcome === s.outcome && o.certain ? o.text : c.outcome, usd(c.combinedUsd))}
            {c.opposing.uniqueWallets > 0 && t.signal.opposingSummary(c.opposing.uniqueWallets, usd(c.opposing.combinedUsd))}
          </p>
          {c.opposing.combinedUsd > 0 && (
            <div className="mt-3 flex h-1.5 overflow-hidden rounded-full" aria-hidden>
              <span className="bg-yes" style={{ width: `${(c.combinedUsd / (c.combinedUsd + c.opposing.combinedUsd)) * 100}%` }} />
              <span className="flex-1 bg-no/70" />
            </div>
          )}
          <ul className="mt-3 divide-y divide-line">
            {c.participants.map((p) => (
              <li key={p.wallet}>
                <button onClick={() => onOpenWallet(p.wallet)} className="flex min-h-11 w-full items-center gap-2.5 py-2 text-left">
                  <WalletAvatar address={p.wallet} category={p.category} size={28} />
                  <span className="min-w-0 flex-1 truncate text-[14px]">{walletName(p.name, p.wallet)}</span>
                  <span className="num shrink-0 text-[13px] font-medium">
                    {usd(p.usd)} <span className="text-muted">{t.signal.at} {price(p.avgPrice)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={block}>
        <h2 className="font-semibold">{t.signal.whyTitle}</h2>
        <ul className="mt-3 space-y-2.5">
          {Object.entries(s.components).map(([key, comp], i) => (
            <li key={key} className="grid grid-cols-[minmax(0,1fr)_2.25rem] items-center gap-x-3 gap-y-1 text-[13px]">
              <span className="truncate text-muted">{t.signal.components[key] ?? key}</span>
              <span className="num row-span-2 text-right text-ink">{comp.normalized === null ? t.common.na : Math.round(comp.normalized * 100)}</span>
              <Bar value={comp.normalized} tone={(comp.normalized ?? 0) >= 0.8 ? "phosphor" : "mint"} delay={100 + i * 40} />
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[12px] leading-relaxed text-muted">{t.signal.whyNote}</p>
      </section>

      <motion.button
        whileTap={{ scale: 0.98 }}
        onClick={() => openExternal(s.market.url)}
        className="flex min-h-12 w-full items-center justify-center gap-2 rounded-[16px] bg-phosphor font-semibold text-accent-ink shadow-[0_10px_30px_-12px_var(--c-glow)]"
      >
        {t.signal.openPolymarket} <ExternalLink size={16} aria-hidden />
      </motion.button>
    </div>
  );
}
