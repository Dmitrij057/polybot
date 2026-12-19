import { describe, expect, it } from "vitest";
import { DataApiClient } from "../src/polymarket.js";
import { defaultState, validateState } from "../src/storage.js";
import type { WorkerState } from "../src/types.js";
import type { HttpClient, HttpRequest } from "../src/utils/http.js";
import { collectTrades, GLOBAL_BACKLOG_MAX_SEGMENTS, GLOBAL_TRADES_PAGE_SIZE } from "../src/wallet-tracker.js";
import { MockProvider, NOW_SEC, rawTrade, testConfig, W } from "./fixtures/mocks.js";

const TRACKED = [W.a, W.b];
const CHECKPOINT = NOW_SEC - 3600;
/** Default overlap re-scans 30 min before the checkpoint. */
const SINCE = CHECKPOINT - 1800;

/** Tiny test pages make the default 30 min re-scan overlap cost many pages; tests that model
 * successive runs use a short overlap so the head pass stays within its budget. */
function cfg(maxPages: number, overlapSec = 1800) {
  return testConfig({ GLOBAL_TRADES_MAX_PAGES: maxPages, WALLET_ACTIVITY_SWEEP_PER_RUN: 0, TRADE_LOOKBACK_OVERLAP_SEC: overlapSec });
}

function stateAt(checkpoint: number | null = CHECKPOINT): WorkerState {
  const s = defaultState();
  s.baselineCompleted = true;
  s.checkpoints.globalTradesTs = checkpoint;
  return s;
}

/** `n` large trades of tracked wallets, one every `step` seconds going back from `newest`. */
function trades(n: number, newest: number, step = 10, prefix = "0xt") {
  return Array.from({ length: n }, (_, i) => rawTrade({ wallet: i % 2 ? W.b : W.a, size: 10_000, price: 0.5, ts: newest - i * step, tx: `${prefix}${i}` }));
}

const txs = (r: { trades: Array<{ txHash: string | null }> }) => r.trades.map((t) => t.txHash as string);

describe("Data API /v2/trades pagination", () => {
  class FakeHttp implements HttpClient {
    requests: HttpRequest[] = [];
    async request(_base: string, req: HttpRequest): Promise<unknown> {
      this.requests.push(req);
      return { data: [], pagination: { next_cursor: this.requests.length < 2 ? "C2" : null } };
    }
  }

  it("re-sends the cash filter on every page (the cursor carries only the seek anchor)", async () => {
    const http = new FakeHttp();
    const client = new DataApiClient(http, "https://data-api.polymarket.com");
    await client.getTrades({ limit: 1000, minCash: 2000, takerOnly: false });
    await client.getTrades({ limit: 1000, minCash: 2000, takerOnly: false, cursor: "C2" });
    expect(http.requests[0]?.query).toMatchObject({ limit: 1000, filter_type: "CASH", filter_amount: 2000, taker_only: false });
    expect(http.requests[0]?.query?.cursor).toBeUndefined();
    // Without the filters the API silently walks the unfiltered feed (all trades, taker side only).
    expect(http.requests[1]?.query).toMatchObject({ cursor: "C2", filter_type: "CASH", filter_amount: 2000, taker_only: false });
    expect(http.requests[1]?.query?.limit).toBeUndefined(); // the cursor's page size wins
    expect(http.requests[1]?.query).not.toHaveProperty("offset");
  });

  it("requests the API maximum page size", async () => {
    const p = new MockProvider();
    p.globalTrades = trades(3, NOW_SEC - 60);
    const seen: number[] = [];
    const orig = p.recentLargeTrades.bind(p);
    p.recentLargeTrades = async (min, limit, cursor) => (seen.push(limit), orig(min, limit, cursor));
    await collectTrades(p, stateAt(), TRACKED, cfg(12), NOW_SEC, false);
    expect(GLOBAL_TRADES_PAGE_SIZE).toBe(1000);
    expect(seen).toEqual([1000]);
  });
});

