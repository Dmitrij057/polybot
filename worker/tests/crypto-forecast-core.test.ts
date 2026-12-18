import { describe, expect, it } from "vitest";
import { buildDataset, classify, FLAT_K } from "../src/crypto/forecast/dataset.js";
import { barStats, featureIdsFor, featureRow, WARMUP_BARS } from "../src/crypto/forecast/features.js";
import { horizonSpec } from "../src/crypto/forecast/horizons.js";
import { choleskySolve, fitLogistic, predict } from "../src/crypto/forecast/logistic.js";
import { blockBootstrapTest, brier, holm, logLoss, rng, summarize } from "../src/crypto/forecast/metrics.js";
import { aggregateBars, cleanBars, TF_MS, type Bar } from "../src/crypto/forecast/series.js";
import { purged, simulateTrades, walkForward, type OosRecord } from "../src/crypto/forecast/walkforward.js";

const H = TF_MS["1h"];

function randomWalk(n: number, seed = 1, tf: number = H, start = Date.UTC(2024, 0, 1)): Bar[] {
  const rand = rng(seed);
  let c = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = c;
    c = o * Math.exp((rand() - 0.5) * 0.02);
    const v = 100 + rand() * 50;
    return { t: start + i * tf, o, h: Math.max(o, c) * 1.001, l: Math.min(o, c) * 0.999, c, v, tb: v * rand() };
  });
}

describe("series", () => {
  it("aggregates only complete buckets", () => {
    const bars = randomWalk(12, 1, TF_MS["5m"], Date.UTC(2024, 0, 1, 0, 0));
    const missing = bars.filter((_, i) => i !== 4); // second 15m bucket incomplete
    const agg = aggregateBars(missing, TF_MS["5m"], TF_MS["15m"]);
    expect(agg.map((b) => (b.t - Date.UTC(2024, 0, 1)) / TF_MS["15m"])).toEqual([0, 2, 3]);
    const first = agg[0] as Bar;
    expect(first.o).toBe(bars[0]?.o);
    expect(first.c).toBe(bars[2]?.c);
    expect(first.v).toBeCloseTo((bars[0]?.v ?? 0) + (bars[1]?.v ?? 0) + (bars[2]?.v ?? 0));
  });

  it("cleanBars sorts and de-duplicates", () => {
    const b = randomWalk(3);
    expect(cleanBars([b[2] as Bar, b[0] as Bar, b[1] as Bar, b[0] as Bar]).map((x) => x.t)).toEqual(b.map((x) => x.t));
  });
});

describe("features", () => {
  const bars = randomWalk(600);
  const ids = featureIdsFor({ cross: false, intraday: true });

  it("never looks ahead: values at i do not change when later bars change", () => {
    const stats = barStats(bars, H);
    const row = featureRow({ bars, stats, tfMs: H }, 400, ids);
    const altered = bars.map((b, i) => (i > 400 ? { ...b, c: b.c * 3, h: b.h * 3, v: b.v * 9 } : b));
    const row2 = featureRow({ bars: altered, stats: barStats(altered, H), tfMs: H }, 400, ids);
    expect(row).not.toBeNull();
    expect(Array.from(row2 ?? [])).toEqual(Array.from(row ?? []));
  });

  it("is identical for a truncated live window (training/serving parity)", () => {
    const full = featureRow({ bars, stats: barStats(bars, H), tfMs: H }, 599, ids);
    const tail = bars.slice(-350);
    const live = featureRow({ bars: tail, stats: barStats(tail, H), tfMs: H }, tail.length - 1, ids);
    expect(live).not.toBeNull();
    (Array.from(full ?? [])).forEach((v, k) => expect(live?.[k]).toBeCloseTo(v, 3));
  });

  it("returns null during warm-up and after a gap", () => {
    const stats = barStats(bars, H);
    expect(featureRow({ bars, stats, tfMs: H }, WARMUP_BARS - 1, ids)).toBeNull();
    const gapped = bars.filter((_, i) => i !== 450);
    const gs = barStats(gapped, H);
    expect(featureRow({ bars: gapped, stats: gs, tfMs: H }, 460, ids)).toBeNull();
  });
});

describe("dataset", () => {
  it("labels with the volatility-scaled flat band", () => {
    expect(classify(FLAT_K + 0.01)).toBe(2);
    expect(classify(-FLAT_K - 0.01)).toBe(0);
    expect(classify(0)).toBe(1);
  });

  it("outcome is the close `steps` bars ahead and origins are bar closes", () => {
    const bars = randomWalk(400);
    const spec = horizonSpec("1h");
    const { samples } = buildDataset({ spec, bars });
    const s = samples[10];
    expect(s).toBeDefined();
    const i = bars.findIndex((b) => b.t + H === s?.t);
    expect(s?.r).toBeCloseTo(Math.log((bars[i + 1] as Bar).c / (bars[i] as Bar).c), 12);
  });
});

