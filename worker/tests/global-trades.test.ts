import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { defaultState, validateState } from "../src/storage.js";
import type { WorkerState } from "../src/types.js";
import { collectTrades } from "../src/wallet-tracker.js";
import { MockProvider, NOW_SEC, rawTrade, testConfig, W } from "./fixtures/mocks.js";

/**
 * Global /v2/trades collection: page and time budgets, resuming unread gaps between runs,
 * duplicates and API errors. The mock feed pages newest → oldest with a keyset cursor,
 * like the real API.
 */

const TRACKED = [W.a, W.b];
const BASE = { GLOBAL_TRADES_PAGE_SIZE: 10, WALLET_ACTIVITY_SWEEP_PER_RUN: 0 } satisfies Partial<Config>;

function cfgWith(overrides: Partial<Config> = {}): Config {
  return testConfig({ ...BASE, ...overrides });
}

/** `n` tracked trades, one per minute, newest at `newestTs`. */
function feed(provider: MockProvider, n: number, newestTs: number, prefix = "0x") {
  for (let i = 0; i < n; i++) {
    provider.globalTrades.push(rawTrade({ wallet: i % 2 === 0 ? W.a : W.b, size: 10_000, price: 0.5, ts: newestTs - i * 60, tx: `${prefix}${i}` }));
  }
}

function stateWithCheckpoint(ts: number): WorkerState {
  const s = defaultState();
  s.baselineCompleted = true;
  s.checkpoints.globalTradesTs = ts;
  return s;
}

const txs = (r: Awaited<ReturnType<typeof collectTrades>>) => r.trades.map((t) => t.txHash as string);

describe("global trades: budget and diagnostics", () => {
  it("reads everything back to the checkpoint when the budget suffices", async () => {
    const p = new MockProvider();
    feed(p, 25, NOW_SEC - 10);
    const state = stateWithCheckpoint(NOW_SEC - 3600);
    const r = await collectTrades(p, state, TRACKED, cfgWith({ TRADE_LOOKBACK_OVERLAP_SEC: 0 }), NOW_SEC, false);
    expect(r.trades).toHaveLength(25);
    expect(r.newestGlobalTs).toBe(NOW_SEC - 10);
    expect(r.globalFeed).toMatchObject({ pages: 3, headPages: 3, rows: 25, trackedRows: 25, headComplete: true, stoppedBy: "complete", gapsPending: 0 });
    expect(r.globalFeed.oldestTs).toBe(NOW_SEC - 10 - 24 * 60);
    expect(state.checkpoints.globalTradesGaps).toEqual([]);
    expect(r.errors).toEqual([]);
  });

  it("at the page limit saves the unread rest as a gap instead of losing it", async () => {
    const p = new MockProvider();
    feed(p, 50, NOW_SEC - 10);
    const cp = NOW_SEC - 3 * 3600;
    const state = stateWithCheckpoint(cp);
    const cfg = cfgWith({ GLOBAL_TRADES_MAX_PAGES: 2 });
    const r = await collectTrades(p, state, TRACKED, cfg, NOW_SEC, false);
    expect(r.trades).toHaveLength(20);
    expect(r.globalFeed).toMatchObject({ pages: 2, headComplete: false, stoppedBy: "page_limit", gapsPending: 1 });
    const [gap] = state.checkpoints.globalTradesGaps;
    expect(gap).toMatchObject({ upperTs: NOW_SEC - 10 - 19 * 60, lowerTs: cp - cfg.TRADE_LOOKBACK_OVERLAP_SEC, failures: 0, silent: false });
    expect(gap?.cursor).toBeTruthy();
    // The head checkpoint still advances: everything newer than the gap was read.
    expect(r.newestGlobalTs).toBe(NOW_SEC - 10);
    // A pending gap is not an error (nothing is lost yet).
    expect(r.errors).toEqual([]);
    expect(p.tradePageRequests.every((q) => q.limit === 10)).toBe(true);
  });

  it("stops at the time budget and resumes the rest later", async () => {
    const p = new MockProvider();
    feed(p, 30, NOW_SEC - 10);
    const state = stateWithCheckpoint(NOW_SEC - 3 * 3600);
    let ms = 0;
    // Every clock read costs 60 s: after the first page the 60 s budget is spent.
    const clock = () => (ms += 60_000);
    const r = await collectTrades(p, state, TRACKED, cfgWith({ GLOBAL_TRADES_TIME_BUDGET_SEC: 60 }), NOW_SEC, false, clock);
    expect(r.globalFeed.pages).toBe(1);
    expect(r.globalFeed.stoppedBy).toBe("time_budget");
    expect(state.checkpoints.globalTradesGaps).toHaveLength(1);
  });
});

