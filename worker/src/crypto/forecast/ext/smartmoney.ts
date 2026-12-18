import type { AccountSnapshot, PerpFill } from "../../types.js";
import { makeSeries, type PitPoint, type PitSeries } from "./pit.js";

/**
 * Smart Money layer (D) on Hyperliquid data.
 *
 * Performance is measured on *trading* results only: realised PnL − fees + funding,
 * plus unrealised PnL of open positions. Deposits, withdrawals and transfers
 * (userNonFundingLedgerUpdates) move the account value but are not profit, so the
 * drawdown is computed on the trading-PnL curve, relative to the capital at the peak.
 *
 * A wallet takes part in the forecast feature only while it is qualified *at that
 * moment* (from fills before it), it is not flagged as a market maker / technical
 * account, and wallets of one owner (same `group`) form one vote. Position size
 * never makes a trader "smart"; it is not used as a weight.
 */

const DAY = 86_400_000;
const H = 3_600_000;

export interface LedgerFlow {
  time: number;
  kind: "deposit" | "withdraw" | "transfer_in" | "transfer_out" | "vault" | "other";
  /** Signed USD amount from the wallet's point of view (+ = money in). */
  usd: number;
}

export interface FundingPayment {
  time: number;
  coin: string;
  /** Signed USDC (+ = received). */
  usd: number;
}

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
const num = (x: unknown): number => (typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : Number.NaN);

/** Parses userNonFundingLedgerUpdates for `wallet` (lower-case comparison). */
export function parseLedger(raw: unknown, wallet: string): LedgerFlow[] {
  const me = wallet.toLowerCase();
  const out: LedgerFlow[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    const o = obj(r);
    const d = obj(o.delta);
    const time = num(o.time);
    const type = String(d.type ?? "");
    if (!Number.isFinite(time)) continue;
    const usdc = num(d.usdc ?? d.usdcValue ?? d.amount);
    if (!Number.isFinite(usdc)) continue;
    const from = String(d.user ?? "").toLowerCase();
    const to = String(d.destination ?? "").toLowerCase();
    if (type === "deposit") out.push({ time, kind: "deposit", usd: Math.abs(usdc) });
    else if (type === "withdraw") out.push({ time, kind: "withdraw", usd: -Math.abs(usdc) });
    else if (type === "internalTransfer" || type === "subAccountTransfer" || type === "spotTransfer") {
      if (to === me && from !== me) out.push({ time, kind: "transfer_in", usd: Math.abs(usdc) });
      else if (from === me && to !== me) out.push({ time, kind: "transfer_out", usd: -Math.abs(usdc) });
    } else if (type === "vaultDeposit") out.push({ time, kind: "vault", usd: -Math.abs(usdc) });
    else if (type === "vaultWithdraw") out.push({ time, kind: "vault", usd: Math.abs(num(d.netWithdrawnUsd ?? d.requestedUsd ?? usdc)) || 0 });
    // accountClassTransfer (spot ↔ perp of the same wallet) is not an external flow.
  }
  return out.sort((a, b) => a.time - b.time);
}

export function parseFundingPayments(raw: unknown): FundingPayment[] {
  const out: FundingPayment[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    const o = obj(r);
    const d = obj(o.delta);
    const time = num(o.time);
    const usd = num(d.usdc);
    if (Number.isFinite(time) && Number.isFinite(usd) && typeof d.coin === "string") out.push({ time, coin: d.coin, usd });
  }
  return out.sort((a, b) => a.time - b.time);
}

export interface TradingPerformance {
  from: number | null;
  to: number;
  realizedPnl: number;
  fees: number;
  funding: number;
  unrealizedPnl: number | null;
  /** realised − fees + funding (+ unrealised when known). */
  netTradingPnl: number;
  deposits: number;
  withdrawals: number;
  netFlows: number;
  closedTrades: number;
  profitFactor: number | null;
  /** Max drawdown of the trading-PnL curve relative to the capital at the peak (0…1), null if capital unknown. */
  tradingDrawdown: number | null;
  months: number;
  positiveMonthShare: number | null;
}

