import { TrendingDown, TrendingUp } from "lucide-react";
import { t } from "../../i18n";
import type { CryptoDirection, QualificationStatus, SignalStatus, SignalStrength } from "../../types/crypto";

export function DirectionTag({ direction, size = "sm" }: { direction: CryptoDirection | "LONG" | "SHORT"; size?: "sm" | "lg" }) {
  const up = direction === "BULLISH" || direction === "LONG";
  const label = direction === "LONG" || direction === "SHORT" ? t.crypto.side[direction] : t.crypto.direction[direction];
  const Icon = up ? TrendingUp : TrendingDown;
  const box = size === "lg" ? "px-2.5 py-1 text-[15px]" : "px-2 py-0.5 text-[12.5px]";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-lg border font-semibold ${box} ${up ? "border-yes/35 bg-yes/10 text-yes" : "border-no/35 bg-no/10 text-no"}`}>
      <Icon size={size === "lg" ? 16 : 13} aria-hidden />
      {label}
    </span>
  );
}

export function StatusTag({ status }: { status: SignalStatus }) {
  const tone = status === "ACTIVE" ? "text-phosphor border-phosphor/30 bg-phosphor/[0.07]" : status === "INVALIDATED" ? "text-no border-no/30" : "text-muted border-line-strong";
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${tone}`}>{t.crypto.status[status]}</span>;
}

export function StrengthLabel({ strength }: { strength: SignalStrength }) {
  const tone = strength === "STRONG" ? "text-phosphor" : strength === "MODERATE" ? "text-mint" : "text-muted";
  return <span className={`text-[11.5px] font-medium ${tone}`}>{t.crypto.strength[strength]}</span>;
}

export function QualificationTag({ status }: { status: QualificationStatus }) {
  const tone =
    status === "SMART_MONEY"
      ? "text-phosphor border-phosphor/35 bg-phosphor/[0.08]"
      : status === "NOT_QUALIFIED"
        ? "text-no border-no/30"
        : "text-warn border-warn/30";
  return <span className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${tone}`}>{t.crypto.smart.status[status]}</span>;
}
