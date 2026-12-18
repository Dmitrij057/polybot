import { ExternalLink } from "lucide-react";
import { CategoryBadge } from "../components/CategoryBadge";
import { Direction } from "../components/Direction";
import { ScoreGauge } from "../components/ScoreGauge";
import { Stat } from "../components/States";
import { openExternal } from "../services/telegram";
import type { Signal } from "../types";
import { ago, LEVEL_LABEL, pct, price, TIER_LABEL, usd, walletName } from "../utils/format";

const COMPONENT_LABEL: Record<string, string> = {
  walletQuality: "Wallet quality",
  tradeSize: "Trade size",
  relativeSize: "Size vs. wallet's usual",
  priceZone: "Entry price zone",
  spread: "Spread",
  liquidity: "Liquidity",
  consensus: "Consensus",
  freshness: "Freshness",
  priceDrift: "Price move since entry",
};

export function SignalDetail({ signal: s, onOpenWallet }: { signal: Signal; onOpenWallet: (a: string) => void }) {
  const c = s.consensus;
  return (
    <div className="space-y-4">
      <header>
        <p className="text-[12px] text-muted">
          {s.market.category} · {s.kind === "CONSENSUS" ? "Consensus alert" : "Trade alert"} · {ago(s.tradeTimestamp)}
        </p>
        <h1 className="mt-1 text-[20px] font-semibold leading-snug">{s.market.question}</h1>
      </header>

      <section className="rounded-xl bg-surface p-4">
        <div className="flex items-center justify-between">
          <Direction outcome={s.outcome} />
          <ScoreGauge score={s.score} size="lg" label="Signal score" />
        </div>
        <p className="mt-1 text-right text-[12px] text-muted">{TIER_LABEL[s.tier]} signal</p>
        <div className="mt-3 grid grid-cols-3 gap-3">
          <Stat label="Entry price" value={price(s.entryPrice)} />
          <Stat label="Trade size" value={usd(s.usd)} />
          <Stat label="Now (mid)" value={price(s.context.midpoint)} />
          <Stat label="Spread" value={s.context.spread === null ? "—" : `${(s.context.spread * 100).toFixed(1)}¢`} />
          <Stat label="Depth ±5¢" value={usd(s.context.liquidityUsd)} />
          <Stat label="Side" value={s.side} />
        </div>
      </section>

      <button onClick={() => onOpenWallet(s.wallet)} className="block w-full rounded-xl bg-surface p-4 text-left">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CategoryBadge category={s.walletCategory} />
            <span className="font-semibold">{walletName(s.walletName, s.wallet)}</span>
          </span>
          <ScoreGauge score={s.walletScore} label="Wallet score" />
        </div>
        <div className="mt-3 grid grid-cols-3 gap-3">
          <Stat label="Realized PnL" value={usd(s.walletStats.realizedPnl, true)} tone={s.walletStats.realizedPnl >= 0 ? "yes" : "no"} />
          <Stat label="Win rate" value={pct(s.walletStats.winRate)} />
          <Stat label="Closed markets" value={s.walletStats.closedMarkets} />
        </div>
      </button>

      {c && c.uniqueWallets > 0 && (
        <section className="rounded-xl bg-surface p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">{LEVEL_LABEL[c.level]}</h2>
            {c.level !== "NONE" && <ScoreGauge score={c.score} label="Consensus score" />}
          </div>
          <p className="mt-1 text-[13px] text-muted">
            {c.uniqueWallets} smart wallet{c.uniqueWallets === 1 ? "" : "s"} bought {c.outcome ?? "this outcome"} for {usd(c.combinedUsd)} in total.
            {c.opposing.uniqueWallets > 0 && ` ${c.opposing.uniqueWallets} took the other side (${usd(c.opposing.combinedUsd)}).`}
          </p>
          <ul className="mt-3 divide-y divide-line">
            {c.participants.map((p) => (
              <li key={p.wallet}>
                <button onClick={() => onOpenWallet(p.wallet)} className="flex w-full items-center justify-between py-2 text-left">
                  <span className="flex min-w-0 items-center gap-2">
                    <CategoryBadge category={p.category} />
                    <span className="truncate text-[14px]">{walletName(p.name, p.wallet)}</span>
                  </span>
                  <span className="num shrink-0 text-[14px] font-medium">
                    {usd(p.usd)} <span className="text-muted">@ {price(p.avgPrice)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="rounded-xl bg-surface p-4">
        <h2 className="font-semibold">Why this score</h2>
        <ul className="mt-2 space-y-1.5">
          {Object.entries(s.components).map(([key, comp]) => (
            <li key={key} className="flex items-center gap-3 text-[13px]">
              <span className="w-40 shrink-0 text-muted">{COMPONENT_LABEL[key] ?? key}</span>
              <span className="h-1.5 flex-1 overflow-hidden rounded bg-line">
                {comp.normalized !== null && <span className="block h-full rounded bg-ink" style={{ width: `${Math.round(comp.normalized * 100)}%` }} />}
              </span>
              <span className="num w-10 text-right text-muted">{comp.normalized === null ? "n/a" : Math.round(comp.normalized * 100)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[12px] text-muted">The score rates the quality of an observed trade. It is not the probability that this outcome wins.</p>
      </section>

      <button onClick={() => openExternal(s.market.url)} className="flex w-full items-center justify-center gap-2 rounded-xl bg-ink py-3 font-semibold text-bg">
        Open on Polymarket <ExternalLink size={16} aria-hidden />
      </button>
    </div>
  );
}
