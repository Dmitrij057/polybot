const ADDRESS_RE = /^0x[0-9a-f]{40}$/;

/**
 * Normalizes an EVM address for comparison: trims, lowercases and validates.
 * Returns null for anything that is not a 20-byte hex address.
 */
export function normalizeAddress(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let value = input.trim().toLowerCase();
  if (value.length === 40 && /^[0-9a-f]+$/.test(value)) value = `0x${value}`;
  return ADDRESS_RE.test(value) ? value : null;
}

export function sameAddress(a: unknown, b: unknown): boolean {
  const na = normalizeAddress(a);
  return na !== null && na === normalizeAddress(b);
}

export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}
