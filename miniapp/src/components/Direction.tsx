import { dec } from "../utils/format";

interface Props {
  outcome: string | null;
  price?: number | null;
}

/** Outcome tag. "Yes"/"No" get semantic colours; other outcomes (team names) stay neutral. */
export function Direction({ outcome, price }: Props) {
  const raw = (outcome ?? "?").trim();
  const lower = raw.toLowerCase();
  const o = lower === "yes" || lower === "no" ? raw.toUpperCase() : raw;
  const tone = lower === "yes" ? "text-yes border-yes/40 bg-yes/10" : lower === "no" ? "text-no border-no/40 bg-no/10" : "text-ink border-line bg-raised";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[13px] font-semibold ${tone}`}>
      <span className="max-w-[9rem] truncate">{o}</span>
      {price !== undefined && price !== null && <span className="num font-medium opacity-80">{dec(price, 2)}</span>}
    </span>
  );
}
