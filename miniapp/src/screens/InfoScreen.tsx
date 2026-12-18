import type { ReactNode } from "react";
import { t } from "../i18n";
import type { AppData, GroupStats, Horizon } from "../types";
import { dec, int, marketCategory, pct, pp } from "../utils/format";

const usdInt = (v: number) => `$${int(v)}`;
import type { InfoPage } from "./ProfileScreen";

const HORIZONS: Horizon[] = ["h1", "h6", "h24", "close"];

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
            <th className="py-1 text-left font-normal">{t.info.performance.colHorizon}</th>
            <th className="text-right font-normal">{t.info.performance.colCount}</th>
            <th className="text-right font-normal">{t.info.performance.colAvg}</th>
            <th className="text-right font-normal">{t.info.performance.colMedian}</th>
            <th className="text-right font-normal">{t.info.performance.colUp}</th>
          </tr>
        </thead>
        <tbody>
          {HORIZONS.map((h) => {
            const g = rows[h];
            return (
              <tr key={h} className="num border-t border-line">
                <td className="py-1.5">{t.info.performance.horizons[h]}</td>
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
  if (page === "smart-money") {
    const m = t.info.smartMoney;
    return (
      <Prose>
        <h1 className="text-[20px] font-semibold">{m.title}</h1>
        <p>{m.intro}</p>
        <h2>{m.scoreTitle}</h2>
        <WeightTable weights={cfg?.walletWeights} labels={m.weights} />
        <p>{m.winRateNote}</p>
        <h2>{m.categoriesTitle}</h2>
        <ul>
          {m.categories(cfg?.minClosedMarkets ?? 20).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Prose>
    );
  }
  if (page === "consensus") {
    const c = t.info.consensus;
    return (
      <Prose>
        <h1 className="text-[20px] font-semibold">{c.title}</h1>
        <p>{c.intro(cfg?.minConsensusWallets ?? 2, cfg?.consensusWindowHours ?? 24)}</p>
        <ul>
          {c.rules.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <h2>{c.levelsTitle}</h2>
        <ul>
          {c.levels.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p>{c.volumeNote}</p>
      </Prose>
    );
  }
  if (page === "signal-score") {
    const g = t.info.signalScore;
    return (
      <Prose>
        <h1 className="text-[20px] font-semibold">{g.title}</h1>
        <p>{g.intro}</p>
        <WeightTable weights={cfg?.signalWeights} labels={g.weights} />
        <ul>
          {g.tiers(cfg?.tiers.moderate ?? 50, cfg?.tiers.strong ?? 65, cfg?.tiers.veryStrong ?? 80).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p>{g.thresholds(cfg?.minSignalScore ?? 65, usdInt(cfg?.minTradeUsd ?? 2000), dec(cfg?.minEntryPrice ?? 0.05, 2), dec(cfg?.maxEntryPrice ?? 0.95, 2))}</p>
        <p>{g.notProbability}</p>
      </Prose>
    );
  }
  if (page === "performance") {
    const s = data.performance;
    const P = t.info.performance;
    return (
      <div className="space-y-3">
        <h1 className="text-[20px] font-semibold">{P.title}</h1>
        <p className="max-w-prose text-[13px] text-muted">{P.intro(s?.minSample ?? 10)}</p>
        {!s ? (
          <p className="text-[14px]">{P.empty}</p>
        ) : (
          <>
            <StatsTable title={P.all} rows={s.horizons} />
            <StatsTable title={P.consensus} rows={s.consensus} />
            <StatsTable title={P.single} rows={s.nonConsensus} />
            {Object.entries(s.byTier).map(([tier, rows]) => (
              <StatsTable key={tier} title={P.byTier((t.tier[tier] ?? tier).toLowerCase())} rows={rows} />
            ))}
            {Object.entries(s.byWalletCategory).map(([c, rows]) => (
              <StatsTable key={c} title={P.byWallet((t.walletCategory[c] ?? c).toLowerCase())} rows={rows} />
            ))}
            {Object.entries(s.byMarketCategory).map(([c, rows]) => (
              <StatsTable key={c} title={P.byMarket(marketCategory(c))} rows={rows} />
            ))}
            <p className="text-[12px] text-muted">{P.footer(s.resolvedSignals, s.unavailableObservations)}</p>
          </>
        )}
      </div>
    );
  }
  const d = t.info.disclaimer;
  return (
    <Prose>
      <h1 className="text-[20px] font-semibold">{d.title}</h1>
      {d.paragraphs.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </Prose>
  );
}
