import { createHash } from "node:crypto";
import { linearScale, logScale } from "../utils/math.js";
import type { CryptoConfig } from "./config.js";
import type {
  AccountSnapshot,
  CriterionCheck,
  PatternKind,
  PerpFill,
  PositionEvent,
  Portfolio,
  Qualification,
  SeriesPoint,
  TraderStats,
  TradingPattern,
  WalletPerformance,
  WalletRecord,
} from "./types.js";

const DAY = 86_400_000;

/* ------------------------------------------------------------------ */
/* Trader statistics                                                   */
/* ------------------------------------------------------------------ */

/** "2026-03" for a UTC timestamp. */
const monthOf = (ts: number): string => new Date(ts).toISOString().slice(0, 7);

/**
 * Max drawdown of the cumulative PnL curve, relative to the account value at
 * the peak (deposits/withdrawals do not move the PnL curve, unlike account
 * value). Returns a fraction, or null when the curve is too short.
 */
export function maxDrawdown(pnl: readonly SeriesPoint[], accountValue: readonly SeriesPoint[]): number | null {
  if (pnl.length < 3) return null;
  const avAt = (ts: number): number | null => {
    let best: SeriesPoint | null = null;
    for (const p of accountValue) if (p[0] <= ts && (!best || p[0] > best[0])) best = p;
    return best ? best[1] : (accountValue[0]?.[1] ?? null);
  };
  let peak = pnl[0] as SeriesPoint;
  let worst = 0;
  for (const p of pnl) {
    if (p[1] > peak[1]) peak = p;
    const base = avAt(peak[0]);
    if (base === null || base <= 0) continue;
    const dd = (peak[1] - p[1]) / base;
    if (dd > worst) worst = dd;
  }
  // Deposits/withdrawals can push the ratio past 100%; a drawdown above the whole capital is not meaningful.
  return Math.min(worst, 1);
}

/** Calendar-month PnL from a cumulative PnL series (needs a point in the previous month as the base). */
export function monthlyPnl(pnl: readonly SeriesPoint[]): Array<{ month: string; pnl: number }> {
  const lastByMonth = new Map<string, number>();
  for (const [ts, v] of pnl) lastByMonth.set(monthOf(ts), v);
  const months = [...lastByMonth.keys()].sort();
  const out: Array<{ month: string; pnl: number }> = [];
  for (let i = 1; i < months.length; i++) {
    const prev = lastByMonth.get(months[i - 1] as string) as number;
    const cur = lastByMonth.get(months[i] as string) as number;
    out.push({ month: months[i] as string, pnl: cur - prev });
  }
  return out;
}

/**
 * Stats from fills + portfolio. A "closed trade" is one closing order (fills of
 * the same order id on the same coin with non-zero realized PnL are summed), so
 * a large order split into many fills is still one trade.
 */
