import { ScoreGauge } from "../components/ScoreGauge";
import { Bar, Empty, Stat } from "../components/States";
import { DirectionTag, StatusTag, StrengthLabel } from "../components/crypto/Tags";
import { t } from "../i18n";
import type { CryptoData } from "../types/crypto";
import { ago } from "../utils/format";
import { dateTime, priceUsd, signedPct, sourceName, toSec } from "../utils/cryptoFormat";

const block = "rounded-[20px] border border-line bg-raised/60 p-4";

/** Signal Details: what was detected, why (factor by factor), how it was scored and what happened next. */
export function CryptoSignalScreen({ id, data }: { id: string; data: CryptoData }) {
  const s = data.signals.find((x) => x.id === id);
  if (!s) return <Empty title={t.crypto.signals.emptyTitle} />;
  const cfg = data.market?.config;
  const active = s.status === "ACTIVE";
  return (
    <div className="space-y-3">
      <header className="px-1">
        <p className="text-[12px] text-muted">
          {t.crypto.timeframeLong[s.timeframe]}
          <span className="mx-1.5 text-line-strong">/</span>
          {ago(toSec(s.detectedAt))}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
          <h1 className="text-[30px] font-semibold leading-none tracking-[-0.035em]">{s.asset}</h1>
          <DirectionTag direction={s.direction} size="lg" />
          <StatusTag status={s.status} />
        </div>
      </header>

      <section className={`${block} ${active && s.strength === "STRONG" ? "edge-glow" : ""}`}>
        <div className="flex items-end justify-between gap-3">
          <div>
            <p className="text-[12px] text-muted">{t.crypto.signals.score}</p>
            <div className="mt-1">
              <StrengthLabel strength={s.strength} />
            </div>
          </div>
          <ScoreGauge score={s.score} size="xl" label={t.crypto.signals.score} />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-4 border-t border-line pt-4">
          <Stat label={t.crypto.signals.detectedPrice} value={priceUsd(s.detectedPrice)} hint={sourceName(s.priceSource)} />
          <Stat label={t.crypto.signals.detected} value={dateTime(s.detectedAt)} text />
          <Stat label={t.crypto.signals.timeframe} value={t.crypto.timeframeLong[s.timeframe]} text />
          {active ? (
            <Stat label={t.crypto.signals.validUntil} value={dateTime(s.validUntil)} text hint={t.crypto.signals.confirmations(s.confirmations)} />
          ) : (
            <Stat label={t.crypto.signals.ended} value={dateTime(s.endedAt)} text hint={s.statusReason ? t.crypto.statusReason[s.statusReason] : undefined} />
          )}
          <Stat label={t.crypto.signals.invalidation} value={priceUsd(s.invalidationPrice)} tone="no" />
        </div>
      </section>

      <section className={block}>
        <h2 className="font-semibold">{t.crypto.signals.factorsTitle}</h2>
        <ul className="mt-3 space-y-3.5">
          {s.factors.map((f, i) => (
            <li key={f.id}>
              <div className="flex items-center justify-between gap-3 text-[13px]">
                <span className="font-medium">
                  {t.crypto.factor[f.id]}{" "}
                  <span className={`text-[11.5px] ${f.role === "against" ? "text-no" : f.role === "neutral" ? "text-muted" : "text-mint"}`}>· {t.crypto.factorRole[f.role]}</span>
                </span>
                <span className={`num shrink-0 font-semibold ${f.points < 0 ? "text-no" : "text-ink"}`}>
                  {f.points > 0 ? "+" : f.points < 0 ? "−" : ""}
                  {Math.abs(f.points).toFixed(1).replace(".", ",")}
                </span>
              </div>
              <div className="mt-1.5">
                <Bar value={f.strength} tone={f.role === "against" ? "no" : "mint"} delay={i * 60} />
              </div>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">{f.explanation}</p>
            </li>
          ))}
        </ul>
        {s.unavailableFactors.length > 0 && (
          <p className="mt-3 border-t border-line pt-3 text-[12px] text-muted">
            {t.crypto.signals.unavailable}: {s.unavailableFactors.map((id) => t.crypto.factor[id]).join(", ")}
          </p>
        )}
      </section>

      <section className={block}>
        <h2 className="font-semibold">{t.crypto.signals.explanationTitle}</h2>
        <ul className="mt-2 list-disc space-y-1.5 pl-4 text-[12.5px] leading-relaxed text-muted">
          {s.explanation.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {cfg && <p className="mt-3 text-[11.5px] leading-relaxed text-muted">{t.crypto.signals.scoreHint(cfg.minScore, cfg.moderateScore, cfg.strongScore)}</p>}
      </section>

      <section className={block}>
        <h2 className="font-semibold">{t.crypto.signals.outcomesTitle}</h2>
        <div className="mt-3 grid grid-cols-3 gap-3">
          {s.outcomes.map((o) => (
            <Stat
              key={o.horizon}
              label={o.horizon === "1h" ? "1 ч" : o.horizon === "4h" ? "4 ч" : "24 ч"}
              value={o.changePct !== null ? signedPct(o.changePct) : o.missed ? t.crypto.signals.outcomeMissed : t.crypto.signals.outcomePending}
              tone={o.changePct === null ? undefined : o.changePct >= 0 ? "yes" : "no"}
              text={o.changePct === null}
              hint={o.price !== null ? priceUsd(o.price) : undefined}
            />
          ))}
        </div>
        <p className="mt-3 text-[11.5px] text-muted">{t.crypto.signals.outcomeHint}</p>
      </section>

      <p className="px-1 text-[11.5px] leading-relaxed text-muted">
        {t.crypto.signals.sourcesTitle}: {s.sources.map(sourceName).join(", ")}. {t.crypto.signals.notAdvice}
      </p>
    </div>
  );
}
