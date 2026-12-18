import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runOnce } from "../src/engine.js";
import { defaultState, JsonFileStorage, loadAll, validateState } from "../src/storage.js";
import type { NotificationProvider } from "../src/telegram.js";
import type { Signal } from "../src/types.js";
import { book, closedHistory, COND, market, MockProvider, NOW_MS, NOW_SEC, rawTrade, testConfig, TOKEN_YES, W } from "./fixtures/mocks.js";

class RecordingNotifier implements NotificationProvider {
  sent: Signal[] = [];
  async sendSignal(s: Signal) {
    this.sent.push(s);
    return { delivered: 1, failed: 0 };
  }
  async sendText() {
    return true;
  }
}

function setupProvider(): MockProvider {
  const p = new MockProvider();
  const wallets = [W.a, W.b, W.c, W.d];
  p.leaderboard = wallets.map((w, i) => ({ wallet: w, name: `trader${i}`, pnl: 500_000 - i * 50_000, volume: 5_000_000 - i * 100_000 }));
  for (const w of wallets) p.closed.set(w, closedHistory(w, 150, { win: 4000, loss: 2000 }));
  p.closed.set(W.noob, closedHistory(W.noob, 5));
  p.marketsById.set(COND, market());
  p.books.set(TOKEN_YES, book());
  p.mids.set(TOKEN_YES, 0.66);
  return p;
}

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "psm-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const cfg = testConfig({ MIN_SIGNAL_SCORE: 60 });

describe("baseline and incremental runs", () => {
  it("first run records history without sending, later runs alert only new trades once", async () => {
    const provider = setupProvider();
    provider.globalTrades = [
      rawTrade({ wallet: W.a, size: 30_000, price: 0.6, ts: NOW_SEC - 600, tx: "0xhist1" }),
      rawTrade({ wallet: W.b, size: 30_000, price: 0.61, ts: NOW_SEC - 300, tx: "0xhist2" }),
    ];
    const storage = new JsonFileStorage(path.join(dir, "data"));
    const notifier = new RecordingNotifier();
    const deps = { cfg, provider, storage, notifier, telegram: null, publicDir: path.join(dir, "public"), dryRun: false };

    // Run 1: baseline.
    const r1 = await runOnce({ ...deps, now: () => NOW_MS });
    expect(r1.baseline).toBe(true);
    expect(r1.alertsSent).toBe(0);
    expect(notifier.sent).toHaveLength(0);
    const after1 = await loadAll(storage);
    expect(after1.data.state.baselineCompleted).toBe(true);
    expect(Object.keys(after1.data.state.processedTrades).length).toBeGreaterThanOrEqual(2);

    // Run 2: two new trades from smart wallets in the same direction.
    const t2 = NOW_SEC + 300;
    provider.globalTrades.push(
      rawTrade({ wallet: W.c, size: 40_000, price: 0.63, ts: t2 - 120, tx: "0xnew1" }),
      rawTrade({ wallet: W.d, size: 35_000, price: 0.64, ts: t2 - 60, tx: "0xnew2" }),
      rawTrade({ wallet: W.noob, size: 90_000, price: 0.64, ts: t2 - 60, tx: "0xnoob" }),
    );
    const r2 = await runOnce({ ...deps, now: () => t2 * 1000 });
    expect(r2.baseline).toBe(false);
    expect(r2.alertsSent).toBe(1); // collapsed into one consensus alert
    const alert = notifier.sent[0]!;
    expect(alert.kind).toBe("CONSENSUS");
    expect(alert.consensus?.uniqueWallets).toBeGreaterThanOrEqual(3);
    expect(notifier.sent.some((s) => s.txHash === "0xhist1" || s.txHash === "0xhist2")).toBe(false);
    expect(notifier.sent.some((s) => s.wallet === W.noob)).toBe(false);

    // Run 3: same API data again → no duplicates.
    const r3 = await runOnce({ ...deps, now: () => (t2 + 300) * 1000 });
    expect(r3.alertsSent).toBe(0);
    expect(notifier.sent).toHaveLength(1);

    // Public data was written for the Mini App and contains no secrets.
    const pub = await fs.readFile(path.join(dir, "public", "signals.json"), "utf8");
    expect(JSON.parse(pub).signals.length).toBeGreaterThanOrEqual(1);
    const status = await fs.readFile(path.join(dir, "public", "status.json"), "utf8");
    expect(status).not.toMatch(/TOKEN|SUPABASE_KEY|subscribers/i);
  });
});

