import { useState } from "react";
import type { WalletCategory } from "../types";

const RING: Record<WalletCategory, string> = {
  ELITE: "ring-2 ring-phosphor/70 shadow-[0_0_16px_-2px_var(--c-glow)]",
  EXPERT: "ring-2 ring-mint/50",
  PROFESSIONAL: "ring-1 ring-line-strong",
  UNVERIFIED: "outline-1 outline-offset-1 outline-dashed outline-line-strong opacity-80",
};

/** Deterministic hue in the green-teal band from the wallet address. */
function hue(address: string): number {
  let h = 0;
  for (let i = 2; i < address.length; i++) h = (h * 31 + address.charCodeAt(i)) >>> 0;
  return 130 + (h % 60);
}

/** Polymarket profile image when available, otherwise a monogram derived from the address. */
export function WalletAvatar({ address, image, category, size = 40 }: { address: string; image?: string | null; category?: WalletCategory; size?: number }) {
  const [broken, setBroken] = useState(false);
  const ring = category ? RING[category] : "ring-1 ring-line-strong";
  const style = { width: size, height: size };
  if (image && !broken) {
    return <img src={image} alt="" loading="lazy" onError={() => setBroken(true)} style={style} className={`shrink-0 rounded-full object-cover ${ring}`} />;
  }
  const h = hue(address);
  return (
    <span
      aria-hidden
      style={{ ...style, background: `radial-gradient(circle at 30% 25%, hsl(${h} 70% 42%), hsl(${h + 20} 60% 12%) 75%)`, fontSize: size * 0.32 }}
      className={`num grid shrink-0 place-items-center rounded-full font-semibold text-white/85 ${ring}`}
    >
      {address.slice(2, 4).toUpperCase()}
    </span>
  );
}
