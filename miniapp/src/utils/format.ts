import { t } from "../i18n";
import type { Signal } from "../types";

const NBSP = "\u00a0";

/** Russian decimal formatting: 0.64 → "0,64". */
export const dec = (v: number, digits: number): string => v.toFixed(digits).replace(".", ",");

/** Integer with Russian digit grouping: 12500 → "12 500". */
export const int = (v: number): string => Math.round(v).toLocaleString(t.locale);

export function usd(value: number | null | undefined, signed = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  let body: string;
  if (abs >= 1_000_000) body = `$${dec(abs / 1_000_000, abs >= 10_000_000 ? 1 : 2)}${NBSP}${t.units.million}`;
  else if (abs >= 10_000) body = `$${abs >= 100_000 ? int(abs / 1000) : dec(abs / 1000, 1)}${NBSP}${t.units.thousand}`;
  else body = `$${int(abs)}`;
  if (value < 0) return `−${body}`;
  return signed && value > 0 ? `+${body}` : body;
}

export const pct = (v: number | null | undefined, digits = 0): string =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${dec(v * 100, digits)}%`;

export const price = (v: number | null | undefined): string => (v === null || v === undefined ? "—" : dec(v, 2));

export const pp = (v: number | null | undefined): string =>
  v === null || v === undefined ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${dec(Math.abs(v), 1)}${NBSP}${t.units.pp}`;

export function ago(tsSec: number | null | undefined, nowMs = Date.now()): string {
  if (!tsSec) return "—";
  const s = Math.max(0, Math.floor(nowMs / 1000 - tsSec));
  if (s < 60) return t.units.justNow;
  if (s < 3600) return t.units.minAgo(Math.floor(s / 60));
  if (s < 86400) return t.units.hoursAgo(Math.floor(s / 3600));
  return t.units.daysAgo(Math.floor(s / 86400));
}

export const shortAddr = (a: string): string => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

export function walletName(name: string | null, address: string): string {
  return name && !/^0x[0-9a-f]{40}$/i.test(name) ? name : shortAddr(address);
}

export const marketCategory = (c: string): string => t.marketCategory[c] ?? c;

type Presentable = Pick<Signal, "outcome" | "presentation" | "market">;

/** "Баскетбол · NBA" for sports signals, otherwise the market category. */
export function signalCategory(s: Presentable): string {
  const p = s.presentation;
  const line = p ? [p.sport ?? (p.league ? marketCategory("Sports") : null), p.league].filter(Boolean).join(" · ") : "";
  return line || marketCategory(s.market.category);
}

/** Match / event title for sports signals, otherwise the market question. */
export const signalTitle = (s: Presentable): string => s.presentation?.eventTitle ?? s.market.question;

/** Readable outcome built by the worker; raw outcome for signals stored before it existed. */
export function outcomeLabel(s: Presentable): { text: string; raw: string | null; certain: boolean } {
  const p = s.presentation;
  return p ? { text: p.outcomeLabel, raw: s.outcome, certain: p.outcomeCertain } : { text: s.outcome ?? "?", raw: s.outcome, certain: true };
}

/** "19 декабря, 04:00 · завершён (131-104)" in the user's time zone; null when unknown. */
export function eventWhen(s: Presentable, nowMs = Date.now()): string | null {
  const p = s.presentation;
  if (!p) return null;
  const startMs = p.startTime ? Date.parse(p.startTime) : Number.NaN;
  const start = Number.isFinite(startMs) ? new Date(startMs).toLocaleString(t.locale, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : null;
  // The stored status is a snapshot; an "upcoming" match whose start has passed has started.
  const status = p.status === "upcoming" && Number.isFinite(startMs) && startMs <= nowMs ? "started" : p.status;
  const score = (status === "ended" || status === "live") && p.score ? ` (${p.score})` : "";
  const parts = [start, status ? `${t.signal.eventStatus[status] ?? status}${score}` : null].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}