describe("recovery after errors", () => {
  it("does not lose a trade when market metadata fails, and alerts on the next run", async () => {
    const provider = setupProvider();
    const storage = new JsonFileStorage(path.join(dir, "data"));
    const notifier = new RecordingNotifier();
    const deps = { cfg, provider, storage, notifier, telegram: null, publicDir: null, dryRun: false };
    await runOnce({ ...deps, now: () => NOW_MS }); // baseline, nothing to send

    const t = NOW_SEC + 300;
    provider.globalTrades.push(rawTrade({ wallet: W.a, size: 60_000, price: 0.6, ts: t - 60, tx: "0xretry" }));
    provider.failMarkets = true;
    const r2 = await runOnce({ ...deps, now: () => t * 1000 });
    expect(r2.alertsSent).toBe(0);
    expect(r2.errors.some((e) => e.startsWith("markets"))).toBe(true);

    provider.failMarkets = false;
    const r3 = await runOnce({ ...deps, now: () => (t + 300) * 1000 });
    expect(r3.signalsCreated).toBe(1);
    expect(notifier.sent.map((s) => s.txHash)).toEqual(["0xretry"]);
  });

  it("keeps the previous checkpoint and data when the trade feed is down", async () => {
    const provider = setupProvider();
    const storage = new JsonFileStorage(path.join(dir, "data"));
    const deps = { cfg, provider, storage, notifier: new RecordingNotifier(), telegram: null, publicDir: null, dryRun: false };
    provider.globalTrades = [rawTrade({ wallet: W.a, size: 30_000, price: 0.6, ts: NOW_SEC - 60, tx: "0x1" })];
    await runOnce({ ...deps, now: () => NOW_MS });
    const before = (await loadAll(storage)).data;
    provider.failGlobalTrades = true;
    const r = await runOnce({ ...deps, now: () => NOW_MS + 300_000 });
    expect(r.errors.some((e) => e.startsWith("global trades"))).toBe(true);
    const after = (await loadAll(storage)).data;
    expect(after.state.checkpoints.globalTradesTs).toBe(before.state.checkpoints.globalTradesTs);
    expect(Object.keys(after.wallets.wallets).length).toBe(Object.keys(before.wallets.wallets).length);
  });

  it("restores a corrupted file from backup without touching the other files", async () => {
    const dataDir = path.join(dir, "data");
    const storage = new JsonFileStorage(dataDir);
    const state = defaultState();
    state.baselineCompleted = true;
    state.processedTrades = { k1: NOW_SEC };
    await storage.save("state", state);
    await storage.save("state", { ...state, counters: { ...state.counters, runs: 2 } }); // creates backup of v1
    await storage.save("signals", { updatedAt: 1, signals: [] });
    await fs.writeFile(path.join(dataDir, "state.json"), "{ broken json", "utf8");
    await fs.writeFile(path.join(dataDir, "performance.json"), "]]]", "utf8");

    const { data, sources } = await loadAll(storage);
    expect(sources.state).toBe("backup");
    expect(data.state.baselineCompleted).toBe(true);
    expect(data.state.processedTrades.k1).toBe(NOW_SEC);
    expect(sources.signals).toBe("primary");
    expect(sources.performance).toBe("default");
    expect(data.performance.records).toEqual([]);
  });

  it("validates state and fills missing fields", () => {
    expect(validateState({ version: 2 })).toBeNull();
    const s = validateState({ version: 1, baselineCompleted: true, processedTrades: { a: 1 } });
    expect(s?.telegram.updateOffset).toBe(0);
    expect(s?.processedTrades).toEqual({ a: 1 });
  });
});

describe("baseline safety", () => {
  it("does not complete the baseline when the API is down, so history is never alerted later", async () => {
    const provider = setupProvider();
    provider.failGlobalTrades = true;
    const storage = new JsonFileStorage(path.join(dir, "data"));
    const notifier = new RecordingNotifier();
    const deps = { cfg, provider, storage, notifier, telegram: null, publicDir: null, dryRun: false };
    const r1 = await runOnce({ ...deps, now: () => NOW_MS });
    expect(r1.baseline).toBe(true);
    expect((await loadAll(storage)).data.state.baselineCompleted).toBe(false);

    provider.failGlobalTrades = false;
    provider.globalTrades = [rawTrade({ wallet: W.a, size: 60_000, price: 0.6, ts: NOW_SEC - 60, tx: "0xold" })];
    const r2 = await runOnce({ ...deps, now: () => NOW_MS + 300_000 });
    expect(r2.baseline).toBe(true);
    expect(notifier.sent).toHaveLength(0);
  });

  it("dry run does not write data files", async () => {
    const provider = setupProvider();
    const storage = new JsonFileStorage(path.join(dir, "data"));
    await runOnce({ cfg, provider, storage, notifier: new RecordingNotifier(), telegram: null, publicDir: path.join(dir, "pub"), dryRun: true, now: () => NOW_MS });
    await expect(fs.readdir(path.join(dir, "data"))).rejects.toThrow();
  });
});

