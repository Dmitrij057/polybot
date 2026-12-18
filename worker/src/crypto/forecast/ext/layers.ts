import { createHash } from "node:crypto";
import type { BarStats } from "../features.js";
import type { Bar } from "../series.js";
import { asOf, asOfAt, changeOver, makeSeries, rolling, rollingZ, windowValues, type PitSeries } from "./pit.js";
import {
  binanceFunding,
  binanceMetrics,
  binancePerpCloses,
  btcHashrate,
  btcTxCount,
  chainTvl,
  dexVolume,
  fredSeries,
  hlFunding,
  okxBasis,
  stablecoinSupply,
  type LoadContext,
} from "./sources.js";

/**
 * Additional analytic layers for the Forecast Engine (experiments B–F).
 * A layer is a group of features from one family of sources. Every feature is
 * computed at the forecast origin T (close of bar i) from point-in-time series
 * (only values published by T) and from closed bars ≤ i. A feature returns null
 * when its data is missing or stale; rows with missing values are never imputed.
 */

export const LAYER_IDS = ["derivatives", "orderflow", "smartmoney", "onchain", "macro", "derivatives_rt"] as const;
export type LayerId = (typeof LAYER_IDS)[number];

export interface LayerSpec {
  id: LayerId;
  /** Experiment letter of the task (B–F; B* = research-only variant). */
  letter: string;
  title: string;
  /** Can the live Worker (GitHub Actions, US IP) obtain these inputs in time? Only deployable layers may enter production. */
  deployable: boolean;
  note: string;
  /**
   * How long a value of the layer's features stays about the same (rolling windows, daily or
   * weekly publication). Loss differences are correlated over this span, so the bootstrap
   * blocks of a comparison involving the layer are at least this long.
   */
  persistence: { ms: number; bars: number };
}

export const LAYERS: Record<LayerId, LayerSpec> = {
  derivatives: {
    id: "derivatives",
    letter: "B",
    title: "Деривативы",
    deployable: true,
    note: "Hyperliquid funding, OKX basis (перпетуал против индекса) — живые API; Binance Futures OI, long/short, taker — только из архива с задержкой публикации (~1 сутки).",
    persistence: { ms: 86_400_000, bars: 0 },
  },
  orderflow: {
    id: "orderflow",
    letter: "C",
    title: "Order Flow",
    deployable: true,
    note: "Binance spot: CVD по taker-объёму, дивергенция цены и CVD, поглощение, размер и число сделок по свечам. Стакан — только снимки (истории нет), в модели не участвует.",
    persistence: { ms: 0, bars: 32 },
  },
  smartmoney: {
    id: "smartmoney",
    letter: "D",
    title: "Smart Money",
    deployable: true,
    note: "Позиции проверенных независимых трейдеров Hyperliquid, восстановленные по сделкам с квалификацией на момент прогноза.",
    persistence: { ms: 86_400_000, bars: 0 },
  },
  onchain: {
    id: "onchain",
    letter: "E",
    title: "On-chain",
    deployable: true,
    note: "DefiLlama: стейблкоины, TVL сети, объём DEX; BTC: число транзакций (blockchain.info), хешрейт (mempool.space). Потоков на биржи нет.",
    persistence: { ms: 7 * 86_400_000, bars: 0 },
  },
  macro: {
    id: "macro",
    letter: "F",
    title: "Макро и корреляции",
    deployable: true,
    note: "ETH/BTC и корреляция с BTC (Binance spot), доходность 10Y и индекс доллара (FRED) — по дате публикации.",
    persistence: { ms: 7 * 86_400_000, bars: 48 },
  },
  derivatives_rt: {
    id: "derivatives_rt",
    letter: "B*",
    title: "Деривативы Binance в реальном времени (исследование)",
    deployable: false,
    note: "Binance Futures OI, long/short, taker, funding, basis с доступностью «как в реальном времени». Worker их получить не может (HTTP 451) — верхняя оценка пользы, в production не включается.",
    persistence: { ms: 8 * 3_600_000, bars: 32 },
  },
};

