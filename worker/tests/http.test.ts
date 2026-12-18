import { describe, expect, it } from "vitest";
import { buildUrl, FetchHttpClient, HttpError } from "../src/utils/http.js";
import { mapLimit } from "../src/utils/concurrency.js";
import { TtlCache } from "../src/utils/cache.js";

function client(responses: Array<() => Response | Promise<Response>>, retries = 3) {
  let calls = 0;
  const delays: number[] = [];
  const c = new FetchHttpClient({
    timeoutMs: 1000,
    retries,
    baseDelayMs: 100,
    maxDelayMs: 1000,
    concurrency: 2,
    userAgent: "test",
    fetchImpl: async () => {
      const r = responses[Math.min(calls, responses.length - 1)]!;
      calls++;
      return r();
    },
    sleepImpl: async (ms) => {
      delays.push(ms);
    },
  });
  return { c, delays, calls: () => calls };
}

describe("http client", () => {
  it("builds urls with repeated array params", () => {
    expect(buildUrl("https://gamma-api.polymarket.com", "/markets", { condition_ids: ["a", "b"], limit: 5, x: undefined })).toBe(
      "https://gamma-api.polymarket.com/markets?condition_ids=a&condition_ids=b&limit=5",
    );
  });

  it("retries 5xx and 429 (honouring Retry-After), then succeeds", async () => {
    const { c, delays, calls } = client([
      () => new Response("oops", { status: 503 }),
      () => new Response("slow down", { status: 429, headers: { "retry-after": "2" } }),
      () => new Response(JSON.stringify([{ ok: 1 }]), { status: 200 }),
    ]);
    await expect(c.request("https://x.test", { path: "/a" })).resolves.toEqual([{ ok: 1 }]);
    expect(calls()).toBe(3);
    expect(delays[1]).toBe(2000);
  });

  it("does not retry 4xx client errors", async () => {
    const { c, calls } = client([() => new Response("bad", { status: 400 })]);
    await expect(c.request("https://x.test", { path: "/a" })).rejects.toBeInstanceOf(HttpError);
    expect(calls()).toBe(1);
  });

  it("gives up after the retry budget", async () => {
    const { c, calls } = client([() => new Response("down", { status: 500 })], 2);
    await expect(c.request("https://x.test", { path: "/a" })).rejects.toThrow(/HTTP 500/);
    expect(calls()).toBe(3);
  });
});

describe("helpers", () => {
  it("mapLimit preserves order and caps concurrency", async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("TtlCache expires and coalesces loads", async () => {
    let t = 0;
    let loads = 0;
    const cache = new TtlCache<number>(100, () => t);
    const loader = async () => ++loads;
    await Promise.all([cache.getOrLoad("k", loader), cache.getOrLoad("k", loader)]);
    expect(loads).toBe(1);
    t = 200;
    await cache.getOrLoad("k", loader);
    expect(loads).toBe(2);
  });
});