/**
 * Trading performance from fills, funding and ledger flows. `capital` (account value
 * now) is rolled back through flows and trading PnL to estimate capital at each peak.
 */
export function tradingPerformance(fills: readonly PerpFill[], funding: readonly FundingPayment[], flows: readonly LedgerFlow[], account: AccountSnapshot | null, now: number): TradingPerformance {
  type Ev = { time: number; pnl: number; flow: number };
  const ev: Ev[] = [];
  const closes = new Map<string, number>();
  let realized = 0;
  let fees = 0;
  for (const f of fills) {
    realized += f.closedPnl;
    fees += f.fee;
    ev.push({ time: f.time, pnl: f.closedPnl - f.fee, flow: 0 });
    if (f.closedPnl !== 0) closes.set(`${f.coin}:${f.oid || f.tid}`, (closes.get(`${f.coin}:${f.oid || f.tid}`) ?? 0) + f.closedPnl - f.fee);
  }
  let fund = 0;
  for (const p of funding) {
    fund += p.usd;
    ev.push({ time: p.time, pnl: p.usd, flow: 0 });
  }
  let deposits = 0;
  let withdrawals = 0;
  for (const fl of flows) {
    if (fl.usd > 0) deposits += fl.usd;
    else withdrawals -= fl.usd;
    ev.push({ time: fl.time, pnl: 0, flow: fl.usd });
  }
  ev.sort((a, b) => a.time - b.time);
  const unrealized = account ? account.positions.reduce((s, p) => s + (p.unrealizedPnl ?? 0), 0) : null;
  // Capital path: capital(now) is known; walk back subtracting pnl and flows.
  const totalPnl = ev.reduce((s, e) => s + e.pnl, 0);
  const totalFlow = ev.reduce((s, e) => s + e.flow, 0);
  const capitalNow = account?.accountValue ?? null;
  let dd: number | null = null;
  if (capitalNow !== null && capitalNow > 0) {
    let capital = capitalNow - (unrealized ?? 0) - totalPnl - totalFlow;
    let cum = 0;
    let peak = 0;
    let peakCapital = Math.max(capital, 1e-9);
    let worst = 0;
    for (const e of ev) {
      capital += e.pnl + e.flow;
      cum += e.pnl;
      if (cum > peak) {
        peak = cum;
        peakCapital = Math.max(capital, 1e-9);
      }
      if (peakCapital > 0) worst = Math.max(worst, (peak - cum) / peakCapital);
    }
    dd = Math.min(worst, 1);
  }
  const results = [...closes.values()];
  const gp = results.filter((x) => x > 0).reduce((s, x) => s + x, 0);
  const gl = -results.filter((x) => x < 0).reduce((s, x) => s + x, 0);
  const byMonth = new Map<string, number>();
  for (const e of ev) if (e.pnl !== 0) byMonth.set(new Date(e.time).toISOString().slice(0, 7), (byMonth.get(new Date(e.time).toISOString().slice(0, 7)) ?? 0) + e.pnl);
  const months = [...byMonth.values()];
  return {
    from: ev[0]?.time ?? null,
    to: now,
    realizedPnl: realized,
    fees,
    funding: fund,
    unrealizedPnl: unrealized,
    netTradingPnl: realized - fees + fund + (unrealized ?? 0),
    deposits,
    withdrawals,
    netFlows: deposits - withdrawals,
    closedTrades: results.length,
    profitFactor: gl > 0 ? gp / gl : null,
    tradingDrawdown: dd,
    months: months.length,
    positiveMonthShare: months.length ? months.filter((m) => m > 0).length / months.length : null,
  };
}

export interface WalletRole {
  role: "trader" | "market_maker" | "unknown";
  reasons: string[];
  fillsPerDay: number;
  makerShare: number | null;
  medianHoldHours: number | null;
}