describe("delivery and checkpoint guarantees", () => {
  async function baselined(provider: MockProvider, notifier: NotificationProvider, overrides = {}) {
    const storage = new JsonFileStorage(path.join(dir, "data"));
    const deps = { cfg: testConfig({ MIN_SIGNAL_SCORE: 60, ...overrides }), provider, storage, notifier, telegram: null, publicDir: null, dryRun: false };
    await runOnce({ ...deps, now: () => NOW_MS });
    return { deps, storage };
  }

  it("alerts a deferred trade even after it has left the API overlap window", async () => {
    const provider = setupProvider();
    const notifier = new RecordingNotifier();
    const { deps } = await baselined(provider, notifier);
    const t = NOW_SEC + 300;
    provider.globalTrades.push(rawTrade({ wallet: W.a, size: 60_000, price: 0.6, ts: t - 60, tx: "0xlate" }));
    provider.failMarkets = true;
    await runOnce({ ...deps, now: () => t * 1000 });
    // The feed no longer returns the trade (e.g. it moved beyond the overlap window).
    provider.globalTrades = provider.globalTrades.filter((r) => r.transaction_hash !== "0xlate");
    provider.failMarkets = false;
    const r = await runOnce({ ...deps, now: () => (t + 600) * 1000 });
    expect(r.alertsSent).toBe(1);
    expect(notifier.sent.map((s) => s.txHash)).toEqual(["0xlate"]);
    await runOnce({ ...deps, now: () => (t + 900) * 1000 });
    expect(notifier.sent).toHaveLength(1);
  });

  it("retries an alert that Telegram failed to deliver, and sends it only once", async () => {
    const provider = setupProvider();
    let fail = true;
    const sent: Signal[] = [];
    const notifier: NotificationProvider = {
      async sendSignal(s) {
        if (fail) return { delivered: 0, failed: 1 };
        sent.push(s);
        return { delivered: 1, failed: 0 };
      },
      async sendText() {
        return true;
      },
    };
    const { deps } = await baselined(provider, notifier);
    const t = NOW_SEC + 300;
    provider.globalTrades.push(rawTrade({ wallet: W.a, size: 60_000, price: 0.6, ts: t - 60, tx: "0xtg" }));
    const r1 = await runOnce({ ...deps, now: () => t * 1000 });
    expect(r1.alertsSent).toBe(0);
    expect(r1.errors.some((e) => e.startsWith("notification"))).toBe(true);
    fail = false;
    const r2 = await runOnce({ ...deps, now: () => (t + 300) * 1000 });
    expect(r2.alertsSent).toBe(1);
    expect(sent.map((s) => s.txHash)).toEqual(["0xtg"]);
    await runOnce({ ...deps, now: () => (t + 600) * 1000 });
    expect(sent).toHaveLength(1);
  });

  it("sends one alert for repeated buys of one wallet and does not repeat a consensus at the same level", async () => {
    const provider = setupProvider();
    const notifier = new RecordingNotifier();
    const { deps } = await baselined(provider, notifier);
    const t = NOW_SEC + 300;
    provider.globalTrades.push(
      rawTrade({ wallet: W.a, size: 40_000, price: 0.6, ts: t - 200, tx: "0xa1" }),
      rawTrade({ wallet: W.a, size: 40_000, price: 0.61, ts: t - 100, tx: "0xa2" }),
    );
    await runOnce({ ...deps, now: () => t * 1000 });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]?.consensus?.uniqueWallets ?? 1).toBe(1);

    // Two more wallets join → consensus alert.
    const t2 = t + 300;
    provider.globalTrades.push(
      rawTrade({ wallet: W.b, size: 40_000, price: 0.62, ts: t2 - 100, tx: "0xb1" }),
      rawTrade({ wallet: W.c, size: 40_000, price: 0.62, ts: t2 - 90, tx: "0xc1" }),
    );
    await runOnce({ ...deps, now: () => t2 * 1000 });
    const consensusAlerts = () => notifier.sent.filter((s) => s.kind === "CONSENSUS");
    expect(consensusAlerts()).toHaveLength(1);
    const level = consensusAlerts()[0]!.consensus!.level;

    // The same wallets add to their positions: no new consensus alert at the same level.
    const t3 = t2 + 300;
    provider.globalTrades.push(
      rawTrade({ wallet: W.b, size: 30_000, price: 0.63, ts: t3 - 100, tx: "0xb2" }),
      rawTrade({ wallet: W.c, size: 30_000, price: 0.63, ts: t3 - 90, tx: "0xc2" }),
    );
    await runOnce({ ...deps, now: () => t3 * 1000 });
    expect(consensusAlerts()).toHaveLength(1);
    expect(notifier.sent.filter((s) => s.consensus?.level === level && s.kind === "CONSENSUS")).toHaveLength(1);
    expect(notifier.sent.filter((s) => s.wallet === W.b || s.wallet === W.c).length).toBeLessThanOrEqual(1);
  });

  it("resumes the global feed where the page limit stopped it: no missed trade, one alert, no duplicates", async () => {
    const provider = setupProvider();
    const notifier = new RecordingNotifier();
    provider.globalTrades.push(rawTrade({ wallet: W.e, size: 10_000, price: 0.5, ts: NOW_SEC - 60, tx: "0xbase" }));
    const { deps, storage } = await baselined(provider, notifier, { GLOBAL_TRADES_PAGE_SIZE: 100, GLOBAL_TRADES_MAX_PAGES: 2 });
    const before = (await loadAll(storage)).data.state.checkpoints.globalTradesTs ?? 0;
    expect(before).toBe(NOW_SEC - 60);
    const t = NOW_SEC + 3600;
    // 450 large trades of an untracked wallet since the checkpoint: more than 2 pages × 100.
    for (let i = 0; i < 450; i++) provider.globalTrades.push(rawTrade({ wallet: W.e, size: 10_000, price: 0.5, ts: t - 3000 + i * 6, tx: `0xbulk${i}` }));
    // A smart-money trade deep below the page limit.
    provider.globalTrades.push(rawTrade({ wallet: W.a, size: 60_000, price: 0.6, ts: t - 3100, tx: "0xdeep" }));

    const r1 = await runOnce({ ...deps, now: () => t * 1000 });
    expect(r1.alertsSent).toBe(0);
    const s1 = (await loadAll(storage)).data.state;
    expect(s1.checkpoints.globalTradesTs).toBeGreaterThan(before);
    expect(s1.checkpoints.globalTradesGaps).toHaveLength(1);
    expect(r1.errors.some((e) => e.includes("missed"))).toBe(false);

    // Next run with a larger budget: the head re-reads only the overlap window, the rest of the
    // budget resumes the saved cursor, closes the gap and the deep trade is alerted.
    const more = { ...deps, cfg: testConfig({ MIN_SIGNAL_SCORE: 60, GLOBAL_TRADES_PAGE_SIZE: 100, GLOBAL_TRADES_MAX_PAGES: 10 }) };
    const r2 = await runOnce({ ...more, now: () => (t + 300) * 1000 });
    expect(r2.alertsSent).toBe(1);
    expect(notifier.sent.map((s) => s.txHash)).toEqual(["0xdeep"]);
    expect((await loadAll(storage)).data.state.checkpoints.globalTradesGaps).toHaveLength(0);

    await runOnce({ ...more, now: () => (t + 600) * 1000 });
    expect(notifier.sent).toHaveLength(1);
  });

  it("keeps the trade checkpoint when the feed does not answer, saves the rest when it fails mid-pagination", async () => {
    const provider = setupProvider();
    const { deps, storage } = await baselined(provider, new RecordingNotifier(), { GLOBAL_TRADES_PAGE_SIZE: 100 });
    const before = (await loadAll(storage)).data.state.checkpoints.globalTradesTs;
    const t = NOW_SEC + 3600;
    for (let i = 0; i < 250; i++) provider.globalTrades.push(rawTrade({ wallet: W.e, size: 10_000, price: 0.5, ts: t - 3000 + i * 4, tx: `0xbulk${i}` }));

    provider.failGlobalTrades = true;
    const r0 = await runOnce({ ...deps, now: () => t * 1000 });
    expect(r0.errors.some((e) => e.startsWith("global trades: HTTP 503"))).toBe(true);
    expect((await loadAll(storage)).data.state.checkpoints.globalTradesTs).toBe(before);

    provider.failGlobalTrades = false;
    provider.failGlobalTradesFromPage = 1;
    const r1 = await runOnce({ ...deps, now: () => (t + 60) * 1000 });
    expect(r1.errors.some((e) => e.includes("unread part saved"))).toBe(true);
    const s1 = (await loadAll(storage)).data.state;
    expect(s1.checkpoints.globalTradesTs).toBeGreaterThan(before ?? 0);
    expect(s1.checkpoints.globalTradesGaps).toHaveLength(1);

    provider.failGlobalTradesFromPage = null;
    await runOnce({ ...deps, now: () => (t + 120) * 1000 });
    expect((await loadAll(storage)).data.state.checkpoints.globalTradesGaps).toHaveLength(0);
  });
});
