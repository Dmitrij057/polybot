import { t } from "../i18n";
import { dec, int, usd } from "./format";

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

/**
 * A forecast whose target time has passed. The Worker publishes forecasts only when it runs
 * (in practice every few hours), so short horizons expire long before the next update.
 */
export const forecastExpired = (f: { target: number }, now: number = Date.now()): boolean => f.target <= now;

export const toSec = (ms: number | null | undefined): number | null => (ms ? Math.floor(ms / 1000) : null);

export const sourceName = (id: string | null | undefined): string => (id ? (t.crypto.source[id] ?? id) : "—");

export const coinSize = (v: number): string => {
  const a = Math.abs(v);
  return dec(a, a >= 100 ? 0 : a >= 1 ? 2 : 4);
};

/** "3 ч 20 мин", "2 дн 4 ч", "45 мин". */
export function duration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} ч ${m % 60} мин` : `${h} ч`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} дн ${h % 24} ч` : `${d} дн`;
}

/** Percent value already in % units: "1,25%". */
export const pctRaw = (v: number | null | undefined, digits = 2): string => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${dec(v, digits)}%`);

/** Signed percent already in % units: "+1,25%" / "−0,30%". */
export const signedPctRaw = (v: number | null | undefined, digits = 2): string =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : v < 0 ? MINUS : ""}${dec(Math.abs(v), digits)}%`;

const NBSP = " ";

/** USD with billions / trillions for market-wide figures: "$1,66 трлн", "$1,42 млрд"; smaller values as usd(). */
export function usdBig(v: number | null | undefined, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  const sign = v < 0 ? MINUS : signed && v > 0 ? "+" : "";
  if (a >= 1e12) return `${sign}$${dec(a / 1e12, 2)}${NBSP}трлн`;
  if (a >= 1e9) return `${sign}$${dec(a / 1e9, 2)}${NBSP}млрд`;
  return usd(v, signed);
}
