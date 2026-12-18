import { Check, ExternalLink, X } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { DirectionTag, QualificationTag } from "../components/crypto/Tags";
import { ScoreGauge } from "../components/ScoreGauge";
import { Empty, Stat } from "../components/States";
import { t } from "../i18n";
import { openExternal } from "../services/telegram";
import type { CriterionCheck, CryptoData } from "../types/crypto";
import { ago, dec, int, pct, usd } from "../utils/format";
import { coinSize, priceUsd, toSec } from "../utils/cryptoFormat";
import { walletTitle } from "./CryptoScreen";

const block = "rounded-[20px] border border-line bg-raised/60 p-4";

function checkValue(c: CriterionCheck): string {
  if (c.value === null) return c.code === "profitFactor" && c.ok ? t.crypto.wallet.noLosses : "—";
  switch (c.code) {
    case "realizedPnl":
      return usd(c.value, true);
    case "maxDrawdown":
    case "positiveMonths":
      return pct(c.value);
    case "profitFactor":
      return dec(c.value, 2);
    default:
      return int(c.value);
  }
}
function checkThreshold(c: CriterionCheck): string {
  const v = c.code === "realizedPnl" ? usd(c.threshold) : c.code === "maxDrawdown" || c.code === "positiveMonths" ? pct(c.threshold) : c.code === "profitFactor" ? dec(c.threshold, 2) : int(c.threshold);
  return `${c.op === "min" ? "≥" : "≤"} ${v}`;
}

