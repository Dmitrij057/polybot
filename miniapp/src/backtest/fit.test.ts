import { describe, expect, it } from "vitest";
import { FACTOR_KEYS } from "../live/factors";
import { Ridge, walkForward, type Row } from "./fit";

/** Deterministic pseudo-random numbers. */
function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const make = (n: number, up: (x: number[]) => number, seed = 1): Row[] => {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const x = FACTOR_KEYS.map(() => 2 * r() - 1);
    return { t: i, x, up: r() < up(x) };
  });
};

describe("Ridge", () => {
  it("recovers which factor moves the probability, and by how much", () => {
    const fit = new Ridge(FACTOR_KEYS.length);
    for (const row of make(60_000, (x) => 0.5 - 0.1 * (x[0] as number))) fit.add(row.x, row.up);
    const { w } = fit.solve(0);
    expect(w[0]).toBeCloseTo(-0.2, 1); // dP = w/2
    expect(w.slice(1).every((v) => Math.abs(v) < 0.03)).toBe(true);
  });
  it("shrinks the weights but not the bias", () => {
    const fit = new Ridge(FACTOR_KEYS.length);
    for (const row of make(20_000, (x) => 0.4 - 0.1 * (x[0] as number))) fit.add(row.x, row.up);
    const free = fit.solve(0);
    const shrunk = fit.solve(1);
    expect(Math.abs(shrunk.w[0] as number)).toBeLessThan(Math.abs(free.w[0] as number) / 2);
    expect(shrunk.bias).toBeCloseTo(-0.2, 1);
  });
});

describe("walkForward", () => {
  it("weights valid from a date never see outcomes known only after it", () => {
    const early = make(5000, () => 0.5).map((r) => ({ ...r, up: (r.x[0] as number) > 0 }));
    const late = make(5000, () => 0.5, 2).map((r) => ({ ...r, t: r.t + 5000, up: (r.x[0] as number) < 0 }));
    const horizon = 100;
    const vs = walkForward([...early, ...late], [5000 + horizon, 20_000], horizon, 0.05);
    const expected = walkForward(early, [5000 + horizon], horizon, 0.05);
    expect(vs[0]).toEqual(expected[0]);
    expect(vs[0]?.w.run).toBeGreaterThan(0.5);
    expect(Math.abs(vs[1]?.w.run as number)).toBeLessThan(0.1);
  });
  it("skips dates with too little history", () => {
    expect(walkForward(make(50, () => 0.5), [10, 1000], 0, 0.05)).toEqual([]);
  });
});