/** Minimum bootstrap block (in samples, one per bar) for a comparison involving these layers. */
export function persistenceBlock(layers: readonly LayerId[], tfMs: number): number {
  return Math.max(0, ...layers.map((l) => Math.max(Math.ceil(LAYERS[l].persistence.ms / tfMs), LAYERS[l].persistence.bars)));
}

export interface PeerBars {
  bars: readonly Bar[];
  stats: BarStats;
  /** Bar close time → index. */
  closeIndex: Map<number, number>;
}

export interface ExtCtx {
  asset: string;
  tfMs: number;
  bars: readonly Bar[];
  stats: BarStats;
  closes: Float64Array;
  closeIndex: Map<number, number>;
  /** Other assets on the same timeframe (BTC, ETH, …). */
  peers: Record<string, PeerBars>;
  /** Point-in-time series of the loaded layers, keyed as in SERIES_KEYS. */
  series: Record<string, PitSeries>;
}

export interface ExtFeatureDef {
  id: string;
  layer: LayerId;
  /** Short Russian label for explanations. */
  title: string;
  /** Restrict to these assets (default: all). */
  assets?: string[];
  /** Restrict to bar timeframes ≥ this (ms). */
  minTfMs?: number;
  compute: (ctx: ExtCtx, i: number) => number | null;
}

const H = 3_600_000;
const D = 86_400_000;
const MIN = 60_000;

const origin = (ctx: ExtCtx, i: number) => (ctx.bars[i] as Bar).t + ctx.tfMs;
const val = (ctx: ExtCtx, key: string, i: number, maxAge: number): number | null => {
  const s = ctx.series[key];
  if (!s) return null;
  return asOf(s, origin(ctx, i), maxAge)?.v ?? null;
};
/** Volatility-scaled log return over k bars (same scaling as the base model). */
const retStd = (ctx: ExtCtx, i: number, k: number): number | null => {
  if (i - k < 0) return null;
  const sig = ctx.stats.sigma[i] as number;
  if (!Number.isFinite(sig)) return null;
  return Math.log((ctx.closes[i] as number) / (ctx.closes[i - k] as number)) / (sig * Math.sqrt(k));
};
const nz = (x: number | null | undefined): x is number => x !== null && x !== undefined && Number.isFinite(x);

/** Sum of (2·takerBuy − volume) / Σvolume over k bars (−1…1). */
function cvdNorm(ctx: ExtCtx, i: number, k: number): number | null {
  if (i - k + 1 < 0) return null;
  let d = 0;
  let v = 0;
  for (let j = i - k + 1; j <= i; j++) {
    const b = ctx.bars[j] as Bar;
    if (!Number.isFinite(b.tb)) return null;
    d += 2 * b.tb - b.v;
    v += b.v;
  }
  return v > 0 ? d / v : null;
}

/** z-score of f(bar i) against f(bars i−50..i−1). */
function barZ(ctx: ExtCtx, i: number, f: (b: Bar) => number | null): number | null {
  if (i < 50) return null;
  const cur = f(ctx.bars[i] as Bar);
  if (!nz(cur)) return null;
  let s = 0;
  let s2 = 0;
  for (let j = i - 50; j < i; j++) {
    const x = f(ctx.bars[j] as Bar);
    if (!nz(x)) return null;
    s += x;
    s2 += x * x;
  }
  const m = s / 50;
  const sd = Math.sqrt(Math.max(s2 / 50 - m * m, 1e-12));
  return (cur - m) / sd;
}

