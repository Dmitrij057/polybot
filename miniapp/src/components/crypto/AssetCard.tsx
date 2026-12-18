import { motion } from "motion/react";
import { t } from "../../i18n";
import type { AssetOverview } from "../../types/crypto";
import { usd } from "../../utils/format";
import { fundingPct, priceUsd, signedPct, sourceName } from "../../utils/cryptoFormat";
import { reveal } from "../GlassCard";
import { Stat } from "../States";

/** Market overview tile of one asset: price, 24h, volume, funding, OI and the current factor state per timeframe. */
export function AssetCard({ a, index }: { a: AssetOverview; index: number }) {
  const ch = a.change24h;
  const stale = a.evaluations.length > 0 && a.evaluations.every((e) => e.stale);
  return (
    <motion.article {...reveal(index)} className="glass rounded-[20px] p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[22px] font-semibold leading-none tracking-[-0.03em]">{a.asset}</h3>
          {stale && <p className="mt-1.5 text-[11.5px] font-medium text-warn">{t.crypto.market.stale}</p>}
        </div>
        <div className="text-right">
          <div className="num text-[22px] font-semibold leading-none tracking-[-0.02em]">{priceUsd(a.price)}</div>
          <div className={`num mt-1.5 text-[13px] font-medium ${ch === null ? "text-muted" : ch >= 0 ? "text-yes" : "text-no"}`}>
            {signedPct(ch)} <span className="text-muted">{t.crypto.market.change24h.toLowerCase()}</span>
          </div>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-3 border-t border-line pt-3.5">
        <Stat label={t.crypto.market.volume24h} value={usd(a.volume24hUsd)} />
        <Stat
          label={t.crypto.market.funding}
          value={fundingPct(a.fundingRate8h)}
          tone={a.fundingRate8h === null ? undefined : a.fundingRate8h >= 0 ? undefined : "no"}
          hint={a.fundingAvg30d !== null ? t.crypto.market.fundingAvg(fundingPct(a.fundingAvg30d)) : undefined}
        />
        <Stat
          label={t.crypto.market.oi}
          value={usd(a.openInterestUsd)}
          hint={a.oiSource ? t.crypto.market.oiChange(signedPct(a.oiChange1h, 1), signedPct(a.oiChange24h, 1)) : a.openInterestUsd !== null ? t.crypto.market.oiCollecting : undefined}
        />
      </div>

      {a.evaluations.length > 0 && (
        <div className="mt-3.5 space-y-2 border-t border-line pt-3">
          {a.evaluations.map((e) => (
            <div key={e.timeframe} className="flex items-start gap-2.5">
              <span className="num mt-0.5 w-8 shrink-0 text-[12px] font-medium text-muted">{t.crypto.timeframe[e.timeframe] ?? e.timeframe}</span>
              <div className="flex min-w-0 flex-1 flex-wrap gap-1">
                {e.factors.map((f) => (
                  <span
                    key={f.id}
                    title={f.available ? undefined : t.crypto.signals.unavailable}
                    className={`rounded-full border px-1.5 py-px text-[10.5px] ${
                      !f.available
                        ? "border-dashed border-line text-muted/60"
                        : f.triggered
                          ? f.direction > 0
                            ? "border-yes/40 bg-yes/10 text-yes"
                            : f.direction < 0
                              ? "border-no/40 bg-no/10 text-no"
                              : "border-mint/40 bg-mint/10 text-mint"
                          : "border-line text-muted"
                    }`}
                  >
                    {t.crypto.factor[f.id]}
                  </span>
                ))}
              </div>
              <span className={`shrink-0 text-[11px] ${e.decision.startsWith("signal_") ? "font-medium text-phosphor" : "text-muted"}`}>{t.crypto.decision[e.decision] ?? e.decision}</span>
            </div>
          ))}
        </div>
      )}
      <p className="mt-3 text-[11px] leading-snug text-muted">{t.crypto.market.sourceLine(sourceName(a.priceSource), sourceName(a.candleSource), sourceName(a.derivativesSource))}</p>
    </motion.article>
  );
}
