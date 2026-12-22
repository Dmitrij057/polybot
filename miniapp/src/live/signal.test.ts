import { describe, expect, it } from "vitest";
import { FACTOR_KEYS, type FactorReading } from "./factors";
import { chance, MODEL, MODEL_TFS, noSignal, scoreFactors, topReasons, versionAt, type ModelFile, type ModelVersion } from "./signal";

const v: ModelVersion = { from: 0, bias: 0, w: { run: -0.06, btcStretch: -0.06, calm: 0.04, shake: 0.04, ethBtc: -0.02 } };
const read = (xs: Partial<Record<(typeof FACTOR_KEYS)[number], number>>): FactorReading[] => FACTOR_KEYS.map((key) => ({ key, x: xs[key] ?? 0, value: xs[key] ?? 0 }));

describe("scoreFactors", () => {
  it("an oversold coin in a shaken market is a LONG", () => {
    const s = scoreFactors("1h", read({ run: -1, btcStretch: -1, shake: 1 }), v);
    expect(s.score).toBe(80); // 500 × 0.16
    expect(s).toMatchObject({ direction: "LONG", strength: 80 });
  });
  it("an overheated coin is a SHORT", () => {
    expect(scoreFactors("1h", read({ run: 1 }), v)).toMatchObject({ score: -30, direction: "SHORT" });
  });
  it("factors that cancel out keep us out of the market", () => {
    expect(scoreFactors("1h", read({ run: 1, shake: 1 }), v)).toMatchObject({ score: -10, direction: "NEUTRAL" });
  });
  it("reasons add up to the score and point where the factor pushes", () => {
    const s = scoreFactors("4h", read({ run: 0.5, calm: -0.5, ethBtc: 1 }), v);
    expect(Math.round(s.reasons.reduce((a, r) => a + r.points, 0))).toBe(s.score);
    expect(s.reasons.find((r) => r.key === "run")?.points).toBeCloseTo(-15, 10);
    expect(s.reasons.find((r) => r.key === "calm")?.points).toBeCloseTo(-10, 10);
  });
  it("the score stays within ±100", () => {
    expect(scoreFactors("1h", read({ run: -1 }), { ...v, w: { ...v.w, run: -1 } }).score).toBe(100);
  });
});

describe("chance", () => {
  it("probability of the signalled direction, in %", () => {
    expect(chance(scoreFactors("1h", read({ run: 1 }), v))).toBe(53);
    expect(chance(scoreFactors("1h", read({ run: -1 }), v))).toBe(53);
    expect(chance(scoreFactors("1h", read({ run: 1, shake: 1 }), v))).toBe(49); // no position: chance of growth
  });
});

describe("noSignal", () => {
  it("is out of position with nothing behind it", () => {
    expect(noSignal("1d")).toEqual({ tf: "1d", score: 0, direction: "NEUTRAL", strength: 0, reasons: [] });
  });
});

describe("topReasons", () => {
  it("up to three strongest reasons on the signal's side", () => {
    const s = scoreFactors("1h", read({ run: 1, btcStretch: 0.5, calm: -0.2, ethBtc: 1, shake: 0.3 }), v);
    expect(topReasons(s).map((r) => r.key)).toEqual(["run", "btcStretch", "ethBtc"]);
  });
});

describe("versionAt", () => {
  const file: ModelFile = { id: "x", versions: { "1h": [{ ...v, from: 100 }, { ...v, from: 200, bias: 0.01 }] } };
  it("uses the newest weights already known at that moment", () => {
    expect(versionAt("1h", 99, file)).toBeNull();
    expect(versionAt("1h", 150, file)?.bias).toBe(0);
    expect(versionAt("1h", 200, file)?.bias).toBe(0.01);
    expect(versionAt("4h", 200, file)).toBeNull();
  });
});

describe("shipped model", () => {
  it("has ordered, finite weights for every model timeframe and none for 1d", () => {
    for (const tf of MODEL_TFS) {
      const vs = MODEL.versions[tf] ?? [];
      expect(vs.length).toBeGreaterThan(1);
      vs.forEach((x, i) => {
        expect(FACTOR_KEYS.every((k) => Number.isFinite(x.w[k])) && Number.isFinite(x.bias)).toBe(true);
        if (i) expect(x.from).toBeGreaterThan((vs[i - 1] as ModelVersion).from);
      });
    }
    expect(MODEL.versions["1d" as never]).toBeUndefined();
  });
});
