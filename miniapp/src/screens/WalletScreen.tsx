import { ExternalLink, Star } from "lucide-react";
import { useState } from "react";
import { CategoryBadge } from "../components/CategoryBadge";
import { Chips } from "../components/Chips";
import { Direction } from "../components/Direction";
import { MonthlyBars } from "../components/MonthlyBars";
import { ScoreGauge } from "../components/ScoreGauge";
import { SignalCard } from "../components/SignalCard";
import { Empty, Stat } from "../components/States";
import { openExternal } from "../services/telegram";
import type { AppData, Period, Signal } from "../types";
import { ago, pct, usd, walletName } from "../utils/format";

const SCORE_LABEL: Record<string, string> = {
  realizedPnl: "Realized PnL",
  winRate: "Win rate (confidence-adjusted)",
  roi: "ROI",
  closedMarkets: "Closed markets",
  stability: "Stability",
  recent90d: "Last 90 days",
  activity: "Recent activity",
};

interface Props {
  address: string;
  data: AppData;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onOpenWallet: (a: string) => void;
  onOpenSignal: (s: Signal) => void;
}

export function WalletScreen({ address, data, isFavorite, onToggleFavorite, onOpenWallet, onOpenSignal }: Props) {
  const [period, setPeriod] = useState<Period>("all");
  const d = data.walletDetails[address];
  const row = data.wallets.find((w) => w.address === address);
  const signals = data.signals.filter((s) => s.wallet === address || s.consensus?.participants.some((p) => p.wallet === address)).slice(0, 10);

  const header = (
    <header className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="truncate text-[20px] font-semibold">{walletName(d?.name ?? row?.name ?? null, address)}</h1>
        <p className="num truncate text-[12px] text-muted">{address}</p>
      </div>
      <button
        onClick={onToggleFavorite}
        aria-pressed={isFavorite}
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium ${isFavorite ? "bg-accent text-accent-ink" : "bg-surface"}`}
      >
        <Star size={15} aria-hidden fill={isFavorite ? "currentColor" : "none"} />
        {isFavorite ? "In favorites" : "Add to favorites"}
      </button>
    </header>
  );

  if (!d) {
    return (
      <div className="space-y-4">
        {header}
        <Empty title="No detailed profile for this wallet">Detailed profiles are published for the top 100 scored wallets.</Empty>
        <button onClick={() => openExternal(`https://polymarket.com/profile/${address}`)} className="text-[14px] font-medium underline">
          View on Polymarket
        </button>
      </div>
    );
  }

  const p = d.stats[period];
  return (
    <div className="space-y-4">
      {header}

      <section className="rounded-xl bg-surface p-4">
        <div className="flex items-center justify-between">
          <CategoryBadge category={d.score.category} />
          <ScoreGauge score={d.score.score} size="lg" label="Wallet score" />
        </div>
        {d.score.reasons.length > 0 && <p className="mt-2 text-[12px] text-muted">Notes: {d.score.reasons.join("; ")}.</p>}
        <div className="mt-3">
          <Chips label="Period" options={[{ value: "30d", label: "30d" }, { value: "90d", label: "90d" }, { value: "365d", label: "365d" }, { value: "all", label: "All time" }]} value={period} onChange={setPeriod} />
        </div>
        <div className="mt-3 grid grid-cols-3 gap-3">
          <Stat label="Realized PnL" value={usd(p.realizedPnl, true)} tone={p.realizedPnl >= 0 ? "yes" : "no"} />
          <Stat label="Win rate" value={pct(p.winRate)} />
          <Stat label="ROI" value={p.roi === null ? "n/a" : pct(p.roi, 1)} />
          <Stat label="Closed markets" value={p.closedMarkets} />
          <Stat label="Wins / losses" value={`${p.wins} / ${p.losses}`} />
          <Stat label="Open positions" value={d.openPositions ?? "—"} />
          <Stat label="Leaderboard PnL" value={usd(d.leaderboard.pnl, true)} />
          <Stat label="Volume, shares" value={d.leaderboard.volume === null ? "—" : Math.round(d.leaderboard.volume).toLocaleString("en-US")} />
          <Stat label="Last active" value={ago(d.lastActivityTs)} />
        </div>
        {(p.limited || d.historyTruncated) && <p className="mt-3 text-[12px] text-muted">Only the most recent closed positions were analysed; older history is not included.</p>}
      </section>

      <section className="rounded-xl bg-surface p-4">
        <h2 className="mb-2 font-semibold">Monthly realized PnL</h2>
        <MonthlyBars data={d.monthlyPnl} />
      </section>

      <section className="rounded-xl bg-surface p-4">
        <h2 className="font-semibold">Score breakdown</h2>
        <ul className="mt-2 space-y-1.5">
          {Object.entries(d.score.components).map(([k, c]) => (
            <li key={k} className="flex items-center gap-3 text-[13px]">
              <span className="w-44 shrink-0 text-muted">{SCORE_LABEL[k] ?? k}</span>
              <span className="h-1.5 flex-1 overflow-hidden rounded bg-line">
                {c.normalized !== null && <span className="block h-full rounded bg-ink" style={{ width: `${Math.round(c.normalized * 100)}%` }} />}
              </span>
              <span className="num w-14 text-right text-muted">{c.normalized === null ? "n/a" : `${Math.round(c.normalized * 100)} ×${c.weight}`}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[12px] text-muted">Data completeness {Math.round(d.score.dataCompleteness * 100)}%.</p>
      </section>

      <section>
        <h2 className="mb-2 font-semibold">Recent signals</h2>
        {signals.length === 0 ? (
          <p className="text-[13px] text-muted">No signals from this wallet in the current feed.</p>
        ) : (
          <div className="space-y-2">
            {signals.map((s) => (
              <SignalCard key={s.id} signal={s} onOpenWallet={onOpenWallet} onOpen={onOpenSignal} />
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl bg-surface p-4">
        <h2 className="font-semibold">Trade history</h2>
        {d.recentTrades.length === 0 ? (
          <p className="mt-1 text-[13px] text-muted">No recent trades returned by the API.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {d.recentTrades.map((t, i) => (
              <li key={`${t.ts}-${i}`} className="py-2">
                <p className="line-clamp-1 text-[13px]">{t.title ?? "Unknown market"}</p>
                <div className="mt-1 flex items-center justify-between text-[12px] text-muted">
                  <span className="flex items-center gap-2">
                    <span className={t.side === "BUY" ? "text-yes" : "text-no"}>{t.side === "BUY" ? "Bought" : "Sold"}</span>
                    <Direction outcome={t.outcome} price={t.price} />
                  </span>
                  <span className="num">
                    {usd(t.usd)} · {ago(t.ts)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <button onClick={() => openExternal(`https://polymarket.com/profile/${address}`)} className="flex w-full items-center justify-center gap-2 rounded-xl bg-ink py-3 font-semibold text-bg">
        Open profile on Polymarket <ExternalLink size={16} aria-hidden />
      </button>
    </div>
  );
}
