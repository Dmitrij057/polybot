import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCrypto } from "../src/crypto/runner.js";
import { publicSources } from "../src/crypto/publish.js";
import { inferFundingIntervalHours, parseBinanceKlines } from "../src/crypto/sources/binance.js";
import { parseClearinghouseState, parseFill, parsePortfolio } from "../src/crypto/sources/hyperliquid.js";
import { firstAvailable, SourceHealth } from "../src/crypto/sources/source.js";
import { JsonFileStorage } from "../src/storage.js";
import { HttpError, type HttpClient, type HttpRequest } from "../src/utils/http.js";
import type { Candle } from "../src/crypto/types.js";
import { ADDR, C_NOW, candleSeries, cryptoConfig } from "./fixtures/crypto.js";

const toKlineRow = (c: Candle) => [c.openTime, String(c.open), String(c.high), String(c.low), String(c.close), String(c.volume), c.closeTime, String(c.quoteVolume), 100, String(c.takerBuyVolume), "0", "0"];

describe("response parsing", () => {
  it("Binance klines: skips malformed rows, keeps taker volume", () => {
    const rows = [toKlineRow(candleSeries({ count: 1, intervalMs: 300_000 })[0]!), ["bad"], null, [1, "x", "1", "1", "1", "1", 2]];
    const out = parseBinanceKlines(rows);
    expect(out).toHaveLength(1);
    expect(out[0]!.takerBuyVolume).toBeGreaterThan(0);
    expect(() => parseBinanceKlines({ code: -1121, msg: "Invalid symbol." })).toThrow(/unexpected/);
  });

  it("infers the funding interval", () => {
    expect(inferFundingIntervalHours([0, 8 * 3_600_000, 16 * 3_600_000])).toBe(8);
    expect(inferFundingIntervalHours([0, 4 * 3_600_000, 8 * 3_600_000])).toBe(4);
    expect(inferFundingIntervalHours([])).toBe(8);
  });

  it("Hyperliquid: positions, fills (perps only) and portfolio", () => {
    const st = parseClearinghouseState({
      marginSummary: { accountValue: "1000000.5", totalNtlPos: "200000" },
      assetPositions: [
        { type: "oneWay", position: { coin: "BTC", szi: "-2.0", entryPx: "100000", positionValue: "200000", unrealizedPnl: "-500", returnOnEquity: "-0.01", leverage: { type: "cross", value: 5 }, liquidationPx: null } },
        { type: "oneWay", position: { coin: "ETH", szi: "0.0", positionValue: "0" } },
      ],
      time: 123,
    });
    expect(st.accountValue).toBe(1000000.5);
    expect(st.positions).toEqual([expect.objectContaining({ coin: "BTC", size: -2, positionValue: 200000, leverage: 5, liquidationPx: null })]);
    expect(() => parseClearinghouseState({ error: "x" })).toThrow();
    expect(parseFill({ coin: "@107", px: "1", sz: "1", time: 1 })).toBeNull();
    expect(parseFill({ coin: "PURR/USDC", px: "1", sz: "1", time: 1 })).toBeNull();
    expect(parseFill({ coin: "BTC", px: "100", sz: "1", time: 5, side: "A", dir: "Close Long", closedPnl: "12.5", fee: "0.1", oid: 9, tid: 3, startPosition: "1" })).toMatchObject({ side: "A", closedPnl: 12.5 });
    const pf = parsePortfolio([["allTime", { accountValueHistory: [[2, "5"], [1, "4"]], pnlHistory: [[1, "0"]], vlm: "10" }], ["junk"]]);
    expect(pf.allTime?.accountValue).toEqual([[1, 4], [2, 5]]);
  });
});