describe("global trades: resuming between runs", () => {
  it("closes a gap on the next run without missing or duplicating trades, even with new trades on top", async () => {
    const p = new MockProvider();
    const t1 = NOW_SEC;
    feed(p, 50, t1 - 10, "0xold");
    const state = stateWithCheckpoint(t1 - 3 * 3600);
    const cfg = cfgWith({ GLOBAL_TRADES_MAX_PAGES: 2, TRADE_LOOKBACK_OVERLAP_SEC: 0 });
    const r1 = await collectTrades(p, state, TRACKED, cfg, t1, false);
    state.checkpoints.globalTradesTs = r1.newestGlobalTs;

    // 5 minutes later 5 new trades arrive on top of the feed; the budget is 5 pages.
    const t2 = t1 + 300;
    feed(p, 5, t2 - 5, "0xnew");
    const r2 = await collectTrades(p, state, TRACKED, cfgWith({ GLOBAL_TRADES_MAX_PAGES: 5, TRADE_LOOKBACK_OVERLAP_SEC: 0 }), t2, false);
    expect(r2.globalFeed).toMatchObject({ headComplete: true, gapsClosed: 1, gapsPending: 0, stoppedBy: "complete" });
    expect(state.checkpoints.globalTradesGaps).toEqual([]);

    const all = [...txs(r1), ...txs(r2)];
    const expected = [...Array.from({ length: 50 }, (_, i) => `0xold${i}`), ...Array.from({ length: 5 }, (_, i) => `0xnew${i}`)];
    // Every trade was collected; within one run no trade appears twice.
    expect(new Set(all)).toEqual(new Set(expected));
    expect(new Set(txs(r2)).size).toBe(txs(r2).length);
    // The resumed cursor continued exactly below the oldest row of run 1; the head re-read
    // only the trade at the checkpoint itself (inclusive bound).
    expect(txs(r2).filter((x) => x.startsWith("0xold")).sort()).toEqual(
      ["0xold0", ...Array.from({ length: 30 }, (_, i) => `0xold${i + 20}`)].sort(),
    );
    // The checkpoint only follows the head of the feed.
    expect(r2.newestGlobalTs).toBe(t2 - 5);
  });

  it("works through a long backlog over several runs within the per-run budget", async () => {
    const p = new MockProvider();
    feed(p, 100, NOW_SEC - 10);
    const state = stateWithCheckpoint(NOW_SEC - 3 * 3600);
    const cfg = cfgWith({ GLOBAL_TRADES_MAX_PAGES: 3, TRADE_LOOKBACK_OVERLAP_SEC: 0 });
    const seen = new Set<string>();
    let now = NOW_SEC;
    let runs = 0;
    do {
      const r = await collectTrades(p, state, TRACKED, cfg, now, false);
      expect(r.globalFeed.pages).toBeLessThanOrEqual(3);
      for (const x of txs(r)) seen.add(x);
      if (r.newestGlobalTs !== null) state.checkpoints.globalTradesTs = r.newestGlobalTs;
      now += 300;
      runs++;
    } while (state.checkpoints.globalTradesGaps.length > 0 && runs < 10);
    expect(seen.size).toBe(100);
    expect(runs).toBeLessThanOrEqual(5);
  });

  it("marks trades backfilled from a baseline gap as silent history", async () => {
    const p = new MockProvider();
    feed(p, 30, NOW_SEC - 10);
    const state = defaultState();
    const r1 = await collectTrades(p, state, TRACKED, cfgWith({ GLOBAL_TRADES_MAX_PAGES: 1 }), NOW_SEC, true);
    expect(state.checkpoints.globalTradesGaps[0]?.silent).toBe(true);
    state.baselineCompleted = true;
    state.checkpoints.globalTradesTs = r1.newestGlobalTs;
    const r2 = await collectTrades(p, state, TRACKED, cfgWith({ GLOBAL_TRADES_MAX_PAGES: 10 }), NOW_SEC + 300, false);
    const backfilled = r2.trades.filter((t) => !txs(r1).includes(t.txHash as string));
    expect(backfilled.length).toBe(20);
    for (const t of backfilled) expect(r2.silentKeys.has(t.key)).toBe(true);
  });

  it("drops gaps older than the backfill horizon and reports them", async () => {
    const p = new MockProvider();
    const state = stateWithCheckpoint(NOW_SEC - 60);
    state.checkpoints.globalTradesGaps = [{ cursor: "x|y|1|10", upperTs: NOW_SEC - 30 * 3600, lowerTs: NOW_SEC - 32 * 3600, createdAt: NOW_SEC - 30 * 3600, failures: 0, silent: false }];
    const r = await collectTrades(p, state, TRACKED, cfgWith(), NOW_SEC, false);
    expect(state.checkpoints.globalTradesGaps).toEqual([]);
    expect(r.globalFeed.gapsDropped).toBe(1);
    expect(r.errors.some((e) => e.includes("dropped (older than 24h)"))).toBe(true);
  });

  it("keeps at most GLOBAL_TRADES_MAX_GAPS gaps, dropping the oldest with an error", async () => {
    const p = new MockProvider();
    feed(p, 40, NOW_SEC - 10);
    const state = stateWithCheckpoint(NOW_SEC - 3 * 3600);
    state.checkpoints.globalTradesGaps = [1, 2].map((h) => ({ cursor: `c${h}`, upperTs: NOW_SEC - h * 3600 - 4 * 3600, lowerTs: NOW_SEC - h * 3600 - 5 * 3600, createdAt: NOW_SEC - 3600, failures: 0, silent: false }));
    const r = await collectTrades(p, state, TRACKED, cfgWith({ GLOBAL_TRADES_MAX_PAGES: 1, GLOBAL_TRADES_MAX_GAPS: 2 }), NOW_SEC, false);
    expect(state.checkpoints.globalTradesGaps.map((g) => g.cursor)).toHaveLength(2);
    expect(state.checkpoints.globalTradesGaps[1]?.cursor).toBe("c1");
    expect(r.errors.some((e) => e.includes("more than 2 unread gaps"))).toBe(true);
  });
});

