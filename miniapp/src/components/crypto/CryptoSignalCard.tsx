import { motion } from "motion/react";
import { t } from "../../i18n";
import type { CryptoSignal } from "../../types/crypto";
import { ago } from "../../utils/format";
import { priceUsd, signedPct, toSec } from "../../utils/cryptoFormat";
import { reveal } from "../GlassCard";
import { ScoreGauge } from "../ScoreGauge";
import { DirectionTag, StatusTag, StrengthLabel } from "./Tags";

/** Feed card: asset + direction (what), score (how strong), factors (why), status (still valid?). */
export function CryptoSignalCard({ signal: s, onOpen, index = 0 }: { signal: CryptoSignal; onOpen: (s: CryptoSignal) => void; index?: number }) {
  const outcome = s.outcomes.find((o) => o.horizon === "4h" && o.changePct !== null) ?? s.outcomes.find((o) => o.horizon === "1h" && o.changePct !== null);
  return (
    <motion.article {...reveal(index)} className={`glass overflow-hidden rounded-[20px] ${s.status === "ACTIVE" && s.strength === "STRONG" ? "edge-glow" : ""}`}>
      <motion.button whileTap={{ scale: 0.985 }} onClick={() => onOpen(s)} className="block w-full p-4 text-left">
        <div className="flex items-center justify-between gap-3 text-[12px] text-muted">
          <span className="truncate">
            {t.crypto.timeframe[s.timeframe]}
            <span className="mx-1.5 text-line-strong">/</span>
            {ago(toSec(s.detectedAt))}
          </span>
          {s.status === "ACTIVE" ? <StrengthLabel strength={s.strength} /> : <StatusTag status={s.status} />}
        </div>
        <div className="mt-2 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-[22px] font-semibold leading-none tracking-[-0.03em]">{s.asset}</h3>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <DirectionTag direction={s.direction} />
              <span className="num text-[15px] font-semibold">{priceUsd(s.detectedPrice)}</span>
            </div>
          </div>
          <ScoreGauge score={s.score} label={t.crypto.signals.score} />
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {s.factors.map((f) => (
            <span
              key={f.id}
              className={`rounded-full border px-2 py-0.5 text-[11.5px] ${f.role === "against" ? "border-no/30 text-no" : f.role === "neutral" ? "border-line-strong text-muted" : "border-mint/30 text-mint"}`}
            >
              {t.crypto.factor[f.id]}
            </span>
          ))}
        </div>
        {s.status !== "ACTIVE" && outcome && (
          <p className="mt-2.5 text-[12px] text-muted">
            {outcome.horizon === "4h" ? "4 ч" : "1 ч"}: <span className={`num font-medium ${(outcome.changePct ?? 0) >= 0 ? "text-yes" : "text-no"}`}>{signedPct(outcome.changePct)}</span>
          </p>
        )}
      </motion.button>
    </motion.article>
  );
}