/**
 * Market-maker / technical-account screen. Flags only on strong evidence: very
 * high fill rate AND almost only passive (maker) fills AND short holding; anything
 * in between stays "unknown" (kept, but reported).
 */
export function walletRole(fills: ReadonlyArray<PerpFill & { crossed?: boolean }>): WalletRole {
  if (fills.length < 20) return { role: "unknown", reasons: ["мало сделок для оценки"], fillsPerDay: 0, makerShare: null, medianHoldHours: null };
  const span = Math.max(((fills[fills.length - 1] as PerpFill).time - (fills[0] as PerpFill).time) / DAY, 1 / 24);
  const perDay = fills.length / span;
  const known = fills.filter((f) => typeof f.crossed === "boolean");
  const makerShare = known.length >= 20 ? known.filter((f) => f.crossed === false).length / known.length : null;
  // Holding time: from an opening fill (start 0) to the fill that returns the coin to 0.
  const holds: number[] = [];
  const open = new Map<string, number>();
  for (const f of fills) {
    const end = f.startPosition + (f.side === "B" ? f.sz : -f.sz);
    if (f.startPosition === 0 && end !== 0) open.set(f.coin, f.time);
    else if (end === 0 && open.has(f.coin)) {
      holds.push((f.time - (open.get(f.coin) as number)) / H);
      open.delete(f.coin);
    }
  }
  holds.sort((a, b) => a - b);
  const medianHold = holds.length ? (holds[Math.floor(holds.length / 2)] as number) : null;
  const reasons: string[] = [];
  if (perDay >= 300) reasons.push(`${Math.round(perDay)} сделок в день`);
  if (makerShare !== null && makerShare >= 0.9) reasons.push(`${Math.round(makerShare * 100)}% пассивных (maker) сделок`);
  if (medianHold !== null && medianHold < 0.25) reasons.push(`медианное удержание ${Math.round(medianHold * 60)} мин`);
  const mm = perDay >= 300 && makerShare !== null && makerShare >= 0.9 && (medianHold === null || medianHold < 1);
  return { role: mm ? "market_maker" : reasons.length ? "unknown" : "trader", reasons, fillsPerDay: perDay, makerShare, medianHoldHours: medianHold };
}

export interface PitQualifyOptions {
  lookbackDays: number;
  minClosedTrades: number;
  minProfitFactor: number;
  minHistoryDays: number;
}

export const DEFAULT_PIT_QUALIFY: PitQualifyOptions = { lookbackDays: 120, minClosedTrades: 30, minProfitFactor: 1.2, minHistoryDays: 90 };

/** Qualification at `at` from fills and funding strictly before `at` (no hindsight). Returns a quality weight in (0, 1] or 0. */
export function qualityAt(fills: readonly PerpFill[], funding: readonly FundingPayment[], at: number, o: PitQualifyOptions = DEFAULT_PIT_QUALIFY): number {
  const first = fills[0]?.time;
  if (first === undefined || at - first < o.minHistoryDays * DAY) return 0;
  const since = at - o.lookbackDays * DAY;
  const closes = new Map<string, number>();
  let net = 0;
  for (const f of fills) {
    if (f.time >= at) break;
    if (f.time < since) continue;
    net += f.closedPnl - f.fee;
    if (f.closedPnl !== 0) closes.set(`${f.coin}:${f.oid || f.tid}`, (closes.get(`${f.coin}:${f.oid || f.tid}`) ?? 0) + f.closedPnl - f.fee);
  }
  for (const p of funding) if (p.time >= since && p.time < at) net += p.usd;
  const r = [...closes.values()];
  if (r.length < o.minClosedTrades || net <= 0) return 0;
  const gp = r.filter((x) => x > 0).reduce((s, x) => s + x, 0);
  const gl = -r.filter((x) => x < 0).reduce((s, x) => s + x, 0);
  const pf = gl > 0 ? gp / gl : 3;
  if (pf < o.minProfitFactor) return 0;
  // Weight grows with the edge (profit factor) and the sample, capped: never with position size.
  return Math.min(1, (pf - 1) / 2) * Math.min(1, r.length / 100);
}

