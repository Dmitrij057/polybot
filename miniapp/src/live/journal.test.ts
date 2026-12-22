import { describe, expect, it } from "vitest";
import { COINS } from "./coins";
import { advance, emptyJournal, journalFile, loadFrom, verdictOf, type Closed, type JournalState } from "./journal";
import type { ModelFile } from "./signal";
import { tape } from "./tape";
import type { Candle } from "./types";

const H = 3_600_000;
const DAY = 24 * H;
const T0 = Date.UTC(2026, 11, 1);
const flat = { run: 0, btcStretch: 0, calm: 0, shake: 0, ethBtc: 0 };
/** Always LONG at 55 %. */
const long: ModelFile = { id: "m1", versions: { "1h": [{ from: 0, bias: 0.1, w: flat }], "4h": [{ from: 0, bias: 0.1, w: flat }] } };
const out: ModelFile = { id: "m1", versions: { "1h": [{ from: 0, bias: 0, w: flat }], "4h": [{ from: 0, bias: 0, w: flat }] } };

const series = (ms: number, n: number) =>
  new Map(
    COINS.map((c, k) => [
      c.id,
      Array.from({ length: n }, (_, i): Candle => {
        const p = 100 + 10 * Math.sin(i / (9 + k)) + i * 0.05;
        return { t: T0 + i * ms, o: p, h: p, l: p, c: p, quoteVol: 1, takerBuyQuoteVol: null, closed: true };
      }),
    ]),
  );
const h1 = series(H, 1000);
const tapes = { "1h": tape("1h", h1), "4h": tape("4h", series(4 * H, 250)) };
const NOW = T0 + 600 * H;
const price = (coin: string, at: number) => h1.get(coin)?.find((c) => c.t + H === at)?.c as number;

describe("advance", () => {
  const first = advance(emptyJournal(NOW), "day", tapes, NOW, long);
  it("the first run records only the current signals", () => {
    expect(first.closed).toEqual([]);
    expect(first.state.checkedTo.day).toBe(NOW);
    expect(first.state.open).toHaveLength(COINS.length);
    expect(first.state.open[0]).toEqual({ setup: "day", coin: "BTC", side: "LONG", at: NOW, chance: 55, price: price("BTC", NOW), model: "m1" });
  });
  it("out of position records nothing", () => {
    expect(advance(emptyJournal(NOW), "day", tapes, NOW, out).state.open).toEqual([]);
  });
  it("a signal stays open for its whole horizon, then gets its result", () => {
    const later = advance(first.state, "day", tapes, NOW + DAY - H, long);
    expect(later.closed).toEqual([]);
    expect(later.state.open).toEqual(first.state.open);
    const done = advance(later.state, "day", tapes, NOW + DAY, out);
    expect(done.state.open).toEqual([]);
    expect(done.closed).toHaveLength(COINS.length);
    expect(done.closed[0]).toMatchObject({ coin: "BTC", at: NOW });
    expect(done.closed[0]?.move).toBeCloseTo((price("BTC", NOW + DAY) / price("BTC", NOW) - 1) * 100, 4);
  });
  it("hours missed between runs are caught up with the same result", () => {
    const late = advance(first.state, "day", tapes, NOW + 60 * H, long);
    let s = first.state;
    const closed: Closed[] = [];
    for (let h = 1; h <= 60; h++) {
      const r = advance(s, "day", tapes, NOW + h * H, long);
      s = r.state;
      closed.push(...r.closed);
    }
    expect(late.closed).toEqual(closed);
    expect(late.state).toEqual(s);
    expect(late.closed).toHaveLength(2 * COINS.length);
  });
  it("running twice in the same hour changes nothing", () => {
    const again = advance(first.state, "day", tapes, NOW + H / 2, long);
    expect(again).toEqual({ state: first.state, closed: [] });
  });
  it("leaves the other signal's entries alone", () => {
    const other = { ...first.state.open[0]!, setup: "15m" as const, at: 0 };
    const r = advance({ ...first.state, open: [other] }, "day", tapes, NOW + H, out);
    expect(r.state.open).toEqual([other]);
  });
});

describe("loadFrom", () => {
  it("covers the window before the oldest open signal or unchecked hour", () => {
    const s: JournalState = { since: 0, checkedTo: { day: NOW }, open: [] };
    expect(loadFrom(s, "day", "1h", NOW + H)).toBe(NOW - 121 * H);
    const open = advance(emptyJournal(NOW), "day", tapes, NOW, long).state;
    expect(loadFrom({ ...open, checkedTo: { day: NOW + 10 * H } }, "day", "4h", NOW + 11 * H)).toBe(NOW - 121 * 4 * H);
  });
});

describe("journalFile", () => {
  const rec = (i: number, over: Partial<Closed> = {}): Closed => ({ setup: "day", coin: "BTC", side: "SHORT", at: T0 + i * DAY, chance: 56, price: 100, model: "m1", move: i % 2 ? -1 : 0.5, ...over });
  const all = [...Array.from({ length: 10 }, (_, i) => rec(i)), rec(9, { coin: "ETH", side: "LONG", chance: 54, move: 2 })];
  const f = journalFile(emptyJournal(NOW), all, NOW);
  it("hit rate, promised chance and average move in the signal's direction", () => {
    expect(f.totals.day).toMatchObject({ closed: 11, periods: 10, wins: 6 });
    expect(f.totals.day?.chance).toBeCloseTo((56 * 10 + 54) / 11, 10);
    expect(f.totals.day?.avgMovePct).toBeCloseTo((5 * 1 - 5 * 0.5 + 2) / 11, 10);
    expect(f.totals["15m"]).toBeUndefined();
  });
  it("keeps the last five of each coin, newest first", () => {
    expect(f.last.filter((x) => x.coin === "BTC").map((x) => (x.at - T0) / DAY)).toEqual([9, 8, 7, 6, 5]);
    expect(f.last.filter((x) => x.coin === "ETH")).toHaveLength(1);
  });
});

describe("verdictOf", () => {
  const t = (closed: number, periods: number, wins: number) => ({ closed, periods, wins, chance: 56, avgMovePct: 0 });
  it("no conclusions before 30 separate days", () => {
    expect(verdictOf(undefined)).toBe("empty");
    expect(verdictOf(t(200, 29, 20))).toBe("early");
  });
  it("then a coin toss is the line", () => {
    expect(verdictOf(t(200, 30, 110))).toBe("ok");
    expect(verdictOf(t(200, 30, 99))).toBe("weak");
  });
});
