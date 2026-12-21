export const STALE: unique symbol = Symbol("stale");

/** Race guard: only the most recently started promise resolves to its value; older ones resolve to STALE. */
export function latestOnly(): <T>(p: Promise<T>) => Promise<T | typeof STALE> {
  let seq = 0;
  return async <T,>(p: Promise<T>) => {
    const mine = ++seq;
    const v = await p;
    return mine === seq ? v : STALE;
  };
}

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: "fulfilled", value: await fn(items[i] as T) };
      } catch (reason) {
        out[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
