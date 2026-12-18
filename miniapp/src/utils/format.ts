export function usd(value: number | null | undefined, signed = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  let body: string;
  if (abs >= 1_000_000) body = `$${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`;
  else if (abs >= 10_000) body = `$${(abs / 1000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
  else body = `$${Math.round(abs).toLocaleString("en-US")}`;
  if (value < 0) return `−${body}`;
  return signed && value > 0 ? `+${body}` : body;
}

export const pct = (v: number | null | undefined, digits = 0): string =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`;

export const price = (v: number | null | undefined): string => (v === null || v === undefined ? "—" : v.toFixed(2));

export const pp = (v: number | null | undefined): string =>
  v === null || v === undefined ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)} pp`;

export function ago(tsSec: number | null | undefined, nowMs = Date.now()): string {
  if (!tsSec) return "—";
  const s = Math.max(0, Math.floor(nowMs / 1000 - tsSec));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const shortAddr = (a: string): string => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

export function walletName(name: string | null, address: string): string {
  return name && !/^0x[0-9a-f]{40}$/i.test(name) ? name : shortAddr(address);
}

export const CATEGORY_LABEL: Record<string, string> = {
  ELITE: "Elite",
  EXPERT: "Expert",
  PROFESSIONAL: "Professional",
  UNVERIFIED: "Unverified",
};

export const LEVEL_LABEL: Record<string, string> = {
  NONE: "No consensus",
  EMERGING: "Emerging consensus",
  STRONG: "Strong consensus",
  VERY_STRONG: "Very strong consensus",
};

export const TIER_LABEL: Record<string, string> = { MODERATE: "Moderate", STRONG: "Strong", VERY_STRONG: "Very strong" };
