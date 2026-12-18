import { motion } from "motion/react";
import { AlertTriangle, ChevronRight, Users } from "lucide-react";
import { useMemo } from "react";
import { AssetCard } from "../components/crypto/AssetCard";
import { CryptoSignalCard } from "../components/crypto/CryptoSignalCard";
import { ForecastOverview } from "../components/crypto/ForecastOverview";
import { DirectionTag, QualificationTag } from "../components/crypto/Tags";
import { Chips } from "../components/Chips";
import { reveal } from "../components/GlassCard";
import { ScoreGauge } from "../components/ScoreGauge";
import { Empty, SectionTitle, Skeleton, Stat } from "../components/States";
import { t } from "../i18n";
import type { ConsensusEntry, CryptoData, CryptoSignal, CryptoWallet } from "../types/crypto";
import { ago, pct, shortAddr, usd } from "../utils/format";
import { signedPct, sourceName, toSec } from "../utils/cryptoFormat";

export type CryptoView = "forecast" | "market" | "signals" | "smart" | "history";
const VIEWS: ReadonlyArray<{ value: CryptoView; label: string }> = (["forecast", "market", "signals", "smart", "history"] as const).map((value) => ({ value, label: t.crypto.views[value] ?? value }));

interface Props {
  data: CryptoData;
  loading: boolean;
  view: CryptoView;
  onView: (v: CryptoView) => void;
  reload: () => void;
  onOpenSignal: (s: CryptoSignal) => void;
  onOpenWallet: (address: string) => void;
  onOpenForecast: (asset: string) => void;
  onOpenContext: () => void;
}

export const walletTitle = (w: Pick<CryptoWallet, "label" | "address">): string => w.label ?? shortAddr(w.address);

