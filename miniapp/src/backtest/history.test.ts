import { describe, expect, it } from "vitest";
import { fetchHistory } from "./history";

const H = 3_600_000;
const T0 = Date.UTC(2025, 0, 1);
const row = (t: number) => [t, "1", "2", "0.5", "1.5", "10", t + H - 1, "100", 5, "60", "50", "0"];
const noSleep = async () => {};

function fake(total: number, failFirst = 0) {
  let calls = 0;
  let fails = failFirst;
  const f = async (url: string) => {
    calls++;
    if (fails > 0) {
      fails--;
      return new Response("boom", { status: 500 });
    }
    const u = new URL(url);
    const start = Number(u.searchParams.get("startTime"));
    const limit = Number(u.searchParams.get("limit"));
    const first = Math.max(0, Math.ceil((start - T0) / H));
    const rows = [];
    for (let i = first; i < Math.min(total, first + limit); i++) rows.push(row(T0 + i * H));
    return new Response(JSON.stringify(rows), { status: 200 });
  };
  return { f, calls: () => calls };
}

describe("fetchHistory", () => {
  it("pages forward 1000 at a time without duplicates", async () => {
    const x = fake(2500);
    const c = await fetchHistory("BTCUSDT", "1h", T0, T0 + 10_000 * H, x.f, noSleep);
    expect(c).toHaveLength(2500);
    expect(new Set(c.map((k) => k.t)).size).toBe(2500);
    expect(x.calls()).toBe(3);
  });
  it("an unlisted coin (empty first page) returns nothing", async () => {
    expect(await fetchHistory("NEWUSDT", "1h", T0, T0 + 100 * H, fake(0).f, noSleep)).toEqual([]);
  });
  it("retries a failed request", async () => {
    const x = fake(10, 1);
    expect(await fetchHistory("BTCUSDT", "1h", T0, T0 + 100 * H, x.f, noSleep)).toHaveLength(10);
    expect(x.calls()).toBe(2);
  });
  it("stops at endMs", async () => {
    expect(await fetchHistory("BTCUSDT", "1h", T0, T0 + 5 * H, fake(2500).f, noSleep)).toHaveLength(6);
  });
});
