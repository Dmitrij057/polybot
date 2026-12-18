import { dec } from "../utils/format";

interface Props {
  outcome: string | null;
  price?: number | null;
  size?: "sm" | "lg";
}

/** Outcome tag. "Yes"/"No" get semantic colours; other outcomes (team names) stay neutral. */
export function Direction({ outcome, price, size = "sm" }: Props) {
  const raw = (outcome ?? "?").trim();
  const lower = raw.toLowerCase();
  const o = lower === "yes" || lower === "no" ? raw.toUpperCase() : raw;
  const tone =
    lower === "yes"
      ? "text-yes border-yes/35 bg-yes/10"
      : lower === "no"
        ? "text-no border-no/35 bg-no/10"
        : "text-ink border-line-strong bg-raised";
  const box = size === "lg" ? "px-2.5 py-1 text-[15px]" : "px-2 py-0.5 text-[13px]";
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border font-semibold ${box} ${tone}`}>
      <span className="max-w-[10rem] truncate">{o}</span>
      {price !== undefined && price !== null && <span className="num font-medium opacity-75">{dec(price, 2)}</span>}
    </span>
  );
}
