const LOCALE = "ru-RU";

/** Price with cents for large values and at least 4 significant digits for small ones. */
export function formatPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  let digits: number;
  if (abs >= 1000) digits = 2;
  else if (abs >= 1) digits = 4;
  else if (abs === 0) digits = 2;
  else digits = Math.min(12, Math.max(4, 3 - Math.floor(Math.log10(abs))));
  return v.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatCompactUsd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  const fmt = (x: number, d: number) => x.toLocaleString(LOCALE, { maximumFractionDigits: d });
  if (abs >= 1e9) return `${fmt(v / 1e9, 2)} млрд $`;
  if (abs >= 1e6) return `${fmt(v / 1e6, 1)} млн $`;
  if (abs >= 1e3) return `${fmt(v / 1e3, 1)} тыс $`;
  return `${fmt(v, 0)} $`;
}

export function formatPct(v: number | null | undefined, digits = 2, signed = true): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const s = Math.abs(v).toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${signed ? (v > 0 ? "+" : v < 0 ? "−" : "") : v < 0 ? "−" : ""}${s}%`;
}

export function formatAge(fromMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((nowMs - fromMs) / 1000));
  if (s < 60) return `${s} сек`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин`;
  return `${Math.floor(m / 60)} ч`;
}