describe("global trade collection", () => {
  it("reads back to the checkpoint within the budget and reports a complete collection", async () => {
    const p = new MockProvider();
    p.maxTradesPageSize = 10;
    p.globalTrades = trades(35, NOW_SEC - 60, 100); // spans ~58 min, all newer than SINCE
    p.globalTrades.push(rawTrade({ wallet: W.a, size: 10_000, price: 0.5, ts: SINCE - 500, tx: "0xold" }));
    p.globalTrades.push(rawTrade({ wallet: W.noob, size: 10_000, price: 0.5, ts: NOW_SEC - 30, tx: "0xuntracked" }));
    const state = stateAt();
    const r = await collectTrades(p, state, TRACKED, cfg(12), NOW_SEC, false);
    expect(r.errors).toEqual([]);
    expect(r.trades).toHaveLength(35);
    expect(txs(r)).not.toContain("0xold");
    expect(r.newestGlobalTs).toBe(NOW_SEC - 30);
    expect(state.checkpoints.globalBacklog).toEqual([]);
    expect(r.globalStats).toMatchObject({ pages: 4, headPages: 4, backlogPages: 0, rows: 37, trackedRows: 35, headStop: "reached_checkpoint", backlogSegments: 0, lostSegments: 0, sinceTs: SINCE });
    expect(r.globalStats.newestTs).toBe(NOW_SEC - 30);
    expect(r.globalStats.oldestTs).toBe(SINCE - 500);
  });

  it("does not stop on an empty page while the API still returns a cursor", async () => {
    const p = new MockProvider();
    p.globalTrades = trades(5, NOW_SEC - 60);
    const orig = p.recentLargeTrades.bind(p);
    let call = 0;
    p.recentLargeTrades = async (min, limit, cursor) => (call++ === 0 ? { rows: [], nextCursor: null === cursor ? "EMPTY" : null } : orig(min, limit, null));
    const r = await collectTrades(p, stateAt(), TRACKED, cfg(12), NOW_SEC, false);
    expect(r.trades).toHaveLength(5);
    expect(r.globalStats.headPages).toBe(2);
  });

  it("at the page limit saves the unread gap instead of dropping it, and advances the checkpoint", async () => {
    const p = new MockProvider();
    p.maxTradesPageSize = 10;
    p.globalTrades = trades(50, NOW_SEC - 60, 60); // 50 min of trades, all after SINCE
    const state = stateAt();
    const r = await collectTrades(p, state, TRACKED, cfg(2), NOW_SEC, false);
    expect(r.trades).toHaveLength(20);
    expect(r.newestGlobalTs).toBe(NOW_SEC - 60);
    expect(r.errors).toEqual([]); // nothing is lost: the gap is resumed by the next run
    expect(state.checkpoints.globalBacklog).toHaveLength(1);
    const seg = state.checkpoints.globalBacklog[0]!;
    expect(seg).toMatchObject({ untilTs: SINCE, readToTs: NOW_SEC - 60 - 19 * 60, createdAt: NOW_SEC, silent: false });
    expect(seg.cursor).toBeTruthy();
    expect(r.globalStats).toMatchObject({ headStop: "page_limit", backlogSegments: 1, backlogUnreadFromTs: SINCE, backlogUnreadToTs: seg.readToTs, lostSegments: 0 });
  });

  it("resumes the saved gap on the next run: every trade exactly once, despite new trades at the head", async () => {
    const p = new MockProvider();
    p.maxTradesPageSize = 10;
    p.globalTrades = trades(50, NOW_SEC - 60, 60);
    const state = stateAt();
    const r1 = await collectTrades(p, state, TRACKED, cfg(2), NOW_SEC, false);
    state.checkpoints.globalTradesTs = r1.newestGlobalTs;

    // Next run, 5 min later: 3 new trades arrived at the head.
    const t2 = NOW_SEC + 300;
    p.globalTrades.push(...trades(3, t2 - 10, 10, "0xnew"));
    const r2 = await collectTrades(p, state, TRACKED, cfg(5, 60), t2, false);
    expect(r2.errors).toEqual([]);
    expect(r2.globalStats.headStop).toBe("reached_checkpoint");
    expect(r2.globalStats.backlogPages).toBeGreaterThan(0);
    expect(state.checkpoints.globalBacklog).toEqual([]); // gap closed
    expect(r2.newestGlobalTs).toBe(t2 - 10); // backlog rows never move the checkpoint

    const all = [...txs(r1), ...txs(r2)];
    const expected = [...Array.from({ length: 50 }, (_, i) => `0xt${i}`), "0xnew0", "0xnew1", "0xnew2"];
    // Every trade collected; the only repeats are head-pass rows inside the re-scan overlap.
    expect(new Set(all)).toEqual(new Set(expected));
    const backlogOnly = txs(r2).filter((x) => x.startsWith("0xt"));
    const overlapRepeats = backlogOnly.filter((x) => txs(r1).includes(x));
    // Backlog rows strictly continue where run 1 stopped (no re-read of the 20 rows it saw)…
    const resumed = backlogOnly.filter((x) => Number(x.slice(3)) >= 20);
    expect(new Set(resumed)).toEqual(new Set(Array.from({ length: 30 }, (_, i) => `0xt${i + 20}`)));
    // …and repeats only come from the head overlap window, which dedup absorbs downstream.
    for (const x of overlapRepeats) expect(Number(x.slice(3))).toBeLessThan(20);
  });

  it("drains a large gap over several runs within the per-run page budget", async () => {
    const p = new MockProvider();
    p.maxTradesPageSize = 10;
    p.globalTrades = trades(100, NOW_SEC - 60, 30); // 50 min
    const state = stateAt();
    const seen = new Set<string>();
    let now = NOW_SEC;
    const pagesPerRun: number[] = [];
    for (let run = 0; run < 6; run++) {
      const r = await collectTrades(p, state, TRACKED, cfg(3, 60), now, false);
      expect(r.errors).toEqual([]);
      pagesPerRun.push(r.globalStats.pages);
      for (const x of txs(r)) seen.add(x);
      if (r.newestGlobalTs !== null) state.checkpoints.globalTradesTs = Math.max(state.checkpoints.globalTradesTs ?? 0, r.newestGlobalTs);
      now += 300;
      if (state.checkpoints.globalBacklog.length === 0) break;
    }
    expect(state.checkpoints.globalBacklog).toEqual([]);
    expect(seen.size).toBe(100);
    expect(Math.max(...pagesPerRun)).toBeLessThanOrEqual(3); // never exceeds the budget
  });

  it("removes repeated rows (identical fills / pagination overlap) and keeps timestamps", async () => {
    const p = new MockProvider();
    const row = rawTrade({ wallet: W.a, size: 10_000, price: 0.5, ts: NOW_SEC - 120, tx: "0xdup" });
    p.globalTrades = [row, { ...row }, rawTrade({ wallet: W.a, size: 4_000, price: 0.5, ts: NOW_SEC - 100, tx: "0xdup" })];
    const r = await collectTrades(p, stateAt(), TRACKED, cfg(12), NOW_SEC, false);
    expect(r.trades).toHaveLength(1);
    // The repeated identical row counts once; the second fill of the same order is summed.
    expect(r.trades[0]).toMatchObject({ txHash: "0xdup", size: 14_000, usd: 7_000, timestamp: NOW_SEC - 100 });
  });

  it("ignores rows newer than the saved gap when resuming it", async () => {
    const p = new MockProvider();
    const state = stateAt();
    p.globalTrades = trades(4, NOW_SEC - 60, 60);
    // A forged cursor pointing at the head: the segment only accepts rows inside its gap.
    state.checkpoints.globalBacklog = [{ cursor: `0:1000:${NOW_SEC + 1}:999999`, untilTs: SINCE, readToTs: NOW_SEC - 150, createdAt: NOW_SEC - 600, silent: false }];
    state.checkpoints.globalTradesTs = NOW_SEC; // head pass reads nothing in the window
    const r = await collectTrades(p, state, TRACKED, cfg(12), NOW_SEC, false);
    expect(txs(r).sort()).toEqual(["0xt0", "0xt1", "0xt2", "0xt3"].sort()); // head overlap re-scan
    expect(r.globalStats.trackedRows).toBe(4 + 2); // backlog kept only 0xt2, 0xt3 (≤ readToTs)
  });
});

