import { dec } from "../utils/format";

interface Props {
  outcome: string | null;
  /** Readable description of the outcome (from the signal presentation); defaults to the raw outcome. */
  label?: string | null;
  price?: number | null;
  size?: "sm" | "lg";
}

/** Outcome tag. "Yes"/"No" get semantic colours; other outcomes (teams, totals, handicaps) stay neutral. */
export function Direction({ outcome, label, price, size = "sm" }: Props) {
  const raw = (outcome ?? "?").trim();
  const lower = raw.toLowerCase();
  const text = label ?? (lower === "yes" || lower === "no" ? raw.toUpperCase() : raw);
  const tone =
    lower === "yes"
      ? "text-yes border-yes/35 bg-yes/10"
      : lower === "no"
        ? "text-no border-no/35 bg-no/10"
        : "text-ink border-line-strong bg-raised";
  const box = size === "lg" ? "px-2.5 py-1 text-[15px]" : "px-2 py-0.5 text-[13px]";
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border font-semibold ${box} ${tone}`}>
      <span className={size === "lg" ? "min-w-0 break-words" : "max-w-[15rem] truncate"} title={text}>
        {text}
      </span>
      {price !== undefined && price !== null && <span className="num shrink-0 font-medium opacity-75">{dec(price, 2)}</span>}
    </span>
  );
}
