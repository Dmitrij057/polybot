import { Crown, ShieldCheck, ShieldQuestion, Sparkle } from "lucide-react";
import type { WalletCategory } from "../types";
import { t } from "../i18n";

const STYLE: Record<WalletCategory, string> = {
  ELITE: "border-phosphor/45 bg-phosphor/10 text-phosphor",
  EXPERT: "border-mint/35 bg-mint/[0.07] text-mint",
  PROFESSIONAL: "border-line-strong text-ink/85",
  UNVERIFIED: "border-dashed border-line-strong text-muted",
};
const ICON = { ELITE: Crown, EXPERT: ShieldCheck, PROFESSIONAL: Sparkle, UNVERIFIED: ShieldQuestion } as const;

export function CategoryBadge({ category }: { category: WalletCategory }) {
  const Icon = ICON[category];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-px text-[11px] font-semibold leading-4 ${STYLE[category]}`}>
      <Icon size={11} strokeWidth={2.4} aria-hidden />
      {t.walletCategory[category]}
    </span>
  );
}
