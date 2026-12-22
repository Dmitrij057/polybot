import { describe, expect, it } from "vitest";
import { liveRu as L } from "./live-ru";

describe("signal copy", () => {
  it("chance of the signalled direction, or no edge", () => {
    expect(L.signal.chance(54, "LONG", "4h")).toBe("Шанс роста за 4 ч: 54 %");
    expect(L.signal.chance(55, "SHORT", "24h")).toBe("Шанс падения за 24 ч: 55 %");
    expect(L.signal.chance(49, "NEUTRAL", "24h")).toBe("Шанс роста за 24 ч: 49 %, перевеса нет");
  });
  it("a reason states the fact and what followed it", () => {
    expect(L.reason({ key: "run", points: 21, value: -6.24 })).toBe("Монета упала на 6,2 % за 120 свечей. После такого цена чуть чаще росла");
    expect(L.reason({ key: "btcStretch", points: -12, value: 1.8 })).toBe("BTC выше своей средней на 1,8 σ. После такого цена чуть чаще падала");
    expect(L.reason({ key: "calm", points: -9, value: 18 })).toBe("Монета беспокойнее большинства: 18-е место по спокойствию. После такого цена чуть чаще падала");
    expect(L.reason({ key: "shake", points: 9, value: 1.6 })).toBe("Рынок встряхнуло: волатильность ×1,6 к обычной. После такого цена чуть чаще росла");
    expect(L.reason({ key: "ethBtc", points: 3, value: -1.2 })).toBe("ETH отстаёт от BTC на 1,2 п. п. за 24 свечи. После такого цена чуть чаще росла");
  });
  it("the contribution is shown in percentage points", () => {
    expect(L.factor.effect(-18)).toBe("−1,8 п. п.");
  });
});