export function CryptoScreen({ data, loading, view, onView, reload, onOpenSignal, onOpenWallet, onOpenForecast, onOpenContext }: Props) {
  const updated = data.forecast?.generatedAt ?? data.market?.generatedAt ?? data.smartMoney?.generatedAt ?? data.signalsUpdatedAt;
  return (
    <div className="space-y-3.5">
      <header className="px-1 pt-1">
        <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.035em]">{t.crypto.title}</h1>
        <p className="mt-0.5 text-[12.5px] text-muted">{updated ? t.crypto.updated(ago(toSec(updated))) : t.crypto.subtitle}</p>
      </header>
      <Chips label={t.crypto.viewsLabel} options={VIEWS} value={view} onChange={onView} />

      {loading && data.forecast === null && data.market === null && data.signals.length === 0 ? (
        <Skeleton rows={3} height="h-40" />
      ) : data.disabled ? (
        <Empty title={t.crypto.disabled.title} onRetry={reload}>
          {t.crypto.disabled.text}
        </Empty>
      ) : view === "forecast" ? (
        <ForecastOverview file={data.forecast} onOpenAsset={onOpenForecast} onOpenContext={onOpenContext} />
      ) : view === "market" ? (
        <MarketView data={data} />
      ) : view === "signals" ? (
        <SignalsView data={data} onOpenSignal={onOpenSignal} />
      ) : view === "smart" ? (
        <SmartView data={data} onOpenWallet={onOpenWallet} />
      ) : (
        <HistoryView data={data} onOpenSignal={onOpenSignal} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function MarketView({ data }: { data: CryptoData }) {
  const m = data.market;
  if (!m || m.assets.length === 0) return <Empty title={t.crypto.market.empty} />;
  return (
    <div className="space-y-3">
      {m.assets.map((a, i) => (
        <AssetCard key={a.asset} a={a} index={i} />
      ))}
      <section className="glass space-y-2.5 rounded-[20px] p-4">
        <SectionTitle>{t.crypto.market.sourcesTitle}</SectionTitle>
        <ul className="space-y-1.5">
          {m.sources.map((s) => {
            const ok = s.okThisRun ?? (s.lastOkAt !== null && (s.lastErrorAt === null || s.lastOkAt > s.lastErrorAt));
            return (
              <li key={s.id} className="flex items-center justify-between gap-3 text-[13px]">
                <span className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${ok ? "bg-phosphor" : "bg-no"}`} aria-hidden />
                  {sourceName(s.id)}
                </span>
                <span className="text-[12px] text-muted">{ok && s.lastOkAt ? t.crypto.market.sourceOk(ago(toSec(s.lastOkAt))) : s.lastOkAt === null && s.lastErrorAt === null ? t.crypto.market.sourceNever : t.crypto.market.sourceFail}</span>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="rounded-[20px] border border-line p-4">
        <h2 className="flex items-center gap-2 text-[14px] font-semibold">
          <AlertTriangle size={15} className="text-warn" aria-hidden /> {t.crypto.market.limitationsTitle}
        </h2>
        <ul className="mt-2 space-y-1.5 text-[12px] leading-relaxed text-muted">
          {m.limitations.map((l) => (
            <li key={l}>{l.replace(/^[a-z_]+:\s*/, "")}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function SignalsView({ data, onOpenSignal }: { data: CryptoData; onOpenSignal: (s: CryptoSignal) => void }) {
  const active = data.signals.filter((s) => s.status === "ACTIVE");
  const cfg = data.market?.config;
  return (
    <div className="space-y-3">
      <SectionTitle aside={t.crypto.signals.shown(active.length)}>{t.crypto.signals.activeTitle}</SectionTitle>
      {active.length === 0 ? (
        <Empty title={t.crypto.signals.emptyTitle}>{t.crypto.signals.emptyText}</Empty>
      ) : (
        <div className="space-y-2.5">
          {active.map((s, i) => (
            <CryptoSignalCard key={s.id} signal={s} onOpen={onOpenSignal} index={i} />
          ))}
        </div>
      )}
      {cfg && <p className="px-1 text-[11.5px] leading-relaxed text-muted">{t.crypto.signals.scoreHint(cfg.minScore, cfg.moderateScore, cfg.strongScore)}</p>}
      <p className="px-1 text-[11.5px] leading-relaxed text-muted">{t.crypto.signals.notAdvice}</p>
    </div>
  );
}

function HistoryView({ data, onOpenSignal }: { data: CryptoData; onOpenSignal: (s: CryptoSignal) => void }) {
  const ended = data.signals.filter((s) => s.status !== "ACTIVE");
  const measured = useMemo(() => data.signals.map((s) => s.outcomes.find((o) => o.horizon === "4h")?.changePct).filter((v): v is number => v !== null && v !== undefined), [data.signals]);
  const hits = measured.filter((v) => v > 0).length;
  const avg = measured.length ? measured.reduce((s, v) => s + v, 0) / measured.length : null;
  return (
    <div className="space-y-3">
      <SectionTitle aside={t.crypto.history.stats(measured.length)}>{t.crypto.history.title}</SectionTitle>
      {measured.length > 0 && (
        <div className="glass rounded-[20px] p-4">
          <div className="grid grid-cols-2 gap-3">
            <Stat label={t.crypto.history.hitRate} value={pct(hits / measured.length)} />
            <Stat label={t.crypto.history.avgMove} value={signedPct(avg)} tone={avg === null ? undefined : avg >= 0 ? "yes" : "no"} />
          </div>
          {measured.length < 30 && <p className="mt-3 text-[11.5px] text-muted">{t.crypto.history.small(measured.length)}</p>}
        </div>
      )}
      {ended.length === 0 ? (
        <Empty title={t.crypto.history.empty} />
      ) : (
        <div className="space-y-2.5">
          {ended.slice(0, 100).map((s, i) => (
            <CryptoSignalCard key={s.id} signal={s} onOpen={onOpenSignal} index={i} />
          ))}
        </div>
      )}
    </div>
  );
}

function SmartView({ data, onOpenWallet }: { data: CryptoData; onOpenWallet: (a: string) => void }) {
  const sm = data.smartMoney;
  if (!sm || sm.watchlistSize === 0) {
    return <Empty title={t.crypto.smart.emptyTitle}>{t.crypto.smart.emptyText}</Empty>;
  }
  const qualified = sm.wallets.filter((w) => w.qualification.status === "SMART_MONEY").length;
  const order = { SMART_MONEY: 0, NOT_QUALIFIED: 1, INSUFFICIENT_HISTORY: 2, NO_DATA: 3 } as const;
  const wallets = [...sm.wallets].sort((a, b) => order[a.qualification.status] - order[b.qualification.status] || b.qualification.score - a.qualification.score);
  const byAddr = new Map(sm.wallets.map((w) => [w.address, w]));
  return (
    <div className="space-y-4">
      <p className="px-1 text-[12.5px] text-muted">{t.crypto.smart.subtitle(sm.watchlistSize, qualified)}</p>

      <section className="space-y-2.5">
        <SectionTitle>{t.crypto.smart.consensusTitle}</SectionTitle>
        {sm.consensus.length === 0 ? (
          <div className="glass rounded-[20px] p-4 text-[13px] text-muted">{t.crypto.smart.consensusEmpty}</div>
        ) : (
          sm.consensus.map((c, i) => <ConsensusCard key={`${c.coin}:${c.side}`} c={c} index={i} onOpenWallet={onOpenWallet} />)
        )}
        <p className="px-1 text-[11.5px] leading-relaxed text-muted">
          {t.crypto.smart.consensusRule(sm.criteria.consensusMinParticipants ?? 3, pct(sm.criteria.consensusMinAgreement ?? 0.7))}
        </p>
      </section>

      <section className="space-y-2.5">
        <SectionTitle aside={String(wallets.length)}>{t.crypto.smart.walletsTitle}</SectionTitle>
        <ol className="space-y-2">
          {wallets.map((w, i) => (
            <motion.li key={w.address} {...reveal(i)}>
              <motion.button whileTap={{ scale: 0.985 }} onClick={() => onOpenWallet(w.address)} className="glass flex w-full items-center gap-3 rounded-[18px] p-3.5 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{walletTitle(w)}</span>
                  <span className="mt-1 block">
                    <QualificationTag status={w.qualification.status} />
                  </span>
                  <span className="mt-1 block truncate text-[12px] text-muted">
                    {t.crypto.smart.accountValue}: <span className="num">{usd(w.account?.accountValue ?? w.stats?.accountValue ?? null)}</span> · {t.crypto.smart.positions(w.account?.positionsTotal ?? w.account?.positions.length ?? 0)}
                  </span>
                </span>
                {w.qualification.status !== "NO_DATA" && <ScoreGauge score={w.qualification.score} />}
                <ChevronRight size={16} className="shrink-0 text-muted" aria-hidden />
              </motion.button>
            </motion.li>
          ))}
        </ol>
      </section>

      <section className="space-y-2.5">
        <SectionTitle>{t.crypto.smart.eventsTitle}</SectionTitle>
        {sm.events.length === 0 ? (
          <div className="glass rounded-[20px] p-4 text-[13px] text-muted">{t.crypto.smart.eventsEmpty}</div>
        ) : (
          <ul className="glass divide-y divide-line rounded-[20px]">
            {sm.events.slice(0, 30).map((e) => {
              const w = byAddr.get(e.wallet);
              return (
                <li key={e.id}>
                  <button onClick={() => onOpenWallet(e.wallet)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-[13px]">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{w ? walletTitle(w) : shortAddr(e.wallet)}</span>
                      <span className="mt-0.5 block truncate text-[12.5px]">
                        <span className="text-muted">{t.crypto.smart.event[e.type]}</span> <span className={e.side === "LONG" ? "text-yes" : "text-no"}>{t.crypto.side[e.side]}</span>{" "}
                        <span className="font-medium">{e.coin}</span>
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="num block text-[12.5px]">{usd(e.notionalUsd)}</span>
                      <span className="mt-0.5 block text-[11.5px] text-muted">{ago(toSec(e.detectedAt))}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <p className="px-1 text-[11.5px] leading-relaxed text-muted">{t.crypto.smart.footnote}</p>
    </div>
  );
}

function ConsensusCard({ c, index, onOpenWallet }: { c: ConsensusEntry; index: number; onOpenWallet: (a: string) => void }) {
  const isC = c.status === "CONSENSUS";
  return (
    <motion.article {...reveal(index)} className={`glass rounded-[20px] p-4 ${isC ? "border-phosphor/25" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-[19px] font-semibold tracking-[-0.02em]">{c.coin}</h3>
            <DirectionTag direction={c.side} />
          </div>
          <p className={`mt-1.5 flex items-center gap-1.5 text-[12.5px] font-medium ${isC ? "text-phosphor" : "text-muted"}`}>
            <Users size={14} aria-hidden /> {t.crypto.consensus.status[c.status]} · {t.crypto.consensus.participants(c.participants.length)}
          </p>
        </div>
        {isC && <ScoreGauge score={c.score} label={t.common.score} />}
      </div>
      <div className="mt-3 grid grid-cols-3 gap-3 border-t border-line pt-3">
        <Stat label={t.crypto.consensus.agreement} value={pct(c.agreement)} />
        <Stat label={t.crypto.consensus.combined} value={usd(c.combinedNotionalUsd)} />
        <Stat label={t.crypto.consensus.freshLabel} value={c.freshParticipants} />
      </div>
      <ul className="mt-3 space-y-1">
        {c.participants.map((p) => (
          <li key={p.entity}>
            <button onClick={() => onOpenWallet(p.wallets[0] as string)} className="flex w-full items-center justify-between gap-3 text-[12.5px]">
              <span className="truncate">{p.label ?? shortAddr(p.wallets[0] as string)}</span>
              <span className="num shrink-0 text-muted">
                {usd(p.notionalUsd)}
                {p.conviction !== null && ` · ${pct(p.conviction)}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {c.opposing.length > 0 && <p className="mt-2 text-[12px] text-no">{t.crypto.consensus.opposing(c.opposing.length)}</p>}
      {c.excluded.length > 0 && (
        <p className="mt-1 text-[11.5px] text-muted">
          {t.crypto.consensus.excludedTitle}: {c.excluded.map((e) => `${e.label ?? shortAddr(e.entity)} (${t.crypto.consensus.excluded[e.reason]})`).join(", ")}
        </p>
      )}
      {isC && c.firstDetectedAt && <p className="mt-1 text-[11.5px] text-muted">{t.crypto.consensus.since(ago(toSec(c.firstDetectedAt)).replace(" назад", ""))}</p>}
    </motion.article>
  );
}

