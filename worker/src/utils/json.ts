import { z } from "zod";

/**
 * Gamma API returns several array fields (outcomes, outcomePrices, clobTokenIds)
 * as JSON encoded *strings*, e.g. "[\"Yes\", \"No\"]". Sometimes they are already
 * arrays, sometimes null, and occasionally malformed. This helper accepts all
 * those shapes and never throws.
 */
export function parseJsonArrayField(value: unknown): unknown[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "null") return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    // Some legacy payloads use single quotes: ['Yes', 'No']
    if (trimmed.startsWith("[") && trimmed.includes("'")) {
      try {
        const parsed: unknown = JSON.parse(trimmed.replace(/'/g, '"'));
        return Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Parses a JSON array field and validates every element with the given schema. */
export function parseTypedArray<T>(value: unknown, item: z.ZodType<T>): T[] | null {
  const arr = parseJsonArrayField(value);
  if (arr === null) return null;
  const result = z.array(item).safeParse(arr);
  return result.success ? result.data : null;
}

export function parseStringArray(value: unknown): string[] | null {
  const arr = parseJsonArrayField(value);
  if (arr === null) return null;
  const out: string[] = [];
  for (const el of arr) {
    if (typeof el === "string") out.push(el);
    else if (typeof el === "number" && Number.isFinite(el)) out.push(String(el));
    else return null;
  }
  return out;
}

/** Parses an array of numeric values that may be encoded as strings ("0.53"). */
export function parseNumberArray(value: unknown): number[] | null {
  const arr = parseJsonArrayField(value);
  if (arr === null) return null;
  const out: number[] = [];
  for (const el of arr) {
    const n = toNumber(el);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

export function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function safeJsonParse(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
