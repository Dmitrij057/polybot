import { motion } from "motion/react";
import { ChevronRight, Globe } from "lucide-react";
import { t } from "../../i18n";
import type { AssetForecast, ForecastFile } from "../../types/crypto-forecast";
import { dateTime, forecastExpired, priceUsd, signedPctRaw, usdBig } from "../../utils/cryptoFormat";
import { reveal } from "../GlassCard";
import { Empty, SectionTitle } from "../States";
import { BasisTag, ProbBar, TopOutcome } from "./ProbBar";

const F = () => t.crypto.forecast;

/** Main forecast screen: one compact card per asset (6 horizons), market snapshot, module status. */
export function ForecastOverview({ file, onOpenAsset, onOpenContext }: { file: ForecastFile | null; onOpenAsset: (asset: string) => void; onOpenContext: () => void }) {
  if (!file || file.assets.length === 0) return <Empty title={F().noForecast}>{F().noForecastText}</Empty>;
  const m = file.context.macro;
  return (
    <div className="space-y-3">
      {file.models && !file.models.matches && <p className="rounded-2xl border border-warn/30 bg-warn/[0.06] px-3.5 py-2.5 text-[12.5px] text-warn">{F().modelMismatch}</p>}
      {file.assets.map((a, i) => (
        <AssetForecastCard key={a.asset} a={a} index={i} onOpen={() => onOpenAsset(a.asset)} />
      ))}

      <motion.button {...reveal(file.assets.length)} onClick={onOpenContext} className="glass w-full rounded-[20px] p-4 text-left">
        <div className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 text-[15px] font-semibold">
            <Globe size={16} className="text-mint" aria-hidden />
            {F().contextOpen}
          </span>
          <ChevronRight size={18} className="text-muted" aria-hidden />
        </div>
        <div className="num mt-3 grid grid-cols-3 gap-3 text-[13px]">
          <div>
            <div className="text-[11px] text-muted">{F().totalCap}</div>
            <div className="mt-0.5 font-semibold">{usdBig(m?.totalMarketCapUsd)}</div>
            <div className={`text-[11px] ${(m?.marketCapChange24hPct ?? 0) >= 0 ? "text-yes" : "text-no"}`}>{signedPctRaw(m?.marketCapChange24hPct)}</div>
          </div>
          <div>
            <div className="text-[11px] text-muted">{F().btcDom}</div>
            <div className="mt-0.5 font-semibold">{m?.btcDominance != null ? `${m.btcDominance.toFixed(1).replace(".", ",")}%` : "—"}</div>
          </div>
          <div>
            <div className="text-[11px] text-muted">{F().fearGreed}</div>
            <div className="mt-0.5 font-semibold">{m?.fearGreed ? m.fearGreed.value : "—"}</div>
            <div className="truncate text-[11px] text-muted">{m?.fearGreed?.label ?? ""}</div>
          </div>
        </div>
      </motion.button>

      <section className="glass space-y-2.5 rounded-[20px] p-4">
        <SectionTitle>{F().modulesTitle}</SectionTitle>
        <ul className="space-y-1.5">
          {file.modules.map((mod) => (
            <li key={mod.id} className="flex items-center justify-between gap-3 text-[13px]">
              <span className="flex min-w-0 items-center gap-2">
                <span className={`h-2 w-2 shrink-0 rounded-full ${mod.status === "ok" ? "bg-phosphor" : mod.status === "stale" ? "bg-warn" : "bg-no"}`} aria-hidden />
                <span className="truncate">{F().module[mod.id] ?? mod.id}</span>
              </span>
              <span className={`shrink-0 text-[11.5px] ${mod.inModel ? "text-phosphor" : "text-muted"}`}>
                {mod.inModel ? F().moduleRole.model : F().moduleRole.context} · {F().moduleStatus[mod.status]}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-[11.5px] text-muted">{F().historyCollected(file.context.historyHours)}</p>
        {file.models && <p className="text-[11.5px] text-muted">{F().modelTrained(dateTime(Date.parse(file.models.trainedAt)))}</p>}
      </section>

      <details className="glass rounded-[20px] p-4 text-[12.5px] leading-relaxed text-muted">
        <summary className="cursor-pointer text-[14px] font-semibold text-ink">{F().limitationsTitle}</summary>
        <ul className="mt-2 list-disc space-y-1 pl-4">
          {file.limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function AssetForecastCard({ a, index, onOpen }: { a: AssetForecast; index: number; onOpen: () => void }) {
  const ch = a.change24hPct;
  const dq = a.dataQuality;
  const now = Date.now();
  const anyExpired = a.forecasts.some((f) => f.p && forecastExpired(f, now));
  return (
    <motion.button {...reveal(index)} onClick={onOpen} className="glass block w-full rounded-[20px] p-4 text-left">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[22px] font-semibold leading-none tracking-[-0.03em]">{a.asset}</h3>
          <p className={`mt-1.5 flex items-center gap-1.5 text-[11.5px] ${dq.status === "ok" ? "text-muted" : dq.status === "degraded" ? "text-warn" : "text-no"}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${dq.status === "ok" ? "bg-phosphor" : dq.status === "degraded" ? "bg-warn" : "bg-no"}`} aria-hidden />
            {F().quality[dq.status]}
          </p>
        </div>
        <div className="text-right">
          <div className="num text-[22px] font-semibold leading-none tracking-[-0.02em]">{priceUsd(a.price)}</div>
          <div className={`num mt-1.5 text-[13px] font-medium ${ch === null ? "text-muted" : ch >= 0 ? "text-yes" : "text-no"}`}>
            {signedPctRaw(ch)} <span className="text-muted">{t.crypto.market.change24h.toLowerCase()}</span>
          </div>
        </div>
      </div>
      <ul className="mt-3.5 space-y-2 border-t border-line pt-3">
        {a.forecasts.map((f) => {
          const expired = f.p !== null && forecastExpired(f, now);
          return (
            <li key={f.horizon} className="grid grid-cols-[2.4rem_1fr_3.4rem_3.1rem] items-center gap-2">
              <span className="num text-[12px] font-medium text-muted">{F().horizonShort[f.horizon]}</span>
              {f.p ? (
                <div className={expired ? "min-w-0 opacity-35" : "min-w-0"}>
                  <ProbBar p={f.p} />
                </div>
              ) : (
                <span className="truncate text-[11.5px] text-muted">{F().status[f.status] ?? f.statusReason}</span>
              )}
              <span className="text-right">{expired ? <span className="text-[11.5px] font-medium text-warn">{F().expiredShort}</span> : f.p ? <TopOutcome p={f.p} /> : null}</span>
              <span className={`flex justify-end ${expired ? "opacity-35" : ""}`}>{f.p ? <BasisTag basis={f.basis} /> : null}</span>
            </li>
          );
        })}
      </ul>
      {anyExpired && <p className="mt-2.5 text-[11.5px] leading-snug text-muted">{F().expiredNote}</p>}
      <div className="mt-3 flex items-center justify-end gap-1 text-[12px] font-medium text-mint">
        {F().openDetails} <ChevronRight size={14} aria-hidden />
      </div>
    </motion.button>
  );
}