function peerCorr(ctx: ExtCtx, i: number, peer: string, k: number): number | null {
  const p = ctx.peers[peer];
  if (!p || i - k < 0) return null;
  const a: number[] = [];
  const b: number[] = [];
  for (let j = i - k + 1; j <= i; j++) {
    const t = (ctx.bars[j] as Bar).t + ctx.tfMs;
    const pj = p.closeIndex.get(t);
    const pj0 = p.closeIndex.get(t - ctx.tfMs);
    if (pj === undefined || pj0 === undefined) return null;
    a.push(Math.log((ctx.closes[j] as number) / (ctx.closes[j - 1] as number)));
    b.push(Math.log((p.bars[pj] as Bar).c / (p.bars[pj0] as Bar).c));
  }
  const ma = a.reduce((s, x) => s + x, 0) / k;
  const mb = b.reduce((s, x) => s + x, 0) / k;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let j = 0; j < k; j++) {
    sab += ((a[j] as number) - ma) * ((b[j] as number) - mb);
    saa += ((a[j] as number) - ma) ** 2;
    sbb += ((b[j] as number) - mb) ** 2;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : null;
}

/** log(ETH/BTC) change over k bars (both from Binance spot). */
function ethBtcChange(ctx: ExtCtx, i: number, k: number): number | null {
  const e = ctx.peers.ETH;
  const b = ctx.peers.BTC ?? (ctx.asset === "BTC" ? { bars: ctx.bars, stats: ctx.stats, closeIndex: ctx.closeIndex } : undefined);
  if (!e || !b) return null;
  const t = origin(ctx, i);
  const ratio = (time: number) => {
    const ei = e.closeIndex.get(time);
    const bi = b.closeIndex.get(time);
    return ei === undefined || bi === undefined ? null : (e.bars[ei] as Bar).c / (b.bars[bi] as Bar).c;
  };
  const now = ratio(t);
  const prev = ratio(t - k * ctx.tfMs);
  return nz(now) && nz(prev) ? Math.log(now / prev) : null;
}