describe("source fallback", () => {
  it("falls back to the next source and opens the circuit for the failed one", async () => {
    const health = new SourceHealth();
    const errors: string[] = [];
    let blockedCalls = 0;
    const sources = [
      { id: "blocked", call: async () => { blockedCalls++; throw new HttpError("HTTP 451: restricted location", 451, "u", false); } },
      { id: "backup", call: async () => 42 },
    ];
    const a = await firstAvailable(sources, health, (s) => s.call(), errors, "x");
    const b = await firstAvailable(sources, health, (s) => s.call(), errors, "y");
    expect(a).toEqual({ value: 42, source: "backup" });
    expect(b).toEqual({ value: 42, source: "backup" });
    expect(blockedCalls).toBe(1);
    expect(errors).toHaveLength(1);
    expect(health.report()).toEqual({ backup: { ok: true, error: null }, blocked: { ok: false, error: "HTTP 451: restricted location" } });
  });

  it("returns null when every source fails", async () => {
    const errors: string[] = [];
    const r = await firstAvailable([{ id: "a" }, { id: "b" }], new SourceHealth(), async () => { throw new Error("down"); }, errors, "z");
    expect(r).toBeNull();
    expect(errors).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ */
/* End-to-end runner with a fake HTTP layer                            */
/* ------------------------------------------------------------------ */

interface FakeOptions {
  futuresBlocked?: boolean;
  allDown?: boolean;
  pump?: boolean;
}

class FakeHttp implements HttpClient {
  calls: string[] = [];
  constructor(private readonly o: FakeOptions) {}
  async request(baseUrl: string, req: HttpRequest): Promise<unknown> {
    const body = (req.body ?? {}) as Record<string, unknown>;
    this.calls.push(`${baseUrl}${req.path}${body.type ? `#${String(body.type)}` : ""}`);
    if (this.o.allDown) throw new HttpError("network error: ECONNRESET", null, baseUrl, true);
    if (baseUrl.includes("fapi") && this.o.futuresBlocked) throw new HttpError("HTTP 451: Service unavailable from a restricted location", 451, baseUrl, false);
    if (req.path === "/api/v3/klines" || req.path === "/fapi/v1/klines") {
      const interval = req.query?.interval === "1h" ? 3_600_000 : 300_000;
      const series = candleSeries({ count: 1000, intervalMs: interval, start: 100_000, forming: true, tail: this.o.pump && interval === 300_000 ? { count: 12, ret: 0.004, volMult: 4, takerShare: 0.7 } : undefined });
      return series.map(toKlineRow);
    }
    if (req.path === "/info") return this.info(body);
    throw new HttpError(`HTTP 404`, 404, baseUrl, false);
  }
  private info(body: Record<string, unknown>): unknown {
    switch (body.type) {
      case "metaAndAssetCtxs":
        return [{ universe: [{ name: "BTC" }, { name: "ETH" }] }, [{ funding: "0.0000125", openInterest: "30000", markPx: "105000", oraclePx: "104990" }, { funding: "0.00001", openInterest: "500000", markPx: "4000" }]];
      case "fundingHistory":
        return Array.from({ length: 100 }, (_, i) => ({ coin: body.coin, fundingRate: "0.0000125", premium: "0", time: C_NOW - (100 - i) * 3_600_000 }));
      case "clearinghouseState":
        return { marginSummary: { accountValue: "1000000", totalNtlPos: "210000" }, assetPositions: [{ position: { coin: "BTC", szi: "2", entryPx: "100000", positionValue: "210000", unrealizedPnl: "10000" } }], time: C_NOW };
      case "userFillsByTime":
        return [{ coin: "BTC", px: "100000", sz: "2", side: "B", time: C_NOW - 3_600_000, dir: "Open Long", startPosition: "0", closedPnl: "0", fee: "10", oid: 1, tid: 1 }];
      case "portfolio":
        return [["allTime", { accountValueHistory: [[C_NOW - 30 * 86_400_000, "900000"]], pnlHistory: [[C_NOW - 30 * 86_400_000, "0"], [C_NOW, "100000"]], vlm: "1" }]];
      default:
        throw new HttpError("HTTP 422", 422, "hl", false);
    }
  }
}

describe("runCrypto end-to-end", () => {
  let dir: string;
  let dataDir: string;
  let publicDir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "crypto-"));
    dataDir = path.join(dir, "data");
    publicDir = path.join(dir, "public");
    await fs.mkdir(dataDir, { recursive: true });
    // Existing Polymarket data must survive crypto runs untouched.
    await fs.writeFile(path.join(dataDir, "signals.json"), JSON.stringify({ updatedAt: 1, signals: [{ id: "poly" }] }));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const deps = (http: HttpClient, over: Partial<Parameters<typeof runCrypto>[0]> = {}) => ({
    cfg: cryptoConfig({ CRYPTO_ASSETS: ["BTC"] }),
    http,
    storage: new JsonFileStorage(dataDir),
    dataDir,
    publicDir,
    persist: true,
    now: () => C_NOW,
    ...over,
  });

  it("Binance futures geo-blocked → spot candles + Hyperliquid derivatives; signal created once", async () => {
    const http = new FakeHttp({ futuresBlocked: true, pump: true });
    const r1 = await runCrypto(deps(http));
    expect(r1.signalsCreated).toBe(1);
    expect(r1.sources["binance-futures"]).toEqual({ ok: false, error: expect.stringContaining("451") });
    expect(r1.sources["binance-spot"]?.ok).toBe(true);
    expect(r1.sources.hyperliquid?.ok).toBe(true);
    expect(http.calls.filter((c) => c.includes("fapi"))).toHaveLength(1); // circuit breaker
    const ov = r1.overview[0]!;
    expect(ov).toMatchObject({ asset: "BTC", price: 105000, priceSource: "hyperliquid", candleSource: "binance-spot", derivativesSource: "hyperliquid" });
    expect(ov.fundingRate8h).toBeCloseTo(0.0001, 8);
    expect(ov.oiSource).toBeNull(); // only one own snapshot yet: no fake OI change

    const saved = JSON.parse(await fs.readFile(path.join(dataDir, "crypto-signals.json"), "utf8"));
    expect(saved.signals).toHaveLength(1);
    expect(saved.signals[0]).toMatchObject({ asset: "BTC", direction: "BULLISH", status: "ACTIVE", priceSource: "hyperliquid" });
    expect(saved.signals[0].unavailableFactors).toContain("OI_CHANGE");

    // Next run (5 minutes later): same conditions → confirmed, not duplicated.
    const r2 = await runCrypto(deps(new FakeHttp({ futuresBlocked: true, pump: true }), { now: () => C_NOW + 5 * 60_000 }));
    expect(r2.signalsCreated).toBe(0);
    const saved2 = JSON.parse(await fs.readFile(path.join(dataDir, "crypto-signals.json"), "utf8"));
    expect(saved2.signals).toHaveLength(1);
    expect(saved2.signals[0].confirmations).toBe(2);

    const pub = JSON.parse(await fs.readFile(path.join(publicDir, "crypto-market.json"), "utf8"));
    expect(pub.limitations.length).toBeGreaterThan(0);
    expect(JSON.parse(await fs.readFile(path.join(dataDir, "signals.json"), "utf8"))).toEqual({ updatedAt: 1, signals: [{ id: "poly" }] });
  });

  it("history-only run (no public dir): writes only crypto-*.json, leaves Polymarket data and the Mini App untouched", async () => {
    const polyFiles = ["state.json", "leaderboard.json", "wallets.json", "performance.json"];
    for (const f of polyFiles) await fs.writeFile(path.join(dataDir, f), JSON.stringify({ poly: f }));
    await runCrypto(deps(new FakeHttp({ futuresBlocked: true, pump: true }), { publicDir: null }));
    await expect(fs.access(publicDir)).rejects.toThrow();
    const files = await fs.readdir(dataDir);
    const other = files.filter((f) => !f.startsWith("crypto-"));
    expect(other.sort()).toEqual(["signals.json", ...polyFiles].sort());
    expect(files.some((f) => /^crypto-snapshots-\d{4}-\d{2}\.json$/.test(f))).toBe(true);
    for (const f of polyFiles) expect(JSON.parse(await fs.readFile(path.join(dataDir, f), "utf8"))).toEqual({ poly: f });
    expect(JSON.parse(await fs.readFile(path.join(dataDir, "signals.json"), "utf8"))).toEqual({ updatedAt: 1, signals: [{ id: "poly" }] });
  });

  it("calm market → no signal", async () => {
    const r = await runCrypto(deps(new FakeHttp({})));
    expect(r.signalsCreated).toBe(0);
    expect(r.rejections.length).toBeGreaterThan(0);
  });

  it("every API down → no crash, no signals, previous history kept", async () => {
    await runCrypto(deps(new FakeHttp({ futuresBlocked: true, pump: true })));
    const r = await runCrypto(deps(new FakeHttp({ allDown: true }), { now: () => C_NOW + 10 * 60_000 }));
    expect(r.signalsCreated).toBe(0);
    expect(r.errors.length).toBeGreaterThan(0);
    expect(Object.values(r.sources).every((s) => !s.ok)).toBe(true);
    const saved = JSON.parse(await fs.readFile(path.join(dataDir, "crypto-signals.json"), "utf8"));
    expect(saved.signals).toHaveLength(1);
    const state = JSON.parse(await fs.readFile(path.join(dataDir, "crypto-state.json"), "utf8"));
    expect(state.lastSuccessAt).toBe(C_NOW); // not advanced by the failed run
  });

  it("read-only mode writes nothing", async () => {
    await runCrypto(deps(new FakeHttp({ futuresBlocked: true, pump: true }), { persist: false }));
    await expect(fs.access(path.join(dataDir, "crypto-signals.json"))).rejects.toThrow();
    await expect(fs.access(publicDir)).rejects.toThrow();
  });

  it("smart money: watchlist from file, positions baseline, insufficient history is not smart money", async () => {
    await fs.writeFile(path.join(dataDir, "crypto-watchlist.json"), JSON.stringify({ wallets: [{ address: ADDR.a, label: "Test" }, { address: "not-an-address" }] }));
    const r = await runCrypto(deps(new FakeHttp({ futuresBlocked: true })));
    expect(r.smartMoney).toMatchObject({ wallets: 1, positionsRefreshed: 1, statsRefreshed: 1, events: 0 });
    expect(r.errors.some((e) => e.includes("not-an-address"))).toBe(true);
    const sm = JSON.parse(await fs.readFile(path.join(publicDir, "crypto-smart-money.json"), "utf8"));
    expect(sm.wallets[0]).toMatchObject({ address: ADDR.a, label: "Test", qualification: { status: "INSUFFICIENT_HISTORY" } });
    expect(sm.wallets[0].openedAt).toEqual({ BTC: C_NOW - 3_600_000 });
    expect(sm.consensus).toEqual([]);
  });
});

describe("publicSources", () => {
  const h = (ok: boolean) => ({ lastOkAt: ok ? 1 : null, lastErrorAt: ok ? null : 1, lastError: ok ? null : "HTTP 451" });
  const state = { "binance-futures": h(false), "binance-spot": h(false), "binance-vision": h(true), hyperliquid: h(true) };

  it("hides sources the configuration no longer uses (their history stays in crypto-state.json)", () => {
    const cfg = { CRYPTO_CANDLE_SOURCES: ["binance-vision", "hyperliquid"], CRYPTO_DERIVATIVES_SOURCES: ["hyperliquid"] };
    const report = { "binance-vision": { ok: true, error: null }, hyperliquid: { ok: true, error: null } };
    const out = publicSources(state, report, cfg);
    expect(out.map((s) => s.id).sort()).toEqual(["binance-vision", "hyperliquid"]);
    expect(out.every((s) => s.okThisRun === true)).toBe(true);
  });

  it("keeps configured sources that failed or were not reached this run", () => {
    const cfg = { CRYPTO_CANDLE_SOURCES: ["binance-futures", "binance-spot", "binance-vision", "hyperliquid"], CRYPTO_DERIVATIVES_SOURCES: ["binance-futures", "hyperliquid"] };
    const report = { "binance-futures": { ok: false, error: "HTTP 451" }, "binance-vision": { ok: true, error: null } };
    const out = publicSources(state, report, cfg);
    expect(out.map((s) => s.id).sort()).toEqual(["binance-futures", "binance-spot", "binance-vision", "hyperliquid"]);
    expect(out.find((s) => s.id === "binance-futures")?.okThisRun).toBe(false);
    expect(out.find((s) => s.id === "binance-spot")?.okThisRun).toBeNull();
  });
});