/** Signed position on `coin` right after time t (from the fill sequence). */
export function positionAt(fills: readonly PerpFill[], coin: string, t: number): number | null {
  let pos: number | null = null;
  for (const f of fills) {
    if (f.coin !== coin) continue;
    if (f.time > t) {
      // Before the first known fill the position equals that fill's start position.
      return pos ?? f.startPosition;
    }
    pos = f.startPosition + (f.side === "B" ? f.sz : -f.sz);
  }
  return pos;
}

export interface SmartWallet {
  address: string;
  /** Owner group (one vote per group); defaults to the address. */
  group: string;
  fills: PerpFill[];
  funding: FundingPayment[];
  role: WalletRole["role"];
}

export const MIN_SMART_GROUPS = 5;

/**
 * Hourly point-in-time series for one coin:
 *   sm.net    — quality-weighted mean direction of qualified independent groups (−1…1);
 *   sm.agree  — share of groups on the majority side;
 *   sm.netChg — change of sm.net over 24 h.
 * Hours with fewer than `minGroups` qualified groups are missing (the layer then
 * does not influence the forecast). Fills are public in real time: available at the hour close + 1 min.
 */
export function smartMoneySeries(wallets: readonly SmartWallet[], coin: string, from: number, to: number, minGroups = MIN_SMART_GROUPS): Record<"sm.net" | "sm.agree" | "sm.netChg", PitSeries> {
  const eligible = wallets.filter((w) => w.role !== "market_maker");
  const groups = new Map<string, SmartWallet[]>();
  for (const w of eligible) groups.set(w.group || w.address, [...(groups.get(w.group || w.address) ?? []), w]);
  const net: PitPoint[] = [];
  const agree: PitPoint[] = [];
  // Daily qualification checkpoints (qualification only changes slowly).
  const qCache = new Map<string, number>();
  const quality = (w: SmartWallet, t: number) => {
    const day = Math.floor(t / DAY) * DAY;
    const k = `${w.address}:${day}`;
    if (!qCache.has(k)) qCache.set(k, qualityAt(w.fills, w.funding, day));
    return qCache.get(k) as number;
  };
  for (let t = Math.ceil(from / H) * H; t <= to; t += H) {
    let wsum = 0;
    let dsum = 0;
    let n = 0;
    let longs = 0;
    for (const members of groups.values()) {
      let q = 0;
      let exposure = 0;
      for (const w of members) {
        const qw = quality(w, t);
        if (qw <= 0) continue;
        q = Math.max(q, qw);
        exposure += positionAt(w.fills, coin, t) ?? 0;
      }
      if (q <= 0) continue;
      n++;
      const dir = Math.sign(exposure);
      if (dir > 0) longs++;
      wsum += q;
      dsum += q * dir;
    }
    if (n < minGroups || wsum <= 0) continue;
    net.push({ t, a: t + 60_000, v: dsum / wsum });
    agree.push({ t, a: t + 60_000, v: Math.max(longs, n - longs) / n });
  }
  const netSeries = makeSeries(`sm:${coin}:net`, "Hyperliquid: позиции проверенных трейдеров", net);
  const byT = new Map(net.map((p) => [p.t, p.v]));
  const chg = net.flatMap((p) => (byT.has(p.t - 24 * H) ? [{ t: p.t, a: p.a, v: p.v - (byT.get(p.t - 24 * H) as number) }] : []));
  return {
    "sm.net": netSeries,
    "sm.agree": makeSeries(`sm:${coin}:agree`, "Hyperliquid: согласованность проверенных трейдеров", agree),
    "sm.netChg": makeSeries(`sm:${coin}:netChg`, "Hyperliquid: изменение экспозиции проверенных трейдеров", chg),
  };
}
