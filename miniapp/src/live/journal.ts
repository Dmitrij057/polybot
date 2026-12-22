import { MIN_N, type Side } from "./backtest";
import { WINDOW } from "./factors";
import { chance, SETUP_IDS, SETUPS, type ModelFile, type ModelTf, type SetupId } from "./signal";
import { groupBy, signalsAt, type Tapes } from "./tape";
import { TF_MS } from "./types";

/** A signal the app gave, written down before its result is known. */
export interface Entry {
  setup: SetupId;
  coin: string;
  side: Side;
  /** End of the candle that gave it. */
  at: number;
  /** Promised chance, %. */
  chance: number;
  price: number;
  model: string;
}
export interface Closed extends Entry {
  /** Price change over the setup's horizon, %. */
  move: number;
}
export interface JournalState {
  since: number;
  /** Every moment up to this one has been looked at. */
  checkedTo: Partial<Record<SetupId, number>>;
  open: Entry[];
}
export interface Totals {
  closed: number;
  /** Separate horizons with a signal: 20 coins in one day are not 20 independent cases. */
  periods: number;
  wins: number;
  /** Average promised chance, %. */
  chance: number;
  /** In the signal's direction, before fees. */
  avgMovePct: number;
}
export interface JournalFile extends JournalState {
  updatedAt: number;
  totals: Partial<Record<SetupId, Totals>>;
  /** Last results of every coin, newest first. */
  last: Closed[];
}

export const LAST = 5;
const round = (v: number, d: number) => Number(v.toFixed(d));
const sign = (e: Entry) => (e.side === "LONG" ? 1 : -1);
const baseTf = (id: SetupId) => SETUPS[id].tfs[0] as ModelTf;
export const won = (c: Closed): boolean => c.move * sign(c) > 0;

export const emptyJournal = (nowMs: number): JournalState => ({ since: nowMs, checkedTo: {}, open: [] });

/**
 * Walks every candle closed since the last run: settles what has reached its horizon, then writes down new signals.
 * A coin has one open signal at a time, so its results never overlap. The first run records only the present.
 */
export function advance(state: JournalState, id: SetupId, tapes: Tapes, nowMs: number, model: ModelFile): { state: JournalState; closed: Closed[] } {
  const { horizonMs } = SETUPS[id];
  const base = baseTf(id);
  const p = tapes[base];
  if (!p) return { state, closed: [] };
  const step = TF_MS[base];
  const last = Math.floor(Math.min(nowMs, p.end) / step) * step;
  const closed: Closed[] = [];
  let open = state.open;
  for (let at = (state.checkedTo[id] ?? last - step) + step; at <= last; at += step) {
    const due = open.filter((e) => e.setup === id && e.at + horizonMs <= at);
    for (const e of due) {
      const exit = p.closeBy(e.coin, e.at + horizonMs);
      if (exit !== undefined) closed.push({ ...e, move: round((exit / e.price - 1) * 100, 4) });
    }
    open = open.filter((e) => !due.includes(e));
    const busy = new Set(open.filter((e) => e.setup === id).map((e) => e.coin));
    for (const [coin, s] of signalsAt(id, tapes, at, model)) {
      const price = p.closeAt(coin, at);
      if (s.direction === "NEUTRAL" || busy.has(coin) || price === undefined) continue;
      open = [...open, { setup: id, coin, side: s.direction, at, chance: chance(s), price, model: model.id }];
    }
  }
  return { state: { ...state, checkedTo: { ...state.checkedTo, [id]: Math.max(last, state.checkedTo[id] ?? 0) }, open }, closed };
}

/** First candle needed to continue the journal: a full window before the oldest open signal or unchecked moment. */
export function loadFrom(state: JournalState, id: SetupId, tf: ModelTf, nowMs: number): number {
  const at = Math.min(state.checkedTo[id] ?? nowMs, ...state.open.filter((e) => e.setup === id).map((e) => e.at));
  return at - (WINDOW + 1) * TF_MS[tf];
}

function totalsOf(id: SetupId, xs: readonly Closed[]): Totals {
  const avg = (f: (c: Closed) => number) => xs.reduce((s, c) => s + f(c), 0) / xs.length;
  return {
    closed: xs.length,
    periods: new Set(xs.map((c) => Math.floor(c.at / SETUPS[id].horizonMs))).size,
    wins: xs.filter(won).length,
    chance: avg((c) => c.chance),
    avgMovePct: avg((c) => c.move * sign(c)),
  };
}

/** What the app shows: the state plus the score of every result so far. */
export function journalFile(state: JournalState, all: readonly Closed[], nowMs: number): JournalFile {
  const totals: JournalFile["totals"] = {};
  const last: Closed[] = [];
  for (const id of SETUP_IDS) {
    const xs = all.filter((c) => c.setup === id);
    if (!xs.length) continue;
    totals[id] = totalsOf(id, xs);
    for (const own of groupBy(xs, (c) => c.coin).values()) last.push(...own.sort((a, b) => b.at - a.at).slice(0, LAST));
  }
  return { ...state, updatedAt: nowMs, totals, last };
}

/** early: too few separate periods to judge; weak: worse than a coin toss since the journal began. */
export function verdictOf(t: Totals | undefined): "empty" | "early" | "ok" | "weak" {
  if (!t?.closed) return "empty";
  if (t.periods < MIN_N) return "early";
  return t.wins / t.closed < 0.5 ? "weak" : "ok";
}