describe("global trade collection: API errors", () => {
  it("head pass failing mid-pagination keeps the checkpoint and leaves saved gaps untouched", async () => {
    const p = new MockProvider();
    p.maxTradesPageSize = 10;
    p.globalTrades = trades(50, NOW_SEC - 60, 60);
    p.failGlobalTradesFromPage = 1;
    const state = stateAt();
    const saved = { cursor: "0:10:1:1", untilTs: NOW_SEC - 7200, readToTs: NOW_SEC - 6000, createdAt: NOW_SEC - 900, silent: false };
    state.checkpoints.globalBacklog = [saved];
    const r = await collectTrades(p, state, TRACKED, cfg(5), NOW_SEC, false);
    expect(r.newestGlobalTs).toBeNull(); // checkpoint kept → next run re-reads the window
    expect(r.trades).toHaveLength(10);
    expect(r.errors.some((e) => e.includes("HTTP 502"))).toBe(true);
    expect(r.errors.some((e) => e.includes("checkpoint kept"))).toBe(true);
    expect(state.checkpoints.globalBacklog).toEqual([saved]);
    expect(p.tradeCursors).toHaveLength(2); // backlog not attempted while the feed is failing
    expect(r.globalStats.headStop).toBe("error");
  });

  it("head pass failing on the first page reports the feed as down", async () => {
    const p = new MockProvider();
    p.failGlobalTrades = true;
    const r = await collectTrades(p, stateAt(), TRACKED, cfg(5), NOW_SEC, false);
    expect(r.globalFeedOk).toBe(false);
    expect(r.newestGlobalTs).toBeNull();
    expect(r.errors).toEqual(["global trades: HTTP 503: unavailable"]);
  });

  it("a transient backlog error keeps the gap with its progress for the next run", async () => {
    const p = new MockProvider();
    p.maxTradesPageSize = 10;
    p.globalTrades = trades(50, NOW_SEC - 60, 60);
    const state = stateAt();
    await collectTrades(p, state, TRACKED, cfg(2), NOW_SEC, false); // saves gap at page 2
    state.checkpoints.globalTradesTs = NOW_SEC - 60;
    const seg = state.checkpoints.globalBacklog[0]!;
    p.failGlobalTradesFromPage = 3; // backlog page 2 → ok, page 3 → 502
    const r = await collectTrades(p, state, TRACKED, cfg(5, 60), NOW_SEC + 60, false);
    expect(r.errors.some((e) => e.includes("will be resumed next run"))).toBe(true);
    expect(state.checkpoints.globalBacklog).toHaveLength(1);
    const after = state.checkpoints.globalBacklog[0]!;
    expect(after.cursor).not.toBe(seg.cursor); // progress kept
    expect(after.readToTs).toBeLessThan(seg.readToTs);
    expect(after.untilTs).toBe(seg.untilTs);

    p.failGlobalTradesFromPage = null;
    const r3 = await collectTrades(p, state, TRACKED, cfg(5, 60), NOW_SEC + 120, false);
    expect(r3.errors).toEqual([]);
    expect(state.checkpoints.globalBacklog).toEqual([]);
  });

  it("a rejected cursor (HTTP 400) gives the gap up and reports its time range", async () => {
    const p = new MockProvider();
    p.globalTrades = trades(3, NOW_SEC - 60);
    p.rejectTradeCursors = true;
    const state = stateAt();
    state.checkpoints.globalBacklog = [{ cursor: "bad", untilTs: NOW_SEC - 7200, readToTs: NOW_SEC - 5400, createdAt: NOW_SEC - 600, silent: false }];
    const r = await collectTrades(p, state, TRACKED, cfg(5), NOW_SEC, false);
    expect(state.checkpoints.globalBacklog).toEqual([]);
    expect(r.globalStats.lostSegments).toBe(1);
    const msg = r.errors.find((e) => e.includes("given up"));
    expect(msg).toContain(new Date((NOW_SEC - 7200) * 1000).toISOString());
    expect(msg).toContain(new Date((NOW_SEC - 5400) * 1000).toISOString());
    expect(msg).toContain("cursor rejected");
    expect(r.trades).toHaveLength(3); // head pass unaffected
  });
});

