import { describe, expect, it } from "vitest";
import { FACTOR_KEYS, type FactorReading } from "./factors";
import { chance, MODEL, MODEL_TFS, noSignal, scoreSetup, topReasons, versionAt, type ModelFile, type ModelVersion, type TfSignal } from "./signal";

const v: ModelVersion = { from: 0, bias: 0, w: { run: -0.06, btcStretch: -0.06, calm: 0.04, shake: 0.04, ethBtc: -0.02 } };
const model: ModelFile = { id: "m", versions: { "15m": [v], "1h": [v], "4h": [v] } };
const read = (xs: Partial<Record<(typeof FACTOR_KEYS)[number], number>>): FactorReading[] => FACTOR_KEYS.map((key) => ({ key, x: xs[key] ?? 0, value: xs[key] ?? 0 }));
const quick = (xs: Parameters<typeof read>[0], m = model) => scoreSetup("15m", { "15m": read(xs) }, 1, m)?.["15m"] as TfSignal;
const day = (h1: Parameters<typeof read>[0], h4: Parameters<typeof read>[0]) => scoreSetup("day", { "1h": read(h1), "4h": read(h4) }, 1, model);

describe("scoreSetup, 15 minutes", () => {
  it("an oversold coin in a shaken market is a LONG", () => {
    expect(quick({ run: -1, btcStretch: -1, shake: 1 })).toMatchObject({ score: 80, direction: "LONG", strength: 80, other: null }); // 500 × 0.16
  });
  it("an overheated coin is a SHORT", () => {
    expect(quick({ run: 1 })).toMatchObject({ score: -30, direction: "SHORT" });
  });
  it("factors that cancel out keep us out of the market", () => {
    expect(quick({ run: 1, shake: 1 })).toMatchObject({ score: -10, direction: "NEUTRAL" });
  });
  it("reasons add up to the score and point where the factor pushes", () => {
    const s = quick({ run: 0.5, calm: -0.5, ethBtc: 1 });
    expect(Math.round(s.reasons.reduce((a, r) => a + r.points, 0))).toBe(s.score);
    expect(s.reasons.find((r) => r.key === "run")?.points).toBeCloseTo(-15, 10);
    expect(s.reasons.find((r) => r.key === "calm")?.points).toBeCloseTo(-10, 10);
  });
  it("the score stays within ±100", () => {
    expect(quick({ run: -1 }, { id: "m", versions: { "15m": [{ ...v, w: { ...v.w, run: -1 } }] } }).score).toBe(100);
  });
});

describe("scoreSetup, day", () => {
  it("averages 1 hour and 4 hours into one signal shown on both", () => {
    const s = day({ run: -1, btcStretch: -1 }, { run: -1, btcStretch: -0.5 }); // 60 and 45
    expect(s?.["1h"]).toMatchObject({ tf: "1h", score: 53, direction: "LONG" });
    expect(s?.["4h"]).toMatchObject({ tf: "4h", score: 53, direction: "LONG" });
  });
  it("enters only from a 54 % chance", () => {
    expect(day({ run: -1, calm: 0.45 }, { run: -1, calm: 0.45 })?.["1h"]?.direction).toBe("NEUTRAL"); // 39
    expect(day({ run: -1, calm: 0.5 }, { run: -1, calm: 0.5 })?.["1h"]?.direction).toBe("LONG"); // 40
  });
  it("timeframes that disagree keep us out", () => {
    expect(day({ run: -1, btcStretch: -1 }, { run: 1 })?.["1h"]).toMatchObject({ score: 15, direction: "NEUTRAL" });
  });
  it("own reasons and the other timeframe add up to the score", () => {
    const s = day({ run: -1, btcStretch: -1 }, { run: 1 })?.["1h"] as TfSignal;
    expect(s.reasons.find((r) => r.key === "run")?.points).toBeCloseTo(15, 10);
    expect(s.other).toEqual({ tf: "4h", points: -15 });
    expect(s.reasons.reduce((a, r) => a + r.points, 0) + (s.other?.points ?? 0)).toBeCloseTo(s.score, 10);
  });
  it("no signal while one of the timeframes is missing or has no weights yet", () => {
    expect(scoreSetup("day", { "1h": read({}) }, 1, model)).toBeNull();
    expect(scoreSetup("day", { "1h": read({}), "4h": read({}) }, -1, model)).toBeNull();
  });
});

describe("chance", () => {
  it("probability of the signalled direction, in %", () => {
    expect(chance(quick({ run: 1 }))).toBe(53);
    expect(chance(quick({ run: -1 }))).toBe(53);
  });
  it("out of position: chance of growth, never rounded up to the entry level", () => {
    expect(chance(quick({ run: 1, shake: 1 }))).toBe(49);
    expect(chance({ ...noSignal("1h"), score: 39 })).toBe(53);
    expect(chance({ ...noSignal("1h"), score: -39 })).toBe(47);
  });
});

describe("noSignal", () => {
  it("is out of position with nothing behind it", () => {
    expect(noSignal("1d")).toEqual({ tf: "1d", score: 0, direction: "NEUTRAL", strength: 0, reasons: [], other: null });
  });
});

describe("topReasons", () => {
  it("up to three strongest reasons on the signal's side", () => {
    expect(topReasons(quick({ run: 1, btcStretch: 0.5, calm: -0.2, ethBtc: 1, shake: 0.3 })).map((r) => r.key)).toEqual(["run", "btcStretch", "ethBtc"]);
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