export function computeTraderStats(fills: readonly PerpFill[], truncated: boolean, portfolio: Portfolio | null, account: AccountSnapshot | null, nowMs: number, lookbackDays: number): TraderStats {
  const closes = new Map<string, number>();
  let fees = 0;
  let realized = 0;
  const days = new Set<string>();
  const coins = new Set<string>();
  for (const f of fills) {
    fees += f.fee;
    realized += f.closedPnl;
    days.add(new Date(f.time).toISOString().slice(0, 10));
    coins.add(f.coin);
    const isClose = f.closedPnl !== 0 || /^close|liquidat/i.test(f.dir);
    if (!isClose) continue;
    const key = `${f.coin}:${f.oid || f.tid}`;
    closes.set(key, (closes.get(key) ?? 0) + f.closedPnl - f.fee);
  }
  const results = [...closes.values()];
  const wins = results.filter((v) => v > 0);
  const losses = results.filter((v) => v < 0);
  const grossProfit = wins.reduce((s, v) => s + v, 0);
  const grossLoss = -losses.reduce((s, v) => s + v, 0);

  const series = portfolio?.perpAllTime ?? portfolio?.allTime ?? null;
  const allTime = portfolio?.allTime ?? series;
  const firstPoint = allTime?.accountValue.find((p) => p[1] > 0)?.[0] ?? allTime?.pnl[0]?.[0] ?? null;
  const firstFill = fills[0]?.time ?? null;
  const historyStart = [firstPoint, firstFill].filter((v): v is number => v !== null).reduce((a, b) => Math.min(a, b), Infinity);
  const months = series ? monthlyPnl(series.pnl) : [];

  return {
    computedAt: nowMs,
    lookbackDays,
    fillsAnalyzed: fills.length,
    fillsTruncated: truncated,
    fillCoverageDays: truncated && fills.length > 0 ? Math.floor(((fills[fills.length - 1] as PerpFill).time - (fills[0] as PerpFill).time) / DAY) : lookbackDays,
    closedTrades: results.length,
    wins: wins.length,
    losses: losses.length,
    winRate: results.length ? wins.length / results.length : null,
    realizedPnl: realized - fees,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    fees,
    firstFillAt: firstFill,
    lastFillAt: fills[fills.length - 1]?.time ?? null,
    activeDays: days.size,
    coins: [...coins].sort(),
    historyDays: Number.isFinite(historyStart) ? Math.floor((nowMs - historyStart) / DAY) : null,
    allTimePnl: series?.pnl[series.pnl.length - 1]?.[1] ?? null,
    maxDrawdown: series ? maxDrawdown(series.pnl, allTime?.accountValue ?? series.accountValue) : null,
    months,
    positiveMonths: months.filter((m) => m.pnl > 0).length,
    accountValue: account?.accountValue ?? allTime?.accountValue[allTime.accountValue.length - 1]?.[1] ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* Qualification                                                       */
/* ------------------------------------------------------------------ */

/**
 * A wallet is called smart money only when every gate passes: enough closed
 * trades, history and months (sample), and positive, stable, not too risky
 * results (performance). Position size is never part of this decision.
 */
export function qualify(stats: TraderStats | null, cfg: CryptoConfig, extra?: { performance?: WalletPerformance | null; role?: WalletRecord["role"] }): Qualification {
  if (!stats) return { status: "NO_DATA", score: 0, checks: [], components: {} };
  const months = stats.months.length;
  const posShare = months ? stats.positiveMonths / months : null;
  const checks: CriterionCheck[] = [
    { code: "closedTrades", kind: "sample", op: "min", value: stats.closedTrades, threshold: cfg.SM_MIN_CLOSED_TRADES, ok: stats.closedTrades >= cfg.SM_MIN_CLOSED_TRADES },
    {
      code: "fillCoverageDays",
      kind: "sample",
      op: "min",
      value: stats.fillCoverageDays ?? stats.lookbackDays,
      threshold: cfg.SM_MIN_FILL_COVERAGE_DAYS,
      ok: (stats.fillCoverageDays ?? stats.lookbackDays) >= cfg.SM_MIN_FILL_COVERAGE_DAYS,
    },
    { code: "historyDays", kind: "sample", op: "min", value: stats.historyDays, threshold: cfg.SM_MIN_HISTORY_DAYS, ok: (stats.historyDays ?? 0) >= cfg.SM_MIN_HISTORY_DAYS },
    { code: "months", kind: "sample", op: "min", value: months, threshold: cfg.SM_MIN_MONTHS, ok: months >= cfg.SM_MIN_MONTHS },
    { code: "realizedPnl", kind: "performance", op: "min", value: stats.realizedPnl, threshold: cfg.SM_MIN_REALIZED_PNL, ok: stats.realizedPnl >= cfg.SM_MIN_REALIZED_PNL },
    {
      code: "profitFactor",
      kind: "performance",
      op: "min",
      value: stats.profitFactor,
      threshold: cfg.SM_MIN_PROFIT_FACTOR,
      ok: stats.profitFactor !== null ? stats.profitFactor >= cfg.SM_MIN_PROFIT_FACTOR : stats.grossLoss === 0 && stats.grossProfit > 0 && stats.closedTrades >= cfg.SM_MIN_CLOSED_TRADES,
    },
    { code: "maxDrawdown", kind: "performance", op: "max", value: stats.maxDrawdown, threshold: cfg.SM_MAX_DRAWDOWN, ok: stats.maxDrawdown !== null && stats.maxDrawdown <= cfg.SM_MAX_DRAWDOWN },
    { code: "positiveMonths", kind: "performance", op: "min", value: posShare, threshold: cfg.SM_MIN_POSITIVE_MONTH_SHARE, ok: posShare !== null && posShare >= cfg.SM_MIN_POSITIVE_MONTH_SHARE },
  ];
  // Trading-only result (fees and funding included, deposits/withdrawals excluded) must be positive.
  if (extra?.performance) checks.push({ code: "netTradingPnl", kind: "performance", op: "min", value: extra.performance.netTradingPnl, threshold: 0, ok: extra.performance.netTradingPnl > 0 });
  // Market makers / technical accounts are not smart money (only on strong evidence, see walletRole).
  if (extra?.role) checks.push({ code: "role", kind: "performance", op: "min", value: extra.role.role === "market_maker" ? 0 : 1, threshold: 1, ok: extra.role.role !== "market_maker" });

  const components = {
    realizedPnl: logScale(stats.realizedPnl, cfg.SM_MIN_REALIZED_PNL / 10, 2_000_000),
    profitFactor: stats.profitFactor === null ? (stats.grossProfit > 0 ? 1 : 0) : linearScale(stats.profitFactor, 1, 3),
    winRate: stats.winRate === null ? 0 : linearScale(stats.winRate, 0.4, 0.7),
    drawdown: stats.maxDrawdown === null ? 0 : linearScale(stats.maxDrawdown, 0.6, 0.1),
    stability: posShare ?? 0,
    sample: logScale(stats.closedTrades, 10, 500),
  };
  const weights = { realizedPnl: 25, profitFactor: 20, winRate: 15, drawdown: 20, stability: 10, sample: 10 };
  const score = Math.round(Object.entries(weights).reduce((s, [k, w]) => s + w * (components[k as keyof typeof components] ?? 0), 0));

  const sampleOk = checks.filter((c) => c.kind === "sample").every((c) => c.ok);
  const perfOk = checks.filter((c) => c.kind === "performance").every((c) => c.ok);
  const status = !sampleOk ? "INSUFFICIENT_HISTORY" : perfOk ? "SMART_MONEY" : "NOT_QUALIFIED";
  return { status, score, checks, components };
}

/* ------------------------------------------------------------------ */
/* Position changes between two snapshots                              */
/* ------------------------------------------------------------------ */

export function diffPositions(wallet: string, prev: AccountSnapshot | null, curr: AccountSnapshot, nowMs: number, minChange: number): PositionEvent[] {
  if (!prev) return []; // first snapshot is a baseline, not "opened now"
  const before = new Map(prev.positions.map((p) => [p.coin, p]));
  const after = new Map(curr.positions.map((p) => [p.coin, p]));
  const coins = new Set([...before.keys(), ...after.keys()]);
  const events: PositionEvent[] = [];
  for (const coin of [...coins].sort()) {
    const b = before.get(coin);
    const a = after.get(coin);
    const sb = b?.size ?? 0;
    const sa = a?.size ?? 0;
    const px = a && a.size !== 0 ? a.positionValue / Math.abs(a.size) : b && b.size !== 0 ? b.positionValue / Math.abs(b.size) : null;
    let type: PositionEvent["type"] | null = null;
    if (sb === 0 && sa !== 0) type = "OPEN";
    else if (sb !== 0 && sa === 0) type = "CLOSE";
    else if (Math.sign(sb) !== Math.sign(sa)) type = "FLIP";
    else if (Math.abs(sa) >= Math.abs(sb) * (1 + minChange)) type = "INCREASE";
    else if (Math.abs(sa) <= Math.abs(sb) * (1 - minChange)) type = "REDUCE";
    if (!type) continue;
    const sideSize = type === "CLOSE" ? sb : sa;
    const delta = type === "FLIP" || type === "OPEN" ? Math.abs(sa) : Math.abs(Math.abs(sa) - Math.abs(sb));
    events.push({
      id: `pe_${createHash("sha1").update(`${wallet}:${coin}:${type}:${sb}:${sa}:${curr.time}`).digest("hex").slice(0, 14)}`,
      wallet,
      coin,
      type,
      side: sideSize > 0 ? "LONG" : "SHORT",
      sizeBefore: sb,
      sizeAfter: sa,
      price: px,
      notionalUsd: px !== null ? delta * px : 0,
      detectedAt: nowMs,
    });
  }
  return events;
}

/* ------------------------------------------------------------------ */
/* Opening time and repeated actions (from fills)                       */
/* ------------------------------------------------------------------ */

/**
 * When was the current position on `coin` opened? Walks fills backwards to the
 * last fill that started from a flat (or opposite) position. null = not found
 * within the available fills (older than the fetched history).
 */
export function positionOpenedAt(fills: readonly PerpFill[], coin: string, currentSize: number): number | null {
  if (currentSize === 0) return null;
  const own = fills.filter((f) => f.coin === coin).sort((a, b) => a.time - b.time);
  for (let i = own.length - 1; i >= 0; i--) {
    const f = own[i] as PerpFill;
    const delta = f.side === "B" ? f.sz : -f.sz;
    const end = f.startPosition + delta;
    if ((f.startPosition === 0 || Math.sign(f.startPosition) !== Math.sign(end)) && Math.sign(end) === Math.sign(currentSize)) return f.time;
  }
  return null;
}

/**
 * Repeated same-direction actions in the window: several separate orders that
 * keep adding to (or cutting) a position on one coin.
 */
export function detectPatterns(fills: readonly PerpFill[], nowMs: number, windowHours: number, minOrders: number): TradingPattern[] {
  const since = nowMs - windowHours * 3_600_000;
  const groups = new Map<string, { coin: string; kind: PatternKind; orders: Set<number>; notional: number; first: number; last: number }>();
  for (const f of fills) {
    if (f.time < since) continue;
    const d = f.dir.toLowerCase();
    let kind: PatternKind | null = null;
    if (d === "open long") kind = "ACCUMULATING_LONG";
    else if (d === "open short") kind = "ACCUMULATING_SHORT";
    else if (d === "close long") kind = "REDUCING_LONG";
    else if (d === "close short") kind = "REDUCING_SHORT";
    if (!kind) continue;
    const key = `${f.coin}:${kind}`;
    const g = groups.get(key) ?? { coin: f.coin, kind, orders: new Set<number>(), notional: 0, first: f.time, last: f.time };
    g.orders.add(f.oid || f.tid);
    g.notional += f.px * f.sz;
    g.first = Math.min(g.first, f.time);
    g.last = Math.max(g.last, f.time);
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => g.orders.size >= minOrders)
    .map((g) => ({ coin: g.coin, kind: g.kind, orders: g.orders.size, notionalUsd: Math.round(g.notional), firstAt: g.first, lastAt: g.last }))
    .sort((a, b) => b.lastAt - a.lastAt);
}