export const EXT_FEATURES: ExtFeatureDef[] = [
  // ---------------- B: derivatives (deployable sources) ----------------
  { id: "d_hl_fund24", layer: "derivatives", title: "Funding Hyperliquid за 24 ч", compute: (c, i) => val(c, "hl.f24", i, 3 * H) },
  { id: "d_hl_fund_z", layer: "derivatives", title: "Перекос funding Hyperliquid относительно 30 дней", compute: (c, i) => val(c, "hl.f24z", i, 3 * H) },
  { id: "d_okx_basis", layer: "derivatives", title: "Basis OKX (перпетуал − индекс)", compute: (c, i) => val(c, "okx.basis", i, 2 * H) },
  { id: "d_okx_basis_z", layer: "derivatives", title: "Basis OKX относительно 30 дней", compute: (c, i) => val(c, "okx.basisZ", i, 2 * H) },
  { id: "d_okx_basis_chg", layer: "derivatives", title: "Изменение basis OKX за 24 ч", compute: (c, i) => val(c, "okx.basisChg", i, 2 * H) },
  { id: "d_bn_oi_chg1d", layer: "derivatives", title: "Изменение OI Binance за сутки (архив, с задержкой)", compute: (c, i) => val(c, "bnw.oiChg", i, 60 * H) },
  { id: "d_bn_lstop_z", layer: "derivatives", title: "Long/short топ-трейдеров Binance (архив)", compute: (c, i) => val(c, "bnw.lsTopZ", i, 60 * H) },
  { id: "d_bn_lsacc_z", layer: "derivatives", title: "Long/short аккаунтов Binance (архив)", compute: (c, i) => val(c, "bnw.lsAccZ", i, 60 * H) },
  { id: "d_bn_taker1d", layer: "derivatives", title: "Taker buy/sell фьючерсов Binance за сутки (архив)", compute: (c, i) => val(c, "bnw.taker1d", i, 60 * H) },

  // ---------------- C: order flow (Binance spot klines) ----------------
  { id: "of_cvd32", layer: "orderflow", title: "CVD за 32 свечи", compute: (c, i) => cvdNorm(c, i, 32) },
  {
    id: "of_cvd_x_ret",
    layer: "orderflow",
    title: "Дивергенция цены и CVD",
    compute: (c, i) => {
      const cvd = cvdNorm(c, i, 16);
      const r = retStd(c, i, 16);
      return nz(cvd) && nz(r) ? cvd * r : null;
    },
  },
  {
    id: "of_absorb",
    layer: "orderflow",
    title: "Поглощение объёма",
    compute: (c, i) => {
      const imb = cvdNorm(c, i, 4);
      const r = retStd(c, i, 4);
      return nz(imb) && nz(r) ? imb * Math.exp(-Math.abs(r)) : null;
    },
  },
  {
    id: "of_tsize_z",
    layer: "orderflow",
    title: "Средний размер сделки (крупные сделки)",
    compute: (c, i) => barZ(c, i, (b) => (b.n !== undefined && b.n > 0 && b.v > 0 ? Math.log((b.v * b.c) / b.n) : null)),
  },
  { id: "of_trades_z", layer: "orderflow", title: "Аномалия числа сделок", compute: (c, i) => barZ(c, i, (b) => (b.n !== undefined && b.n > 0 ? Math.log(b.n) : null)) },

  // ---------------- D: smart money (only with enough verified wallets) ----------------
  { id: "sm_net", layer: "smartmoney", title: "Направление позиций проверенных трейдеров", compute: (c, i) => val(c, "sm.net", i, 2 * H) },
  { id: "sm_agree", layer: "smartmoney", title: "Согласованность независимых трейдеров", compute: (c, i) => val(c, "sm.agree", i, 2 * H) },
  { id: "sm_net_chg", layer: "smartmoney", title: "Изменение совокупной экспозиции за 24 ч", compute: (c, i) => val(c, "sm.netChg", i, 2 * H) },

  // ---------------- E: on-chain ----------------
  { id: "e_stables7", layer: "onchain", title: "Приток стейблкоинов за 7 дней", compute: (c, i) => val(c, "llama.st7", i, 3 * D) },
  { id: "e_stables30", layer: "onchain", title: "Приток стейблкоинов за 30 дней", compute: (c, i) => val(c, "llama.st30", i, 3 * D) },
  { id: "e_tvl7", layer: "onchain", title: "Изменение TVL сети за 7 дней", compute: (c, i) => val(c, "llama.tvl7", i, 3 * D) },
  { id: "e_dex_z", layer: "onchain", title: "Активность DEX", compute: (c, i) => val(c, "llama.dexZ", i, 3 * D) },
  { id: "e_btc_ntx_z", layer: "onchain", title: "Активность сети BTC (транзакции)", assets: ["BTC"], compute: (c, i) => val(c, "bci.ntxZ", i, 14 * D) },
  { id: "e_btc_hash30", layer: "onchain", title: "Изменение хешрейта BTC за 30 дней", assets: ["BTC"], compute: (c, i) => val(c, "mempool.hash30", i, 3 * D) },

  // ---------------- F: macro & correlation ----------------
  { id: "m_ethbtc16", layer: "macro", title: "Динамика ETH/BTC", assets: ["BTC", "SOL"], compute: (c, i) => ethBtcChange(c, i, 16) },
  { id: "m_corr_btc", layer: "macro", title: "Корреляция с BTC (48 свечей)", assets: ["ETH", "SOL"], compute: (c, i) => peerCorr(c, i, "BTC", 48) },
  { id: "m_corr_eth", layer: "macro", title: "Корреляция BTC–ETH (48 свечей)", assets: ["BTC"], compute: (c, i) => peerCorr(c, i, "ETH", 48) },
  { id: "m_us10y_7", layer: "macro", title: "Изменение доходности 10Y за неделю", compute: (c, i) => val(c, "fred.y7", i, 7 * D) },
  { id: "m_us10y_28", layer: "macro", title: "Изменение доходности 10Y за 4 недели", compute: (c, i) => val(c, "fred.y28", i, 7 * D) },
  { id: "m_usd_7", layer: "macro", title: "Индекс доллара за неделю", compute: (c, i) => val(c, "fred.usd7", i, 14 * D) },
  { id: "m_usd_28", layer: "macro", title: "Индекс доллара за 4 недели", compute: (c, i) => val(c, "fred.usd28", i, 14 * D) },

  // ---------------- B*: Binance futures as if real-time (research only) ----------------
  {
    id: "r_oi_chg1",
    layer: "derivatives_rt",
    title: "Изменение OI Binance за свечу",
    compute: (c, i) => {
      const s = c.series["bn.oi"];
      const T = origin(c, i);
      if (!s) return null;
      const now = asOf(s, T, 15 * MIN);
      const prev = now ? asOfAt(s, T, now.t - c.tfMs, 15 * MIN) : null;
      return now && prev ? now.v - prev.v : null;
    },
  },
  {
    id: "r_oi_chg4",
    layer: "derivatives_rt",
    title: "Изменение OI Binance за 4 свечи",
    compute: (c, i) => {
      const s = c.series["bn.oi"];
      const T = origin(c, i);
      if (!s) return null;
      const now = asOf(s, T, 15 * MIN);
      const prev = now ? asOfAt(s, T, now.t - 4 * c.tfMs, 15 * MIN) : null;
      return now && prev ? now.v - prev.v : null;
    },
  },
  {
    id: "r_oi_x_ret",
    layer: "derivatives_rt",
    title: "OI относительно цены (новые лонги/шорты)",
    compute: (c, i) => {
      const s = c.series["bn.oi"];
      const T = origin(c, i);
      const r = retStd(c, i, 4);
      if (!s || !nz(r)) return null;
      const now = asOf(s, T, 15 * MIN);
      const prev = now ? asOfAt(s, T, now.t - 4 * c.tfMs, 15 * MIN) : null;
      return now && prev ? (now.v - prev.v) * 100 * r : null;
    },
  },
  {
    id: "r_squeeze",
    layer: "derivatives_rt",
    title: "Признак squeeze (падение OI при движении цены)",
    compute: (c, i) => {
      const s = c.series["bn.oi"];
      const T = origin(c, i);
      const r = retStd(c, i, 4);
      if (!s || !nz(r)) return null;
      const now = asOf(s, T, 15 * MIN);
      const prev = now ? asOfAt(s, T, now.t - 4 * c.tfMs, 15 * MIN) : null;
      return now && prev ? Math.min(now.v - prev.v, 0) * 100 * r : null;
    },
  },
  { id: "r_lstop_z", layer: "derivatives_rt", title: "Long/short топ-трейдеров Binance", compute: (c, i) => val(c, "bn.lsTopZ", i, 15 * MIN) },
  { id: "r_lsacc_z", layer: "derivatives_rt", title: "Long/short аккаунтов Binance", compute: (c, i) => val(c, "bn.lsAccZ", i, 15 * MIN) },
  {
    id: "r_taker",
    layer: "derivatives_rt",
    title: "Taker buy/sell фьючерсов Binance",
    compute: (c, i) => {
      const s = c.series["bn.takerLog"];
      const T = origin(c, i);
      if (!s) return null;
      const w = windowValues(s, T, T - Math.max(c.tfMs, 15 * MIN), T);
      return w.length ? w.reduce((x, y) => x + y, 0) / w.length : null;
    },
  },
  { id: "r_funding", layer: "derivatives_rt", title: "Funding Binance", compute: (c, i) => val(c, "bn.funding", i, 9 * H) },
  {
    id: "r_basis",
    layer: "derivatives_rt",
    title: "Basis Binance (перпетуал − спот)",
    compute: (c, i) => {
      const s = c.series["bn.perp"];
      if (!s) return null;
      const p = asOf(s, origin(c, i), 2 * H);
      if (!p) return null;
      const j = c.closeIndex.get(p.t);
      return j === undefined ? null : (p.v / (c.closes[j] as number) - 1) * 1e4;
    },
  },
];