/** Wallet Details: verdict with every criterion, track record, open positions, repeated actions, recent changes. */
export function CryptoWalletScreen({ address, data }: { address: string; data: CryptoData }) {
  const w = data.smartMoney?.wallets.find((x) => x.address === address);
  const [allPositions, setAllPositions] = useState(false);
  if (!w) return <Empty title={t.crypto.wallet.notFound} />;
  const positions = [...(w.account?.positions ?? [])].sort((a, b) => b.positionValue - a.positionValue);
  const shownPositions = allPositions ? positions : positions.slice(0, 10);
  const s = w.stats;
  const events = (data.smartMoney?.events ?? []).filter((e) => e.wallet === address).slice(0, 20);
  const groups: Array<{ kind: "sample" | "performance"; title: string }> = [
    { kind: "sample", title: t.crypto.wallet.sample },
    { kind: "performance", title: t.crypto.wallet.performance },
  ];
  return (
    <div className="space-y-3">
      <header className="px-1">
        <p className="text-[12px] text-muted">{t.crypto.wallet.title} · Hyperliquid</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
          <h1 className="truncate text-[24px] font-semibold leading-tight tracking-[-0.03em]">{walletTitle(w)}</h1>
          <QualificationTag status={w.qualification.status} />
        </div>
        <p className="num mt-1 break-all text-[11.5px] text-muted">{w.address}</p>
        {w.note && <p className="mt-1 text-[12.5px] text-muted">{w.note}</p>}
        {w.error && <p className="mt-1.5 text-[12px] text-warn">{t.crypto.wallet.error}</p>}
      </header>

      <section className={block}>
        <div className="flex items-end justify-between gap-3">
          <h2 className="font-semibold">{t.crypto.wallet.qualification}</h2>
          {w.qualification.status !== "NO_DATA" && <ScoreGauge score={w.qualification.score} size="lg" />}
        </div>
        {w.qualification.checks.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-muted">{t.crypto.wallet.statsPending}</p>
        ) : (
          groups.map((g) => (
            <div key={g.kind} className="mt-3">
              <p className="text-[11.5px] uppercase tracking-wide text-muted">{g.title}</p>
              <ul className="mt-1.5 space-y-1.5">
                {w.qualification.checks
                  .filter((c) => c.kind === g.kind)
                  .map((c) => (
                    <li key={c.code} className="flex items-center gap-2 text-[13px]">
                      {c.ok ? <Check size={15} className="shrink-0 text-phosphor" aria-label="ok" /> : <X size={15} className="shrink-0 text-no" aria-label="нет" />}
                      <span className="min-w-0 flex-1 truncate">{t.crypto.wallet.checks[c.code]}</span>
                      <span className="num shrink-0 font-medium">{checkValue(c)}</span>
                      <span className="num w-[84px] shrink-0 whitespace-nowrap text-right text-[11.5px] text-muted">{checkThreshold(c)}</span>
                    </li>
                  ))}
              </ul>
            </div>
          ))
        )}
      </section>

      {s && (
        <section className={block}>
          <h2 className="font-semibold">
            {s.fillsTruncated ? t.crypto.wallet.statsTitleCovered(Math.max(1, s.fillCoverageDays ?? 0)) : t.crypto.wallet.statsTitle(s.lookbackDays)}
          </h2>
          <div className="mt-3 grid grid-cols-3 gap-x-3 gap-y-4">
            <Stat label={t.crypto.wallet.realizedPnl} value={usd(s.realizedPnl, true)} tone={s.realizedPnl >= 0 ? "yes" : "no"} />
            <Stat label={t.crypto.wallet.winRate} value={pct(s.winRate)} />
            <Stat label={t.crypto.wallet.profitFactor} value={s.profitFactor === null ? "—" : dec(s.profitFactor, 2)} />
            <Stat label={t.crypto.wallet.closedTrades} value={int(s.closedTrades)} />
            <Stat label={t.crypto.wallet.maxDrawdown} value={pct(s.maxDrawdown)} tone={s.maxDrawdown !== null && s.maxDrawdown > 0.3 ? "no" : undefined} />
            <Stat label={t.crypto.wallet.months} value={s.months.length ? `${s.positiveMonths}/${s.months.length}` : "—"} />
            <Stat label={t.crypto.wallet.allTimePnl} value={usd(s.allTimePnl, true)} tone={s.allTimePnl === null ? undefined : s.allTimePnl >= 0 ? "yes" : "no"} />
            <Stat label={t.crypto.smart.accountValue} value={usd(w.account?.accountValue ?? s.accountValue)} />
            <Stat label={t.crypto.wallet.fees} value={usd(s.fees)} />
          </div>
          {s.fillsTruncated && <p className="mt-3 text-[11.5px] text-warn">{t.crypto.wallet.truncated}</p>}
          <p className="mt-2 text-[11.5px] text-muted">{t.crypto.smart.footnote}</p>
        </section>
      )}

      <section className={block}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-semibold">{t.crypto.wallet.positionsTitle}</h2>
          {positions.length > 0 && <span className="num text-[12px] text-muted">{w.account?.positionsTotal ?? positions.length}</span>}
        </div>
        {positions.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-muted">{t.crypto.wallet.noPositions}</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {shownPositions.map((p) => {
              const opened = w.openedAt[p.coin];
              return (
                <li key={p.coin} className="border-t border-line pt-3 first:border-t-0 first:pt-0">
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2">
                      <span className="text-[16px] font-semibold">{p.coin}</span>
                      <DirectionTag direction={p.size > 0 ? "LONG" : "SHORT"} />
                    </span>
                    <span className="num font-semibold">{usd(p.positionValue)}</span>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-3">
                    <Stat label={t.crypto.wallet.size} value={coinSize(p.size)} />
                    <Stat label={t.crypto.wallet.entry} value={priceUsd(p.entryPx)} />
                    <Stat label={t.crypto.wallet.upnl} value={usd(p.unrealizedPnl, true)} tone={p.unrealizedPnl === null ? undefined : p.unrealizedPnl >= 0 ? "yes" : "no"} />
                    <Stat label={t.crypto.wallet.leverage} value={p.leverage === null ? "—" : `×${p.leverage}`} />
                    <Stat label={t.crypto.wallet.liq} value={priceUsd(p.liquidationPx)} />
                    <Stat label={t.crypto.wallet.opened} value={opened ? ago(toSec(opened)) : t.crypto.wallet.openedUnknown} text />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {positions.length > 10 && (
          <button onClick={() => setAllPositions((v) => !v)} className="mt-3 min-h-9 w-full rounded-[12px] border border-line text-[13px] font-medium text-mint">
            {allPositions ? t.crypto.wallet.showTop : t.crypto.wallet.showAll(positions.length)}
          </button>
        )}
      </section>

      {w.patterns.length > 0 && (
        <section className={block}>
          <h2 className="font-semibold">{t.crypto.wallet.patternsTitle}</h2>
          <ul className="mt-2 space-y-1.5 text-[13px]">
            {w.patterns.slice(0, 10).map((p) => (
              <li key={`${p.coin}:${p.kind}`} className="flex items-center justify-between gap-3">
                <span>
                  {t.crypto.wallet.pattern[p.kind]} {p.coin} · <span className="text-muted">{t.crypto.wallet.orders(p.orders)}</span>
                </span>
                <span className="num shrink-0 text-muted">{usd(p.notionalUsd)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {events.length > 0 && (
        <section className={block}>
          <h2 className="font-semibold">{t.crypto.smart.eventsTitle}</h2>
          <ul className="mt-2 space-y-1.5 text-[13px]">
            {events.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-3">
                <span>
                  {t.crypto.smart.event[e.type]} <span className={e.side === "LONG" ? "text-yes" : "text-no"}>{t.crypto.side[e.side]}</span> {e.coin}
                </span>
                <span className="num shrink-0 text-muted">
                  {usd(e.notionalUsd)} · {ago(toSec(e.detectedAt))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <motion.button
        whileTap={{ scale: 0.97 }}
        onClick={() => openExternal(`https://app.hyperliquid.xyz/explorer/address/${w.address}`)}
        className="glass inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[16px] text-[14px] font-medium"
      >
        <ExternalLink size={16} aria-hidden /> {t.crypto.wallet.explorer}
      </motion.button>
    </div>
  );
}
