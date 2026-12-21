import { useEffect, useRef } from "react";
import { COINS } from "../../live/coins";
import { formatPct, formatPrice } from "../../live/format";
import type { Direction } from "../../live/signal";
import type { Ticker } from "../../live/types";
import { liveRu as L } from "../../i18n/live-ru";
import { haptic } from "../../services/telegram";

const DOT: Record<Direction, string> = { LONG: "bg-yes", SHORT: "bg-no", NEUTRAL: "bg-muted/60" };

interface Props {
  tickers: Map<string, Ticker>;
  dirs: Map<string, Direction>;
  selected: string;
  onSelect: (id: string) => void;
}

/** Horizontal coin picker: symbol, live price, 24h change and a dot with the 1h verdict. */
export function CoinStrip({ tickers, dirs, selected, onSelect }: Props) {
  const box = useRef<HTMLDivElement>(null);
  // Bring the selected coin into view horizontally only, and only when the selection changes
  // (scrollIntoView would also scroll the page vertically on every re-render).
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    const b = box.current;
    if (!el || !b) return;
    const left = el.offsetLeft - b.offsetLeft;
    if (left < b.scrollLeft || left + el.offsetWidth > b.scrollLeft + b.clientWidth) b.scrollTo({ left: Math.max(0, left - 16), behavior: "smooth" });
  }, [selected]);
  return (
    <div ref={box} role="radiogroup" aria-label={L.coinsLabel} className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
      {COINS.map((c) => {
        const t = tickers.get(c.id);
        const dir = dirs.get(c.id);
        const active = c.id === selected;
        return (
          <button
            key={c.id}
            role="radio"
            aria-checked={active}
            onClick={() => {
              if (active) return;
              haptic("select");
              onSelect(c.id);
            }}
            className={`min-w-[92px] shrink-0 rounded-[14px] border px-3 py-2 text-left transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-phosphor ${
              active ? "border-phosphor/50 bg-phosphor/[0.08]" : "border-line bg-surface hover:border-line-strong"
            }`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className={`text-[13px] font-semibold ${active ? "text-phosphor" : ""}`}>{c.id}</span>
              <span className={`h-1.5 w-1.5 rounded-full ${dir ? DOT[dir] : "bg-line-strong"}`} aria-label={dir ? L.signal.direction[dir] : undefined} />
            </span>
            <span className="num mt-0.5 block text-[12.5px]">{t ? formatPrice(t.price) : "…"}</span>
            <span className={`num block text-[11.5px] ${!t ? "text-muted" : t.change24hPct >= 0 ? "text-yes" : "text-no"}`}>{t ? formatPct(t.change24hPct) : " "}</span>
          </button>
        );
      })}
    </div>
  );
}
