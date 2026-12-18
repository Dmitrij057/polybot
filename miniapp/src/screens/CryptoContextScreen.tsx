import { ExternalLink } from "lucide-react";
import { Empty, SectionTitle, Stat } from "../components/States";
import { t } from "../i18n";
import type { CryptoData } from "../types/crypto";
import { dec } from "../utils/format";
import { dateTime, pctRaw, signedPctRaw, usdBig } from "../utils/cryptoFormat";

const F = () => t.crypto.forecast;
const block = "rounded-[20px] border border-line bg-raised/60 p-4";

/** Macro, correlations, on-chain and news context (not part of the forecast probabilities). */
export function CryptoContextScreen({ data }: { data: CryptoData }) {
  const ctx = data.forecast?.context;
  if (!ctx) return <Empty title={F().noForecast} />;
  const m = ctx.macro;
  const oc = ctx.onchain;
  return (
    <div className="space-y-3">
      <header className="px-1">
        <h1 className="text-[26px] font-semibold leading-tight tracking-[-0.03em]">{F().contextOpen}</h1>
        <p className="mt-1 text-[12.5px] text-muted">{F().contextNote}</p>
      </header>

      {m && (
        <section className={block}>
          <SectionTitle>{F().macroTitle}</SectionTitle>
          <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3.5">
            <Stat label={F().totalCap} value={usdBig(m.totalMarketCapUsd)} hint={`24ч ${signedPctRaw(m.marketCapChange24hPct)}`} />
            <Stat label={F().btcDom} value={pctRaw(m.btcDominance, 1)} hint={m.ethDominance !== null ? `ETH ${pctRaw(m.ethDominance, 1)}` : undefined} />
            <Stat label={F().fearGreed} value={m.fearGreed ? String(m.fearGreed.value) : "—"} hint={m.fearGreed?.label} />
            <Stat label={F().ethBtc} value={m.ethBtc ? dec(m.ethBtc.value, 5) : "—"} hint={m.ethBtc ? `7д ${signedPctRaw(m.ethBtc.change7dPct)}` : undefined} />
            <Stat label={F().dxy} value={m.dollarIndex ? dec(m.dollarIndex.value, 2) : "—"} hint={m.dollarIndex ? `${m.dollarIndex.date} · ${signedPctRaw(m.dollarIndex.change5Pct)}` : undefined} />
            <Stat label={F().us10y} value={m.us10y ? `${dec(m.us10y.value, 2)}%` : "—"} hint={m.us10y ? m.us10y.date : undefined} />
            {Object.entries(m.correlations).map(([a, c]) => (
              <Stat key={a} label={F().corr(a)} value={c === null ? "—" : dec(c, 2)} />
            ))}
          </div>
        </section>
      )}

      {oc && (
        <section className={block}>
          <SectionTitle>{F().onchainTitle}</SectionTitle>
          <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3.5">
            <Stat label={F().btcFee} value={oc.btcFeeSatVb === null ? "—" : `${oc.btcFeeSatVb} sat/vB`} />
            <Stat label={F().ethGas} value={oc.ethGasGwei === null ? "—" : `${dec(oc.ethGasGwei, 2)} gwei`} />
            <Stat label={F().solTps} value={oc.solTps === null ? "—" : dec(oc.solTps, 0)} />
            <Stat label={F().stables} value={usdBig(oc.stablecoinsUsd)} hint={`1д ${signedPctRaw(oc.stablecoinsChange1dPct)} · 7д ${signedPctRaw(oc.stablecoinsChange7dPct)}`} />
          </div>
          <p className="mt-3 text-[11px] text-muted">{F().onchainNote}</p>
        </section>
      )}

      <section className={block}>
        <SectionTitle>{F().newsTitle}</SectionTitle>
        <p className="mt-0.5 text-[11.5px] text-muted">{F().newsNote}</p>
        {ctx.news.length === 0 ? (
          <p className="mt-3 text-[13px] text-muted">—</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {ctx.news.map((n) => (
              <li key={`${n.source}-${n.publishedAt}-${n.title}`} className="text-[13px] leading-snug">
                {n.link ? (
                  <a href={n.link} target="_blank" rel="noreferrer noopener" className="inline-flex gap-1.5 hover:text-mint">
                    <span>{n.title}</span>
                    <ExternalLink size={12} className="mt-1 shrink-0 text-muted" aria-hidden />
                  </a>
                ) : (
                  <span>{n.title}</span>
                )}
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                  <span>
                    {n.source} · {dateTime(n.publishedAt)}
                  </span>
                  {n.assets.map((a) => (
                    <span key={a} className="rounded-full border border-line px-1.5">
                      {a}
                    </span>
                  ))}
                  {n.tags.map((tg) => (
                    <span key={tg} className="rounded-full border border-warn/30 px-1.5 text-warn">
                      {F().newsTag[tg] ?? tg}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
