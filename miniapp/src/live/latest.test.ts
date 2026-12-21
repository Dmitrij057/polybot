import { describe, expect, it } from "vitest";
import { latestOnly, STALE } from "./latest";

const later = <T,>(v: T, ms: number) => new Promise<T>((r) => setTimeout(() => r(v), ms));

describe("latestOnly", () => {
  it("drops a response that arrives after a newer request started", async () => {
    const guard = latestOnly();
    const first = guard(later("BTC", 20));
    const second = guard(later("ETH", 5));
    expect(await second).toBe("ETH");
    expect(await first).toBe(STALE);
  });
  it("passes a single request through", async () => {
    expect(await latestOnly()(later(1, 1))).toBe(1);
  });
});