describe("global trades: duplicates", () => {
  it("returns each trade once although the overlap window re-reads it", async () => {
    const p = new MockProvider();
    feed(p, 10, NOW_SEC - 10);
    // The same fill returned twice by the API (identical row).
    p.globalTrades.push({ ...p.globalTrades[0] });
    const state = stateWithCheckpoint(NOW_SEC - 120);
    const r = await collectTrades(p, state, TRACKED, cfgWith(), NOW_SEC, false);
    expect(r.trades).toHaveLength(10);
    expect(new Set(r.trades.map((t) => t.key)).size).toBe(10);
  });
});

describe("global trades: API errors", () => {
  it("keeps checkpoint and saved gaps untouched when the first page fails", async () => {
    const p = new MockProvider();
    p.failGlobalTrades = true;
    const state = stateWithCheckpoint(NOW_SEC - 600);
    const gap = { cursor: "c", upperTs: NOW_SEC - 3600, lowerTs: NOW_SEC - 7200, createdAt: NOW_SEC - 600, failures: 0, silent: false };
    state.checkpoints.globalTradesGaps = [gap];
    const r = await collectTrades(p, state, TRACKED, cfgWith(), NOW_SEC, false);
    expect(r.newestGlobalTs).toBeNull();
    expect(r.globalFeedOk).toBe(false);
    expect(r.globalFeed.stoppedBy).toBe("error");
    expect(r.errors).toContain("global trades: HTTP 503: unavailable");
    expect(state.checkpoints.globalTradesGaps).toEqual([gap]);
    expect(p.tradePageRequests).toHaveLength(1);
  });

  it("saves the unread part when the feed fails mid-pagination and resumes it next run", async () => {
    const p = new MockProvider();
    feed(p, 30, NOW_SEC - 10);
    const state = stateWithCheckpoint(NOW_SEC - 3 * 3600);
    p.failGlobalTradesFromPage = 1;
    const r1 = await collectTrades(p, state, TRACKED, cfgWith(), NOW_SEC, false);
    expect(r1.trades).toHaveLength(10);
    expect(r1.newestGlobalTs).toBe(NOW_SEC - 10);
    expect(r1.errors.some((e) => e.includes("HTTP 502") && e.includes("unread part saved"))).toBe(true);
    expect(state.checkpoints.globalTradesGaps).toHaveLength(1);

    p.failGlobalTradesFromPage = null;
    state.checkpoints.globalTradesTs = r1.newestGlobalTs;
    const r2 = await collectTrades(p, state, TRACKED, cfgWith(), NOW_SEC + 60, false);
    expect(new Set([...txs(r1), ...txs(r2)]).size).toBe(30);
    expect(state.checkpoints.globalTradesGaps).toEqual([]);
  });

  it("retries a gap after a transient error and drops it after 3 failed runs", async () => {
    const p = new MockProvider();
    feed(p, 30, NOW_SEC - 10);
    const state = stateWithCheckpoint(NOW_SEC - 3 * 3600);
    await collectTrades(p, state, TRACKED, cfgWith({ GLOBAL_TRADES_MAX_PAGES: 1 }), NOW_SEC, false);
    state.checkpoints.globalTradesTs = NOW_SEC - 10;
    p.failGlobalTradesFromPage = 1;
    for (let run = 1; run <= 3; run++) {
      const r = await collectTrades(p, state, TRACKED, cfgWith({ TRADE_LOOKBACK_OVERLAP_SEC: 0 }), NOW_SEC + run * 60, false);
      if (run < 3) {
        expect(state.checkpoints.globalTradesGaps[0]?.failures).toBe(run);
        expect(r.errors.some((e) => e.includes("retried next run"))).toBe(true);
      } else {
        expect(state.checkpoints.globalTradesGaps).toEqual([]);
        expect(r.errors.some((e) => e.includes("3 failed attempts"))).toBe(true);
      }
    }
  });

  it("drops a gap whose cursor the API rejects (HTTP 400) and reports it", async () => {
    const p = new MockProvider();
    feed(p, 30, NOW_SEC - 10);
    const state = stateWithCheckpoint(NOW_SEC - 3 * 3600);
    await collectTrades(p, state, TRACKED, cfgWith({ GLOBAL_TRADES_MAX_PAGES: 1 }), NOW_SEC, false);
    state.checkpoints.globalTradesTs = NOW_SEC - 10;
    p.rejectCursors = true;
    const r = await collectTrades(p, state, TRACKED, cfgWith({ TRADE_LOOKBACK_OVERLAP_SEC: 0 }), NOW_SEC + 60, false);
    expect(state.checkpoints.globalTradesGaps).toEqual([]);
    expect(r.globalFeed.gapsDropped).toBe(1);
    expect(r.errors.some((e) => e.includes("cursor rejected") && e.includes("may be missed"))).toBe(true);
  });
});

