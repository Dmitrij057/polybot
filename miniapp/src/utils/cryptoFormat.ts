import { t } from "../i18n";
import { dec, int } from "./format";

const MINUS = "−";

/** Asset price: "$105 234", "$187,42", "$0,2134". */
export function priceUsd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (v >= 1000) return `$${int(v)}`;
  if (v >= 1) return `$${dec(v, 2)}`;
  return `$${dec(v, 4)}`;
}

/** "+1,23%" / "−0,50%" for a fraction. */
export function signedPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const s = dec(Math.abs(v) * 100, digits);
  return `${v > 0 ? "+" : v < 0 ? MINUS : ""}${s}%`;
}

/** Funding rate with 4 decimals: "0,0100%". */
export function fundingPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v < 0 ? MINUS : ""}${dec(Math.abs(v) * 100, 4)}%`;
}

export function dateTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString(t.locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export const toSec = (ms: number | null | undefined): number | null => (ms ? Math.floor(ms / 1000) : null);

export const sourceName = (id: string | null | undefined): string => (id ? (t.crypto.source[id] ?? id) : "—");

export const coinSize = (v: number): string => {
  const a = Math.abs(v);
  return dec(a, a >= 100 ? 0 : a >= 1 ? 2 : 4);
};
