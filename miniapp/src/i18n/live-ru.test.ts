import { describe, expect, it } from "vitest";
import { liveRu as L } from "./live-ru";

describe("signal copy", () => {
  it("chance of the signalled direction, or no edge", () => {
    expect(L.signal.chance(54, "LONG", "4h")).toBe("Шанс роста за 4 ч: 54 %");
    expect(L.signal.chance(55, "SHORT", "24h")).toBe("Шанс падения за 24 ч: 55 %");
    expect(L.signal.chance(49, "NEUTRAL", "24h")).toBe("Шанс роста за 24 ч: 49 %. Для входа нужно от 54 % в одну из сторон");
    expect(L.signal.chance(51, "NEUTRAL", "4h")).toBe("Шанс роста за 4 ч: 51 %. Для входа нужно от 52,5 % в одну из сторон");
  });
  it("a reason states the fact and what followed it", () => {
    expect(L.reason({ key: "run", points: 21, value: -6.24 })).toBe("Монета упала на 6,2 % за 120 свечей. После такого цена чуть чаще росла");
    expect(L.reason({ key: "btcStretch", points: -12, value: 1.8 })).toBe("BTC выше своей средней на 1,8 σ. После такого цена чуть чаще падала");
    expect(L.reason({ key: "calm", points: -9, value: 18 })).toBe("Монета беспокойнее большинства: 18-е место по спокойствию. После такого цена чуть чаще падала");
    expect(L.reason({ key: "shake", points: 9, value: 1.6 })).toBe("Рынок встряхнуло: волатильность ×1,6 к обычной. После такого цена чуть чаще росла");
    expect(L.reason({ key: "ethBtc", points: 3, value: -1.2 })).toBe("ETH отстаёт от BTC на 1,2 п. п. за 24 свечи. После такого цена чуть чаще росла");
  });
  it("names the signal, not only the timeframe", () => {
    expect(L.signal.titleFor("15m")).toBe("Сигнал, 15 мин");
    expect(L.signal.titleFor("1h")).toBe("Сигнал на сутки: 1 час + 4 часа");
    expect(L.signal.titleFor("4h")).toBe("Сигнал на сутки: 1 час + 4 часа");
    expect(L.signal.titleFor("1d")).toBe("Сигнал, 1 день");
  });
  it("says what the other timeframe adds", () => {
    expect(L.other({ tf: "4h", points: 21 })).toBe("Индикаторы 4 часов вместе: +2,1 п. п. к шансу роста");
    expect(L.other({ tf: "1h", points: -7 })).toBe("Индикаторы 1 часа вместе: −0,7 п. п. к шансу роста");
  });
  it("the contribution is shown in percentage points", () => {
    expect(L.factor.effect(-18)).toBe("−1,8 п. п.");
  });
});

describe("journal copy", () => {
  const since = Date.UTC(2026, 11, 22, 9);
  const t = { closed: 212, periods: 41, wins: 118, chance: 55.84, avgMovePct: 0.183 };
  it("nothing finished yet", () => {
    expect(L.journal.empty(since, "24h")).toBe("Веду с 22 декабря. Первые итоги появятся, когда у сигналов выйдет срок 24 ч.");
  });
  it("promise against result", () => {
    expect(L.journal.result(t)).toBe("Закрыто 212 сигналов, верных 55,7 %. Обещанный шанс был 55,8 %. Средний ход +0,18 % до комиссии.");
    expect(L.journal.result({ ...t, closed: 1, wins: 1 })).toContain("Закрыт 1 сигнал, верных 100,0 %");
  });
  it("says when it is too early or no longer works", () => {
    expect(L.journal.early(12, "24h")).toBe("Выводы делать рано: накоплено 12 разных суток из 30 нужных.");
    expect(L.journal.early(12, "4h")).toBe("Выводы делать рано: накоплено 12 отрезков по 4 часа из 30 нужных.");
    expect(L.journal.early(1, "4h")).toContain("накоплен 1 отрезок по 4 часа из");
    expect(L.journal.early(22, "4h")).toContain("накоплено 22 отрезка по 4 часа из");
    expect(L.journal.early(1, "24h")).toContain("накоплены 1 сутки из");
    expect(L.journal.weak).toContain("хуже монетки");
  });
  it("one result of the coin", () => {
    expect(L.journal.move(1.234)).toBe("+1,23 %");
    expect(L.journal.move(-0.5)).toBe("−0,5 %");
  });
});