/** Changes whenever layer features change: stored multi-source models then stop being used. */
export const EXT_VERSION = `ext1-${createHash("sha1")
  .update(JSON.stringify(EXT_FEATURES.map((f) => [f.id, f.layer, f.assets ?? null])))
  .digest("hex")
  .slice(0, 8)}`;

export const featuresOfLayer = (layer: LayerId, asset: string): ExtFeatureDef[] => EXT_FEATURES.filter((f) => f.layer === layer && (!f.assets || f.assets.includes(asset)));
export const extFeature = (id: string): ExtFeatureDef | undefined => EXT_FEATURES.find((f) => f.id === id);

/* ------------------------------------------------------------------ loading */

const logSeries = (s: PitSeries, id: string): PitSeries => makeSeries(id, s.source, s.points.filter((p) => p.v > 0).map((p) => ({ ...p, v: Math.log(p.v) })));
const scale = (s: PitSeries, id: string, k: number): PitSeries => makeSeries(id, s.source, s.points.map((p) => ({ ...p, v: p.v * k })));
const logChange = (cur: number, prev: number) => Math.log(cur / prev);

/** Which chain TVL describes each asset (BTC has no meaningful own DeFi: all chains). */
const TVL_CHAIN: Record<string, string> = { BTC: "", ETH: "Ethereum", SOL: "Solana" };

