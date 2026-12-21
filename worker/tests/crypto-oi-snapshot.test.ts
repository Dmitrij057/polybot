import { describe, expect, it } from "vitest";
import { buildOiFile, LIVE_COINS } from "../src/crypto/oi-snapshot.js";
import type { HttpClient, HttpRequest } from "../src/utils/http.js";

const H = 3_600_000;
const okx = (data: unknown) => ({ code: "0", msg: "", data });

function fakeHttp(fail: Set<string> = new Set()): { http: HttpClient; calls: HttpRequest[] } {
  const calls: HttpRequest[] = [];
  return {
    calls,
    http: {
      async request(_base, req) {
        calls.push(req);
        const inst = String(req.query?.instId);
        if (fail.has(inst)) throw new Error("HTTP 429");
        if (req.path.endsWith("open-interest-history")) return okx([["1797858000000", "1", "1", "1100"], [String(1797858000000 - H), "1", "1", "1000"]]);
        return okx([["1797858000000", "2.45"]]);
      },
    },
  };
}

describe("buildOiFile", () => {
  it("covers the 20 live coins", () => {
    expect(LIVE_COINS).toHaveLength(20);
    expect(LIVE_COINS).toContain("TRX");
  });
  it("stores ascending OI points and the latest long/short ratio", async () => {
    const { http, calls } = fakeHttp();
    const f = await buildOiFile(http, 1797859000000, ["BTC"], async () => {});
    expect(f.generatedAt).toBe(1797859000000);
    expect(f.coins.BTC).toEqual({ oi: [[1797858000000 - H, 1000], [1797858000000, 1100]], ls: [1797858000000, 2.45] });
    expect(calls[0]?.query).toMatchObject({ instId: "BTC-USDT-SWAP", period: "1H", limit: 48 });
  });
  it("records the error of one coin and keeps the others", async () => {
    const f = await buildOiFile(fakeHttp(new Set(["ETH-USDT-SWAP"])).http, 1, ["BTC", "ETH"], async () => {});
    expect(f.coins.BTC?.oi).toHaveLength(2);
    expect(f.coins.ETH).toMatchObject({ oi: [], ls: null });
    expect(f.coins.ETH?.error).toContain("429");
  });
});
