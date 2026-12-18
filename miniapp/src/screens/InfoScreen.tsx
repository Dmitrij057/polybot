import type { ReactNode } from "react";
import type { AppData, GroupStats, Horizon } from "../types";
import { pct, pp } from "../utils/format";
import type { InfoPage } from "./ProfileScreen";

const HORIZONS: Array<{ id: Horizon; label: string }> = [
  { id: "h1", label: "1 h" },
  { id: "h6", label: "6 h" },
  { id: "h24", label: "24 h" },
  { id: "close", label: "Close" },
];

function Prose({ children }: { children: ReactNode }) {
  return <div className="max-w-prose space-y-3 text-[14px] leading-relaxed [&_h2]:mt-5 [&_h2]:font-semibold [&_li]:ml-4 [&_li]:list-disc [&_ul]:space-y-1">{children}</div>;
}

function WeightTable({ weights, labels }: { weights: Record<string, number> | undefined; labels: Record<string, string> }) {
  if (!weights) return null;
  const total = Object.values(weights).reduce((a, b) => a + b, 0) || 1;
  return (
    <table className="w-full text-[13px]">
      <tbody>
        {Object.entries(weights).map(([k, v]) => (
          <tr key={k} className="border-b border-line last:border-0">
            <td className="py-1.5">{labels[k] ?? k}</td>
            <td className="num py-1.5 text-right font-semibold">{Math.round((v / total) * 100)}%</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StatsTable({ title, rows }: { title: string; rows: Record<Horizon, GroupStats> | undefined }) {
  if (!rows) return null;
  return (
    <section className="rounded-xl bg-surface p-4">
      <h2 className="font-semibold">{title}</h2>
      <table className="mt-2 w-full text-[13px]">
        <thead>
          <tr className="text-[11px] text-muted">
            <th className="py-1 text-left font-normal">Horizon</th>
            <th className="text-right font-normal">n</th>
            <th className="text-right font-normal">Avg</th>
            <th className="text-right font-normal">Median</th>
            <th className="text-right font-normal">Up</th>
          </tr>
        </thead>
        <tbody>
          {HORIZONS.map((h) => {
            const g = rows[h.id];
            return (
              <tr key={h.id} className="num border-t border-line">
                <td className="py-1.5">{h.label}</td>
                <td className="text-right">{g.count}</td>
                <td className={`text-right ${(g.avgChangePp ?? 0) >= 0 ? "text-yes" : "text-no"}`}>{g.sufficient ? pp(g.avgChangePp) : "—"}</td>
                <td className="text-right">{g.sufficient ? pp(g.medianChangePp) : "—"}</td>
                <td className="text-right">{g.sufficient ? pct(g.positiveShare) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export function InfoScreen({ page, data }: { page: InfoPage; data: AppData }) {
  const cfg = data.status?.config;
  if (page === "smart-money")
    return (
      <Prose>
        <h1 className="text-[20px] font-semibold">How smart money is selected</h1>
        <p>
          The worker loads the top Polymarket wallets by all-time profit, all-time volume and monthly profit, removes duplicates and analyses each wallet's
          closed positions. Only realized results are used; open (unrealized) profit is never mixed in.
        </p>
        <h2>Wallet score, 0–100</h2>
        <WeightTable
          weights={cfg?.walletWeights}
          labels={{ realizedPnl: "Realized PnL (log scale)", winRate: "Win rate, confidence-adjusted", roi: "ROI on capital", closedMarkets: "Number of closed markets", stability: "Stability across months", recent90d: "Last 90 days", activity: "Recent activity" }}
        />
        <p>
          Win rate uses the lower bound of a 95% confidence interval, so 9 wins out of 10 counts for less than 180 out of 200. A metric the API does not provide is
          marked unavailable and the remaining weights are rescaled, with a penalty for missing data.
        </p>
        <h2>Categories</h2>
        <ul>
          <li>Elite: high score, a long record (at least {Math.round((cfg?.minClosedMarkets ?? 20) * 2.5)} closed markets), consistent months and no reliance on one big win.</li>
          <li>Expert: strong score and positive realized results.</li>
          <li>Professional: positive results with less certainty.</li>
          <li>Unverified: fewer than {cfg?.minClosedMarkets ?? 20} closed markets, losses, or profit concentrated in a single market.</li>
        </ul>
      </Prose>
    );
  if (page === "consensus")
    return (
      <Prose>
        <h1 className="text-[20px] font-semibold">How consensus is measured</h1>
        <p>
          Consensus appears when at least {cfg?.minConsensusWallets ?? 2} qualified wallets buy the same outcome of the same market within {cfg?.consensusWindowHours ?? 24} hours.
        </p>
        <ul>
          <li>Each wallet is one vote. Repeated buys by the same wallet are merged.</li>
          <li>Wallet quality, combined size and how close together the trades were all raise the score.</li>
          <li>Qualified wallets buying the other side, or selling this outcome, lower it.</li>
          <li>A wallet trading both sides counts only on the side where it put more money.</li>
        </ul>
        <h2>Levels</h2>
        <ul>
          <li>Emerging: 2 or more wallets, score 40+.</li>
          <li>Strong: 3 or more wallets, score 60+, little opposition.</li>
          <li>Very strong: 4 or more wallets, score 75+, almost no opposition.</li>
        </ul>
        <p>Volume alone never upgrades the level: two wallets with very large trades stay at Emerging.</p>
      </Prose>
    );
  if (page === "signal-score")
    return (
      <Prose>
        <h1 className="text-[20px] font-semibold">How the signal score works</h1>
        <p>Every qualifying trade gets a deterministic score from 0 to 100 that rates the quality of the trade we observed.</p>
        <WeightTable
          weights={cfg?.signalWeights}
          labels={{ walletQuality: "Wallet score", tradeSize: "Trade size", relativeSize: "Size vs. the wallet's usual position", priceZone: "Entry price zone", spread: "Bid–ask spread", liquidity: "Order book depth", consensus: "Consensus score", freshness: "How recent the trade is", priceDrift: "Price move since the entry" }}
        />
        <ul>
          <li>{cfg?.tiers.moderate ?? 50}–{(cfg?.tiers.strong ?? 65) - 1}: Moderate (shown in the app only)</li>
          <li>{cfg?.tiers.strong ?? 65}–{(cfg?.tiers.veryStrong ?? 80) - 1}: Strong</li>
          <li>{cfg?.tiers.veryStrong ?? 80}–100: Very strong</li>
        </ul>
        <p>
          Telegram alerts are sent from {cfg?.minSignalScore ?? 65} points. Trades must be at least ${(cfg?.minTradeUsd ?? 2000).toLocaleString("en-US")} at a price between {cfg?.minEntryPrice ?? 0.05} and {cfg?.maxEntryPrice ?? 0.95}.
        </p>
        <p>The score is not a probability that the outcome wins.</p>
      </Prose>
    );
  if (page === "performance") {
    const s = data.performance;
    return (
      <div className="space-y-3">
        <h1 className="text-[20px] font-semibold">Signal performance</h1>
        <p className="max-w-prose text-[13px] text-muted">
          Price change of the signalled outcome token, in percentage points, from the market midpoint at signal time. Mark-to-market before fees, not realized profit.
          Figures appear once a group has at least {s?.minSample ?? 10} observations.
        </p>
        {!s ? (
          <p className="text-[14px]">No measurements yet. The first ones arrive one hour after the first signal.</p>
        ) : (
          <>
            <StatsTable title="All signals" rows={s.horizons} />
            <StatsTable title="Consensus signals" rows={s.consensus} />
            <StatsTable title="Single-wallet signals" rows={s.nonConsensus} />
            {Object.entries(s.byTier).map(([tier, rows]) => (
              <StatsTable key={tier} title={`Tier: ${tier.replace("_", " ").toLowerCase()}`} rows={rows} />
            ))}
            {Object.entries(s.byWalletCategory).map(([c, rows]) => (
              <StatsTable key={c} title={`Wallet category: ${c.toLowerCase()}`} rows={rows} />
            ))}
            {Object.entries(s.byMarketCategory).map(([c, rows]) => (
              <StatsTable key={c} title={`Market: ${c}`} rows={rows} />
            ))}
            <p className="text-[12px] text-muted">
              {s.resolvedSignals} signals resolved · {s.unavailableObservations} observations unavailable or without liquidity.
            </p>
          </>
        )}
      </div>
    );
  }
  return (
    <Prose>
      <h1 className="text-[20px] font-semibold">Disclaimer</h1>
      <p>
        Приложение предоставляет аналитическую информацию на основе публичных данных Polymarket. Информация не является инвестиционной рекомендацией. Историческая
        результативность не гарантирует будущих результатов. Пользователь самостоятельно принимает решения.
      </p>
      <p>
        This app provides analytics based on public Polymarket data. It is not investment advice. Past performance does not guarantee future results. You make your
        own decisions.
      </p>
      <p>The service never connects to your wallet, never holds funds and never places trades.</p>
    </Prose>
  );
}
