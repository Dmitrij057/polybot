import { describe, expect, it } from "vitest";
import { DataApiClient, GammaClient, nextCursorOf, normalizeClosedPosition, normalizeLeaderboardRow } from "../src/polymarket.js";
import type { HttpClient, HttpRequest } from "../src/utils/http.js";
import { COND, NOW_SEC, rawMarket, rawTrade, W } from "./fixtures/mocks.js";

/** Records requests and answers with queued payloads (no network). */
class FakeHttp implements HttpClient {
  requests: HttpRequest[] = [];
  constructor(private readonly answers: Array<(req: HttpRequest) => unknown>) {}
  async request(_base: string, req: HttpRequest): Promise<unknown> {
    this.requests.push(req);
    const next = this.answers.shift();
    return next ? next(req) : { data: [], pagination: { next_cursor: null } };
  }
}

describe("Data API v2 client", () => {
  it("reads the v2 leaderboard envelope and follows cursors with no other params", async () => {
    const http = new FakeHttp([
      () => ({
        data: [
          { rank: 1, user_id: W.a.toUpperCase().replace("0X", "0x"), pnl: 580072.87, volume: 1531050.6, user_name: "fantasy7788", profile_image: "", verified: false },
          { rank: 2, user_id: W.b, pnl: 509537.6, volume: 581131.7, user_name: `${W.b}-1766317541188`, profile_image: "", verified: true },
        ],
        pagination: { limit: 2, offset: 0, has_more: true, next_cursor: "CUR1" },
      }),
    ]);
    const client = new DataApiClient(http, "https://data-api.polymarket.com");
    const page = await client.getLeaderboardPage("PNL", "all", 2, null);
    expect(http.requests[0]?.path).toBe("/v2/leaderboard");
    expect(http.requests[0]?.query).toMatchObject({ time_period: "all", sort_by: "PNL", limit: 2 });
    expect(page.rows[0]?.wallet).toBe(W.a);
    expect(page.rows[0]?.name).toBe("fantasy7788");
    expect(page.rows[1]?.name).toBeNull(); // auto-generated address name
    expect(page.nextCursor).toBe("CUR1");
    await client.getLeaderboardPage("PNL", "all", 2, "CUR1");
    expect(http.requests[1]?.query).toEqual({ cursor: "CUR1" });
  });

  it("calls /v2/trades with the cash filter and never sends offset", async () => {
    const http = new FakeHttp([() => ({ data: [rawTrade({ wallet: W.a, size: 10000, price: 0.5, ts: NOW_SEC })], pagination: { next_cursor: null } })]);
    const client = new DataApiClient(http, "https://data-api.polymarket.com");
    const res = await client.getTrades({ limit: 500, minCash: 2000 });
    expect(http.requests[0]?.path).toBe("/v2/trades");
    expect(http.requests[0]?.query).toMatchObject({ filter_type: "CASH", filter_amount: 2000, taker_only: false, limit: 500 });
    expect(http.requests[0]?.query).not.toHaveProperty("offset");
    expect(res.rows).toHaveLength(1);
    expect(res.nextCursor).toBeNull();
  });

  it("loads closed positions via /v2/positions?status=CLOSED sorted by time, across pages", async () => {
    const row = (i: number) => ({ condition_id: `0xc${i}`, token_id: `${i}`, avg_price: 0.4, total_size: 1000, realized_pnl: 100, last_event_at: NOW_SEC - i, status: "CLOSED", outcome: "Yes" });
    const http = new FakeHttp([
      () => ({ data: [row(1), row(2)], pagination: { next_cursor: "P2" } }),
      () => ({ data: [row(3)], pagination: { next_cursor: null } }),
    ]);
    const client = new DataApiClient(http, "https://data-api.polymarket.com");
    const res = await client.getClosedPositions(W.a, 10);
    expect(http.requests[0]?.query).toMatchObject({ user: W.a, status: "CLOSED", sort_by: "TIMESTAMP", sort_direction: "DESC" });
    expect(http.requests[1]?.query).toEqual({ cursor: "P2" });
    expect(res.positions).toHaveLength(3);
    expect(res.truncated).toBe(false);
    expect(res.positions[0]).toMatchObject({ conditionId: "0xc1", totalBought: 1000, avgPrice: 0.4, timestamp: NOW_SEC - 1 });
  });

  it("marks closed history as truncated when the cap is reached", async () => {
    const http = new FakeHttp([() => ({ data: [{ condition_id: "0x1", realized_pnl: 1, avg_price: 0.5, total_size: 10 }], pagination: { next_cursor: "MORE" } })]);
    const client = new DataApiClient(http, "https://data-api.polymarket.com");
    expect((await client.getClosedPositions(W.a, 1)).truncated).toBe(true);
  });

  it("parses helpers defensively", () => {
    expect(nextCursorOf({ pagination: { next_cursor: "x" } })).toBe("x");
    expect(nextCursorOf([])).toBeNull();
    expect(normalizeLeaderboardRow({ rank: 1 })).toBeNull();
    expect(normalizeClosedPosition({ condition_id: "0x1" }, W.a)).toBeNull();
  });
});

describe("Gamma client", () => {
  it("re-queries ids missing from the default (open) answer with closed=true", async () => {
    const closedId = "0xdead000000000000000000000000000000000000000000000000000000000000";
    const http = new FakeHttp([() => [rawMarket()], () => [rawMarket({ conditionId: closedId, closed: true, outcomePrices: '["1","0"]' })]]);
    const gamma = new GammaClient(http, "https://gamma-api.polymarket.com");
    const markets = await gamma.getMarketsByConditionIds([COND, closedId]);
    expect(http.requests[0]?.query).toMatchObject({ condition_ids: [COND, closedId], include_tag: true });
    expect(http.requests[1]?.query).toMatchObject({ condition_ids: [closedId], closed: true });
    expect(markets.map((m) => m.closed)).toEqual([false, true]);
  });
});