export interface LayerLoadResult {
  series: Record<string, PitSeries>;
  /** Loader failures (the affected features become missing). */
  errors: string[];
}

async function attempt(errors: string[], label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Loads (and derives) every point-in-time series a layer needs for one asset.
 * The same function serves training (long range) and live forecasts (recent range).
 */
export async function loadLayerSeries(layer: LayerId, asset: string, lc: LoadContext, extra?: { smartMoney?: Record<string, PitSeries> }): Promise<LayerLoadResult> {
  const out: Record<string, PitSeries> = {};
  const errors: string[] = [];
  // Rolling windows need history before the requested range.
  const wide: LoadContext = { ...lc, from: lc.from - 45 * D };
  switch (layer) {
    case "derivatives": {
      await attempt(errors, "Hyperliquid funding", async () => {
        const f = scale(await hlFunding(wide, asset), `hl:${asset}:fundingBp`, 1e4);
        out["hl.f24"] = rolling(f, `hl:${asset}:f24`, 24 * H, 20, (_p, w) => w.reduce((s, x) => s + x, 0) / w.length);
        out["hl.f24z"] = rollingZ(out["hl.f24"], `hl:${asset}:f24z`, 30 * D, 24 * 20);
      });
      await attempt(errors, "OKX basis", async () => {
        const b = scale(await okxBasis(wide, asset), `okx:${asset}:basisBp`, 1e4);
        out["okx.basis"] = b;
        out["okx.basisZ"] = rollingZ(b, `okx:${asset}:basisZ`, 30 * D, 24 * 20);
        out["okx.basisChg"] = changeOver(b, `okx:${asset}:basisChg`, 24 * H, H, (x, y) => x - y);
      });
      await attempt(errors, "Binance archive metrics", async () => {
        const m = await binanceMetrics(wide, asset, "worker");
        out["bnw.oiChg"] = changeOver(m.oiUsd, `bnw:${asset}:oiChg`, 24 * H, 15 * MIN, logChange);
        out["bnw.lsTopZ"] = rollingZ(logSeries(m.lsTop, "x"), `bnw:${asset}:lsTopZ`, 30 * D, 288 * 20);
        out["bnw.lsAccZ"] = rollingZ(logSeries(m.lsAcc, "x"), `bnw:${asset}:lsAccZ`, 30 * D, 288 * 20);
        out["bnw.taker1d"] = rolling(logSeries(m.takerLs, "x"), `bnw:${asset}:taker1d`, 24 * H, 200, (_p, w) => w.reduce((s, x) => s + x, 0) / w.length);
      });
      break;
    }
    case "derivatives_rt": {
      await attempt(errors, "Binance archive metrics", async () => {
        const m = await binanceMetrics(wide, asset, "realtime");
        out["bn.oi"] = logSeries(m.oiUsd, `bn:${asset}:logOi`);
        out["bn.lsTopZ"] = rollingZ(logSeries(m.lsTop, "x"), `bn:${asset}:lsTopZ`, 30 * D, 288 * 20);
        out["bn.lsAccZ"] = rollingZ(logSeries(m.lsAcc, "x"), `bn:${asset}:lsAccZ`, 30 * D, 288 * 20);
        out["bn.takerLog"] = logSeries(m.takerLs, `bn:${asset}:takerLog`);
      });
      await attempt(errors, "Binance funding", async () => {
        out["bn.funding"] = scale(await binanceFunding(wide, asset, "realtime"), `bn:${asset}:fundingBp`, 1e4);
      });
      await attempt(errors, "Binance perpetual klines", async () => {
        out["bn.perp"] = await binancePerpCloses(wide, asset, "realtime");
      });
      break;
    }
    case "onchain": {
      await attempt(errors, "DefiLlama stablecoins", async () => {
        const s = await stablecoinSupply(wide);
        out["llama.st7"] = changeOver(s, "llama:st7", 7 * D, 2 * D, logChange);
        out["llama.st30"] = changeOver(s, "llama:st30", 30 * D, 2 * D, logChange);
      });
      await attempt(errors, "DefiLlama TVL", async () => {
        const chain = TVL_CHAIN[asset] ?? "";
        out["llama.tvl7"] = changeOver(await chainTvl(wide, chain), `llama:tvl7:${chain || "all"}`, 7 * D, 2 * D, logChange);
      });
      await attempt(errors, "DefiLlama DEX", async () => {
        out["llama.dexZ"] = rollingZ(logSeries(await dexVolume(wide), "x"), "llama:dexZ", 30 * D, 20);
      });
      if (asset === "BTC") {
        await attempt(errors, "blockchain.info", async () => {
          out["bci.ntxZ"] = rollingZ(logSeries(await btcTxCount({ ...wide, from: wide.from - 90 * D }), "x"), "bci:ntxZ", 90 * D, 60);
        });
        await attempt(errors, "mempool.space", async () => {
          out["mempool.hash30"] = changeOver(await btcHashrate(wide), "mempool:hash30", 30 * D, 3 * D, logChange);
        });
      }
      break;
    }
    case "macro": {
      await attempt(errors, "FRED DGS10", async () => {
        const y = await fredSeries(wide, "DGS10");
        out["fred.y7"] = changeOver(y, "fred:y7", 7 * D, 4 * D, (a, b) => (a - b) * 100);
        out["fred.y28"] = changeOver(y, "fred:y28", 28 * D, 4 * D, (a, b) => (a - b) * 100);
      });
      await attempt(errors, "FRED DTWEXBGS", async () => {
        const u = await fredSeries(wide, "DTWEXBGS");
        out["fred.usd7"] = changeOver(u, "fred:usd7", 7 * D, 4 * D, logChange);
        out["fred.usd28"] = changeOver(u, "fred:usd28", 28 * D, 4 * D, logChange);
      });
      break;
    }
    case "smartmoney": {
      Object.assign(out, extra?.smartMoney ?? {});
      if (!extra?.smartMoney || Object.keys(extra.smartMoney).length === 0) errors.push("нет проверенных независимых адресов Smart Money");
      break;
    }
    case "orderflow":
      break;
  }
  return { series: out, errors };
}

/** Source labels of the series a layer used (for the report and the UI). */
export const seriesSources = (series: Record<string, PitSeries>): string[] => [...new Set(Object.values(series).map((s) => s.source))];
