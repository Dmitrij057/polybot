import { loadCryptoConfig, type CryptoConfig } from "../../src/crypto/config.js";
import type { AccountSnapshot, Candle, PerpFill, WalletRecord } from "../../src/crypto/types.js";

export const C_NOW = Date.UTC(2026, 11, 18, 12, 2, 0); // 2 minutes after a 5m / 1h boundary

export function cryptoConfig(overrides: Partial<CryptoConfig> = {}): CryptoConfig {
  return loadCryptoConfig({ CRYPTO_ENABLED: "true" }, overrides);
}

/** Deterministic pseudo-random generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SeriesOpts {
  count: number;
  intervalMs: number;
  endMs?: number; // close time boundary of the last closed candle (exclusive end)
  start?: number;
  noise?: number; // per-candle return amplitude
  volume?: number;
  /** Last `count` candles get this per-candle return / volume multiplier / taker share. */
  tail?: { count: number; ret: number; volMult: number; takerShare?: number };
  seed?: number;
  /** Append one still-forming candle (closeTime in the future). */
  forming?: boolean;
  taker?: boolean;
}

export function candleSeries(o: SeriesOpts): Candle[] {
  const r = rng(o.seed ?? 7);
  const end = o.endMs ?? Math.floor(C_NOW / o.intervalMs) * o.intervalMs;
  const first = end - o.count * o.intervalMs;
  let price = o.start ?? 100;
  const out: Candle[] = [];
  const total = o.count + (o.forming ? 1 : 0);
  for (let i = 0; i < total; i++) {
    const inTail = o.tail && i >= o.count - o.tail.count && i < o.count;
    const ret = inTail ? o.tail!.ret : ((r() - 0.5) * 2 * (o.noise ?? 0.002));
    const open = price;
    const close = price * (1 + ret);
    const vol = (o.volume ?? 100) * (0.8 + r() * 0.4) * (inTail ? o.tail!.volMult : 1);
    const share = inTail && o.tail!.takerShare !== undefined ? o.tail!.takerShare : 0.48 + r() * 0.04;
    const openTime = first + i * o.intervalMs;
    out.push({
      openTime,
      closeTime: openTime + o.intervalMs - 1,
      open,
      high: Math.max(open, close),
      low: Math.min(open, close),
      close,
      volume: vol,
      quoteVolume: vol * close,
      takerBuyVolume: o.taker === false ? null : vol * share,
    });
    price = close;
  }
  return out;
}

export const ADDR = {
  a: "0xaaaa000000000000000000000000000000000001",
  b: "0xbbbb000000000000000000000000000000000002",
  c: "0xcccc000000000000000000000000000000000003",
  d: "0xdddd000000000000000000000000000000000004",
  e: "0xeeee000000000000000000000000000000000005",
};

export function fill(p: Partial<PerpFill> & { time: number }): PerpFill {
  return { coin: "BTC", px: 100_000, sz: 0.1, side: "B", dir: "Open Long", startPosition: 0, closedPnl: 0, fee: 1, oid: 1, tid: p.time, ...p };
}

export function account(accountValue: number, positions: Array<{ coin: string; size: number; px: number }>, time = C_NOW): AccountSnapshot {
  return {
    time,
    accountValue,
    totalNotional: positions.reduce((s, p) => s + Math.abs(p.size) * p.px, 0),
    positions: positions.map((p) => ({
      coin: p.coin,
      size: p.size,
      entryPx: p.px,
      positionValue: Math.abs(p.size) * p.px,
      unrealizedPnl: 0,
      returnOnEquity: 0,
      leverage: 3,
      liquidationPx: null,
      marginUsed: null,
    })),
  };
}

export function walletRecord(address: string, opts: { status?: WalletRecord["qualification"]["status"]; score?: number; group?: string | null; account?: AccountSnapshot | null; openedAt?: Record<string, number | null>; label?: string } = {}): WalletRecord {
  return {
    address,
    label: opts.label ?? null,
    group: opts.group ?? null,
    note: null,
    stats: null,
    statsUpdatedAt: C_NOW,
    qualification: { status: opts.status ?? "SMART_MONEY", score: opts.score ?? 70, checks: [], components: {} },
    account: opts.account ?? null,
    accountUpdatedAt: C_NOW,
    openedAt: opts.openedAt ?? {},
    patterns: [],
    patternsUpdatedAt: null,
    error: null,
  };
}
