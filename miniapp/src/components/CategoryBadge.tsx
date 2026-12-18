import type { WalletCategory } from "../types";
import { t } from "../i18n";

const STYLE: Record<WalletCategory, string> = {
  ELITE: "bg-accent text-accent-ink",
  EXPERT: "bg-ink/90 text-bg",
  PROFESSIONAL: "border border-line text-ink",
  UNVERIFIED: "border border-dashed border-line text-muted",
};

export function CategoryBadge({ category }: { category: WalletCategory }) {
  return <span className={`inline-block rounded px-1.5 py-px text-[11px] font-semibold ${STYLE[category]}`}>{t.walletCategory[category]}</span>;
}