describe("logistic regression", () => {
  it("solves linear systems", () => {
    const x = choleskySolve(Float64Array.from([4, 2, 2, 3]), Float64Array.from([2, 1]), 2);
    expect(x[0]).toBeCloseTo(0.5);
    expect(x[1]).toBeCloseTo(0);
  });

  it("recovers a planted signal and stays near the prior on noise", () => {
    const rand = rng(3);
    const xs: Float64Array[] = [];
    const ys: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const a = rand() * 4 - 2;
      const noise = rand() * 4 - 2;
      xs.push(Float64Array.from([a, noise]));
      // P(up) rises with a, P(down) falls.
      const l = [-1.5 * a, 0, 1.5 * a];
      const e = l.map(Math.exp);
      const s = e.reduce((p, q) => p + q, 0);
      const u = rand() * s;
      ys.push(u < (e[0] as number) ? 0 : u < (e[0] as number) + (e[1] as number) ? 1 : 2);
    }
    const m = fitLogistic(xs, Uint8Array.from(ys), 1e-4);
    const pHigh = predict(m, [1.8, 0]);
    const pLow = predict(m, [-1.8, 0]);
    expect(pHigh[2]).toBeGreaterThan(0.6);
    expect(pLow[0]).toBeGreaterThan(0.6);
    // The pure-noise feature gets a small weight (standardised units).
    expect(Math.abs(m.w[1][2] as number)).toBeLessThan(0.15);
  });
});

describe("metrics", () => {
  it("log loss and Brier", () => {
    expect(logLoss([0.2, 0.3, 0.5], 2)).toBeCloseTo(-Math.log(0.5));
    expect(brier([0, 0, 1], 2)).toBe(0);
    expect(brier([1, 0, 0], 2)).toBe(2);
  });

  it("summary: directional accuracy ignores flat outcomes, coverage counts the range", () => {
    const s = summarize([
      { p: [0.2, 0.3, 0.5], y: 2, r: 0.01, lo: -0.02, mid: 0, hi: 0.02 },
      { p: [0.5, 0.3, 0.2], y: 2, r: 0.03, lo: -0.02, mid: 0, hi: 0.02 },
      { p: [0.3, 0.4, 0.3], y: 1, r: 0, lo: -0.02, mid: 0, hi: 0.02 },
    ]);
    expect(s.directionalN).toBe(2);
    expect(s.directionalAccuracy).toBe(0.5);
    expect(s.rangeCoverage).toBeCloseTo(2 / 3);
  });

  it("bootstrap: clear improvement is significant, noise is not", () => {
    const rand = rng(5);
    const good = Array.from({ length: 2000 }, () => 0.02 + (rand() - 0.5) * 0.2);
    const noise = Array.from({ length: 2000 }, () => (rand() - 0.5) * 0.2);
    expect(blockBootstrapTest(good, 5).pValue).toBeLessThan(0.01);
    expect(blockBootstrapTest(noise, 5).pValue).toBeGreaterThan(0.05);
  });

  it("holm correction", () => {
    expect(holm([0.001, 0.03, 0.04], 0.05)).toEqual([true, false, false]);
    expect(holm([0.001, 0.01, 0.02], 0.05)).toEqual([true, true, true]);
  });
});

describe("walk-forward", () => {
  it("trains each fold only on outcomes known before the fold starts", () => {
    const bars = randomWalk(3000, 9);
    const spec = horizonSpec("4h"); // 4h bars aggregated from 1h
    const agg = aggregateBars(bars, H, TF_MS["4h"]);
    const { samples } = buildDataset({ spec, bars: agg });
    const wf = walkForward(samples, spec.ms, 3);
    for (const f of wf.folds) expect(f.trainTo + spec.ms).toBeLessThanOrEqual(f.testFrom);
    expect(purged(samples, samples[100]?.t ?? 0, spec.ms).every((s) => s.t + spec.ms <= (samples[100]?.t ?? 0))).toBe(true);
  });

  it("finds no significant edge on a random walk", async () => {
    const { evaluate } = await import("../src/crypto/forecast/walkforward.js");
    const bars = randomWalk(6000, 11);
    const spec = horizonSpec("1h");
    const { samples } = buildDataset({ spec, bars });
    const wf = walkForward(samples, spec.ms, 3);
    const ev = evaluate(wf.records, spec.ms, H);
    expect(ev.logLossTest.pValue).toBeGreaterThan(0.01);
    expect(ev.directionTest.pValue).toBeGreaterThan(0.01);
  });

  it("trade simulation: one position at a time, costs applied", () => {
    const rec = (t: number, r: number, up: number): OosRecord => ({ t, y: r > 0 ? 2 : 0, r, sigmaH: 0.01, regime: "range", pModel: [1 - up - 0.1, 0.1, up], pBase: [0.33, 0.34, 0.33], lo: 0, mid: 0, hi: 0, fold: 1 });
    const sim = simulateTrades([rec(0, 0.01, 0.8), rec(H / 2, -0.05, 0.8), rec(H, -0.01, 0.1)], H, 0.1);
    expect(sim.trades).toBe(2);
    expect(sim.hitRate).toBe(1);
    expect(sim.totalNetPct).toBeCloseTo(((Math.exp(0.01) - 1) + -(Math.exp(-0.01) - 1) - 2 * 0.0014) * 100, 6);
  });
});