describe("global trades: cursor rejected mid-walk", () => {
  it("reports the unread part as lost at once instead of saving a dead cursor", async () => {
    const p = new MockProvider();
    feed(p, 30, NOW_SEC - 10);
    p.rejectCursors = true;
    const state = stateWithCheckpoint(NOW_SEC - 3 * 3600);
    const r = await collectTrades(p, state, TRACKED, cfgWith(), NOW_SEC, false);
    expect(r.trades).toHaveLength(10);
    expect(r.newestGlobalTs).toBe(NOW_SEC - 10);
    expect(state.checkpoints.globalTradesGaps).toEqual([]);
    expect(r.errors.some((e) => e.includes("cursor rejected"))).toBe(true);
  });
});

describe("global trades: state", () => {
  it("persists gaps and discards malformed ones", () => {
    const good = { cursor: "c", upperTs: 2, lowerTs: 1, createdAt: 3, failures: 0, silent: false };
    const s = validateState({ version: 1, baselineCompleted: true, checkpoints: { globalTradesTs: 5, globalTradesGaps: [good, { cursor: "", upperTs: 1 }, null] } });
    expect(s?.checkpoints.globalTradesGaps).toEqual([good]);
    expect(validateState({ version: 1, baselineCompleted: true })?.checkpoints.globalTradesGaps).toEqual([]);
  });
});
