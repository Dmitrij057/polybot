import { Check, ChevronDown, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { coinById } from "../../live/coins";
import { formatPct, formatPrice } from "../../live/format";
import { filterCoins } from "../../live/search";
import type { Direction } from "../../live/signal";
import { TFS, type Tf, type Ticker } from "../../live/types";
import { liveRu as L } from "../../i18n/live-ru";
import { haptic } from "../../services/telegram";

const DOT: Record<Direction, string> = {
  LONG: "bg-yes",
  SHORT: "bg-no",
  NEUTRAL: "bg-muted/60",
};
type Open = "coin" | "tf" | null;

/** Closes the open panel on a tap outside the picker row or on Escape. */
function useDismiss(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, open, close]);
}

interface Props {
  coinId: string;
  onCoin: (id: string) => void;
  tf: Tf;
  onTf: (tf: Tf) => void;
  tickers: Map<string, Ticker>;
  dirs: Map<string, Direction>;
}

/** Top row: coin dropdown with search on the left, timeframe dropdown on the right. */
export function Pickers({ coinId, onCoin, tf, onTf, tickers, dirs }: Props) {
  const [open, setOpen] = useState<Open>(null);
  const [query, setQuery] = useState("");
  const row = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const close = useMemo(() => () => setOpen(null), []);
  useDismiss(row, open !== null, close);

  const list = useMemo(() => filterCoins(query, L.names), [query]);
  const dir = dirs.get(coinId);

  useEffect(() => {
    if (open !== "coin") return;
    setQuery("");
    // Keyboard only where there is a real one: on phones the list stays visible for scrolling.
    if (window.matchMedia?.("(pointer: fine)").matches) input.current?.focus();
  }, [open]);

  const toggle = (which: Exclude<Open, null>) => {
    haptic("select");
    setOpen((o) => (o === which ? null : which));
  };
  const pickCoin = (id: string) => {
    haptic("select");
    onCoin(id);
    setOpen(null);
  };

  return (
    <div ref={row} className="relative flex gap-2">
      <button
        onClick={() => toggle("coin")}
        aria-haspopup="listbox"
        aria-expanded={open === "coin"}
        aria-label={`${L.picker.coin}: ${coinId}`}
        className={`flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-[16px] border px-3.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-phosphor ${open === "coin" ? "border-phosphor/50 bg-phosphor/[0.06]" : "border-line bg-surface hover:border-line-strong"}`}
      >
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${dir ? DOT[dir] : "bg-line-strong"}`}
          aria-hidden
        />
        <span className="text-[16px] font-semibold">{coinId}</span>
        <span className="truncate text-[13.5px] text-muted">
          {L.names[coinId]}
        </span>
        <ChevronDown
          size={18}
          className={`ml-auto shrink-0 text-muted transition-transform ${open === "coin" ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>

      <button
        onClick={() => toggle("tf")}
        aria-haspopup="listbox"
        aria-expanded={open === "tf"}
        aria-label={`${L.tfLabel}: ${L.tf[tf]}`}
        className={`flex min-h-12 shrink-0 items-center gap-1.5 rounded-[16px] border px-3.5 transition-colors focus-visible:outline-2 focus-visible:outline-phosphor ${open === "tf" ? "border-phosphor/50 bg-phosphor/[0.06]" : "border-line bg-surface hover:border-line-strong"}`}
      >
        <span className="text-[14px] font-medium">{L.tf[tf]}</span>
        <ChevronDown
          size={18}
          className={`text-muted transition-transform ${open === "tf" ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>

      {open === "coin" && (
        <div className="absolute inset-x-0 top-[calc(100%+6px)] z-40">
          <div className="overflow-hidden rounded-[18px] border border-line-strong bg-solid shadow-[0_24px_60px_-20px_rgba(0,0,0,0.9)]">
            <label className="search-row flex items-center gap-2 border-b border-line px-3.5">
              <Search size={16} className="shrink-0 text-muted" aria-hidden />
              <input
                ref={input}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && list[0]) pickCoin(list[0].id);
                }}
                placeholder={L.picker.search}
                aria-label={L.picker.search}
                className="min-h-12 w-full bg-transparent text-[15px] outline-none placeholder:text-muted focus:outline-none focus-visible:outline-none"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
              />
            </label>
            <ul
              role="listbox"
              aria-label={L.coinsLabel}
              className="max-h-[min(60vh,420px)] overflow-y-auto overscroll-contain py-1"
            >
              {list.length === 0 ? (
                <li className="px-4 py-4 text-[13.5px] text-muted">
                  {L.picker.nothing(query.trim())}
                </li>
              ) : (
                list.map((c) => {
                  const t = tickers.get(c.id);
                  const d = dirs.get(c.id);
                  const active = c.id === coinId;
                  return (
                    <li key={c.id} role="option" aria-selected={active}>
                      <button
                        onClick={() => pickCoin(c.id)}
                        className={`flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-raised focus-visible:bg-raised focus-visible:outline-none ${active ? "bg-phosphor/[0.06]" : ""}`}
                      >
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${d ? DOT[d] : "bg-line-strong"}`}
                          aria-label={d ? L.signal.direction[d] : undefined}
                        />
                        <span className="flex min-w-0 flex-1 items-baseline gap-2">
                          <span
                            className={`shrink-0 text-[14.5px] font-semibold ${active ? "text-phosphor" : ""}`}
                          >
                            {c.id}
                          </span>
                          <span className="truncate text-[12.5px] text-muted">
                            {L.names[c.id]}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="num block text-[13.5px]">
                            {t ? formatPrice(t.price) : "…"}
                          </span>
                          <span
                            className={`num block text-[11.5px] ${!t ? "text-muted" : t.change24hPct >= 0 ? "text-yes" : "text-no"}`}
                          >
                            {t ? formatPct(t.change24hPct) : ""}
                          </span>
                        </span>
                        {active ? (
                          <Check
                            size={16}
                            className="shrink-0 text-phosphor"
                            aria-hidden
                          />
                        ) : (
                          <span className="w-4 shrink-0" />
                        )}
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
          </div>
        </div>
      )}

      {open === "tf" && (
        <div className="absolute right-0 top-[calc(100%+6px)] z-40 w-48">
          <ul
            role="listbox"
            aria-label={L.tfLabel}
            className="overflow-hidden rounded-[18px] border border-line-strong bg-solid py-1 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.9)]"
          >
            {TFS.map((v) => (
              <li key={v} role="option" aria-selected={v === tf}>
                <button
                  onClick={() => {
                    haptic("select");
                    onTf(v);
                    setOpen(null);
                  }}
                  className={`flex min-h-11 w-full items-center justify-between px-4 text-left text-[14.5px] hover:bg-raised focus-visible:bg-raised focus-visible:outline-none ${v === tf ? "font-semibold text-phosphor" : ""}`}
                >
                  {L.tf[v]}
                  {v === tf && <Check size={16} aria-hidden />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export const isKnownCoin = (id: string | null): id is string =>
  !!id && !!coinById(id);
