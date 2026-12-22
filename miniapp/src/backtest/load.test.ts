import { describe, expect, it } from "vitest";
import { COINS } from "../live/coins";
import { loadMarket } from "./load";

const kline = (t: number) => [t, "1", "1", "1", "1", "1", t + 3_599_999, "10", 1, "1", "5", "0"];

describe("loadMarket", () => {
  it("returns candles by coin and reports the coin that failed", async () => {
    const errors: Record<string, string> = {};
    const f = async (u: string) => (u.includes("ETHUSDT") ? new Response("{}", { status: 400 }) : new Response(JSON.stringify([kline(0), kline(3_600_000)])));
    const m = await loadMarket("1h", 0, 3_600_000, errors, f, COINS.slice(0, 2), async () => {});
    expect(m.get("BTC")?.map((c) => c.t)).toEqual([0, 3_600_000]);
    expect(m.has("ETH")).toBe(false);
    expect(errors).toEqual({ ETH: "HTTP 400" });
  });
});