describe("global trade collection: backlog limits", () => {
  it("gives up gaps older than the 48 h trade window and clamps partly old ones", async () => {
    const p = new MockProvider();
    const state = stateAt();
    state.checkpoints.globalBacklog = [
      { cursor: "0:1000:1:1", untilTs: NOW_SEC - 72 * 3600, readToTs: NOW_SEC - 50 * 3600, createdAt: NOW_SEC - 86400, silent: false },
    ];
    const r = await collectTrades(p, state, TRACKED, cfg(5), NOW_SEC, false);
    expect(state.checkpoints.globalBacklog).toEqual([]);
    expect(r.errors.some((e) => e.includes("older than the 48 h trade window"))).toBe(true);

    const s2 = stateAt();
    s2.checkpoints.globalBacklog = [{ cursor: "0:1000:1:1", untilTs: NOW_SEC - 72 * 3600, readToTs: NOW_SEC - 40 * 3600, createdAt: NOW_SEC, silent: false }];
    await collectTrades(p, s2, TRACKED, cfg(0 + 1), NOW_SEC, false); // head uses the only page
    expect(s2.checkpoints.globalBacklog[0]?.untilTs).toBe(NOW_SEC - 48 * 3600);
  });

  it(`keeps at most ${GLOBAL_BACKLOG_MAX_SEGMENTS} gaps, the newest ones`, async () => {
    const p = new MockProvider();
    p.maxTradesPageSize = 1;
    p.globalTrades = trades(5, NOW_SEC - 60, 600);
    const state = stateAt();
    state.checkpoints.globalBacklog = Array.from({ length: GLOBAL_BACKLOG_MAX_SEGMENTS }, (_, i) => ({
      cursor: `0:1:${NOW_SEC - 10_000 - i * 1000}:1`,
      untilTs: NOW_SEC - 10_900 - i * 1000,
      readToTs: NOW_SEC - 10_000 - i * 1000,
      createdAt: NOW_SEC - 600,
      silent: false,
    }));
    const r = await collectTrades(p, state, TRACKED, cfg(1), NOW_SEC, false); // head hits the limit → new gap
    expect(state.checkpoints.globalBacklog).toHaveLength(GLOBAL_BACKLOG_MAX_SEGMENTS);
    expect(state.checkpoints.globalBacklog[0]?.createdAt).toBe(NOW_SEC); // newest gap first
    expect(r.globalStats.lostSegments).toBe(1);
    expect(r.errors.some((e) => e.includes(`more than ${GLOBAL_BACKLOG_MAX_SEGMENTS} unread gaps`))).toBe(true);
  });

  it("trades of a gap left by the baseline stay history (silent)", async () => {
    const p = new MockProvider();
    p.maxTradesPageSize = 10;
    p.globalTrades = trades(30, NOW_SEC - 60, 60);
    const state = stateAt(null);
    await collectTrades(p, state, TRACKED, cfg(1), NOW_SEC, true);
    expect(state.checkpoints.globalBacklog[0]?.silent).toBe(true);
    state.checkpoints.globalTradesTs = NOW_SEC - 60;
    const r = await collectTrades(p, state, TRACKED, cfg(5), NOW_SEC + 60, false);
    const backlogTx = txs(r).filter((x) => Number(x.slice(3)) >= 10);
    expect(backlogTx.length).toBe(20);
    const silent = r.trades.filter((t) => r.silentKeys.has(t.key)).map((t) => t.txHash);
    expect(new Set(silent)).toEqual(new Set(backlogTx));
  });
});

describe("state validation of the backlog", () => {
  it("defaults missing fields and drops malformed segments", () => {
    const legacy = JSON.parse(JSON.stringify(defaultState()));
    delete legacy.checkpoints.globalBacklog;
    delete legacy.globalFeedStats;
    const v = validateState(legacy)!;
    expect(v.checkpoints.globalBacklog).toEqual([]);
    expect(v.globalFeedStats).toBeNull();

    const good = { cursor: "c", untilTs: 1, readToTs: 2, createdAt: 3, silent: false };
    legacy.checkpoints.globalBacklog = [good, { cursor: "", untilTs: 1, readToTs: 2, createdAt: 3, silent: false }, { cursor: "x" }, null];
    expect(validateState(legacy)!.checkpoints.globalBacklog).toEqual([good]);
  });
});
