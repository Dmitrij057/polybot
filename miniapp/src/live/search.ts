import { COINS, type Coin } from "./coins";

/** Coins matching `query` by ticker or name: exact ticker, ticker prefix, name prefix, then any substring; ties keep list order. */
export function filterCoins(query: string, names: Record<string, string>): Coin[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...COINS];
  const rank = (c: Coin): number => {
    const id = c.id.toLowerCase();
    const name = (names[c.id] ?? "").toLowerCase();
    if (id === q) return 0;
    if (id.startsWith(q)) return 1;
    if (name.startsWith(q)) return 2;
    if (id.includes(q)) return 3;
    if (name.includes(q)) return 4;
    return -1;
  };
  return COINS.map((c, i) => ({ c, i, r: rank(c) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c);
}
