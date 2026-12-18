import { describe, expect, it } from "vitest";
import type { HorizonSpec } from "../src/crypto/forecast/horizons.js";
import { rng } from "../src/crypto/forecast/metrics.js";
import { TF_MS, type Bar } from "../src/crypto/forecast/series.js";
import { buildView, type EnsembleView } from "../src/crypto/forecast/ensemble/contract.js";
import { adjustedRand, evaluateSegment, rocAuc } from "../src/crypto/forecast/ensemble/evaluate.js";
import { fitGbm, predictGbm } from "../src/crypto/forecast/ensemble/gbm.js";
import { agreementOf, fitMeta, hedgeWeights, poolWeights, stackFeatures, uncertaintyReasons, type MetaRow } from "../src/crypto/forecast/ensemble/meta.js";
import { blockBounds, embargoed, runPair } from "../src/crypto/forecast/ensemble/pipeline.js";
import { fitDetector, trendName, volTags } from "../src/crypto/forecast/ensemble/regime-detect.js";
import { REGIME_DIM, regimeRow, regimeSeries } from "../src/crypto/forecast/ensemble/regime-features.js";
import { decide, type PairSummary, type Prereg } from "../src/crypto/forecast/ensemble/report.js";

const H = TF_MS["1h"];

/** Random walk with alternating calm / volatile stretches (so regimes exist). */
function regimeWalk(n: number, seed = 3, tf: number = H): Bar[] {
  const rand = rng(seed);
  let c = 100;
  return Array.from({ length: n }, (_, i) => {
    const vol = Math.floor(i / 700) % 2 === 0 ? 0.004 : 0.014;
    const drift = Math.floor(i / 1100) % 3 === 0 ? 0.0008 : Math.floor(i / 1100) % 3 === 1 ? -0.0008 : 0;
    const o = c;
    c = o * Math.exp(drift + (rand() - 0.5) * 2 * vol);
    const v = 100 + rand() * 50;
    return { t: Date.UTC(2023, 0, 1) + i * tf, o, h: Math.max(o, c) * (1 + vol / 4), l: Math.min(o, c) * (1 - vol / 4), c, v, tb: v * rand(), n: 100 + Math.floor(rand() * 50) };
  });
}

const smallSpec: HorizonSpec = { id: "1h", ms: H, bar: "1h", steps: 1, source: "1h", trainDays: 300, maxIssueDelayShare: 0.5 };

describe("regime inputs", () => {
  it("never depend on later bars", () => {
    const bars = regimeWalk(2000);
    const a = regimeSeries(bars, H);
    const changed = bars.map((b, i) => (i > 1500 ? { ...b, c: b.c * 1.5, h: b.h * 1.5, l: b.l * 1.5 } : b));
    const b = regimeSeries(changed, H);
    for (let i = 0; i <= 1500; i++) expect(Array.from(regimeRow(b, i) ?? [])).toEqual(Array.from(regimeRow(a, i) ?? []));
    expect(regimeRow(a, 1200)?.length).toBe(REGIME_DIM);
    expect(regimeRow(a, 10)).toBeNull();
  });

  it("names trend and volatility states by fixed thresholds", () => {
    expect(trendName(2, 0.5)).toBe("strong_up");
    expect(trendName(2, 0.1)).toBe("weak_up");
    expect(trendName(0.1, 0)).toBe("sideways");
    expect(trendName(-2, -0.4)).toBe("strong_down");
    expect(volTags(0.5, 0.4, -3)).toEqual(["stress", "high_vol", "vol_expansion"]);
    expect(volTags(-0.5, -0.4, 0)).toEqual(["low_vol", "vol_contraction"]);
  });
});

describe("regime detectors", () => {
  const bars = regimeWalk(6000);
  const s = regimeSeries(bars, H);

  for (const method of ["rules", "kmeans", "gmm", "hmm"] as const) {
    it(`${method}: labels are causal and posteriors sum to 1`, () => {
      const det = fitDetector(method, s, { endExclusive: 4000, k: 3 });
      expect(det).not.toBeNull();
      const lab = det!.label(s);
      // Changing bars after index 5000 must not change any label at or before 5000.
      const changed = regimeSeries(
        bars.map((b, i) => (i > 5000 ? { ...b, c: b.c * 0.5, h: b.h * 0.5, l: b.l * 0.5 } : b)),
        H,
      );
      const lab2 = det!.label(changed);
      for (let i = 0; i <= 5000; i++) expect(lab2.state[i]).toBe(lab.state[i]);
      let checked = 0;
      for (let i = 4000; i < 4100; i++) {
        if (lab.state[i]! < 0) continue;
        let tot = 0;
        for (let c = 0; c < det!.k; c++) tot += lab.post[i * det!.k + c]!;
        expect(tot).toBeCloseTo(1, 6);
        checked++;
      }
      expect(checked).toBeGreaterThan(50);
    });
  }

  it("hmm fit uses only bars before the cut-off; past labels ignore later data", () => {
    // Alter every bar after the training cut-off: the fitted detector and every label up to the cut-off must not change.
    const altered = bars.map((b, i) => (i >= 4000 ? { ...b, c: b.c * (1 + 0.3 * Math.sin(i)), h: b.h * 1.4, l: b.l * 0.6 } : b));
    const sa = regimeSeries(altered, H);
    const d1 = fitDetector("hmm", s, { endExclusive: 4000, k: 3 })!;
    const d2 = fitDetector("hmm", sa, { endExclusive: 4000, k: 3 })!;
    expect(d2.states).toEqual(d1.states);
    const l1 = d1.label(s);
    const l2 = d2.label(sa);
    for (let i = 0; i < 4000; i++) {
      expect(l2.state[i]).toBe(l1.state[i]);
      if (l1.state[i]! >= 0) expect(l2.post[i * 3]).toBe(l1.post[i * 3]);
    }
  });

  it("gmm separates calm and volatile stretches", () => {
    const det = fitDetector("gmm", s, { endExclusive: 6000, k: 2 })!;
    const lab = det.label(s);
    // Middle of a calm (i/700 even) vs a volatile stretch.
    const calm = lab.state[700 * 4 + 400];
    const wild = lab.state[700 * 5 + 400];
    expect(calm).not.toBe(wild);
  });
});

describe("evaluation helpers", () => {
  it("ROC-AUC and adjusted Rand index", () => {
    expect(rocAuc([0.1, 0.2, 0.8, 0.9], [false, false, true, true])).toBe(1);
    expect(rocAuc([0.9, 0.8, 0.2, 0.1], [false, false, true, true])).toBe(0);
    expect(rocAuc([0.5, 0.5, 0.5, 0.5], [false, true, false, true])).toBe(0.5);
    expect(adjustedRand([0, 0, 1, 1], [1, 1, 0, 0])).toBe(1);
    expect(Math.abs(adjustedRand([0, 1, 0, 1, 0, 1], [0, 0, 1, 1, 2, 2]) ?? 1)).toBeLessThan(0.4);
  });
});

describe("meta-models", () => {
  const rand = rng(9);
  const rows: MetaRow[] = Array.from({ length: 3000 }, (_, i) => {
    const y = Math.floor(rand() * 3);
    // Member 0 knows the outcome a bit, member 1 is noise.
    const good = [0.25, 0.25, 0.25];
    good[y] = 0.5;
    const p = new Float64Array([...good, 1 / 3, 1 / 3, 1 / 3]);
    return { t: i * H, y, p, post: new Float64Array([i % 2, 1 - (i % 2)]) };
  });

  it("pool weights favour the informative member", () => {
    const w = poolWeights(rows, 2);
    expect(w[0]!).toBeGreaterThan(0.9);
    expect(w[0]! + w[1]!).toBeCloseTo(1, 9);
  });

  it("stacking and regime weights fit and return probabilities", () => {
    for (const m of ["avg", "wpool", "stack_lr", "regime_w"] as const) {
      const fm = fitMeta(m, rows.slice(0, 2000), { members: 2, horizonMs: H })!;
      const p = fm.predict(rows[2500]!);
      expect(p[0] + p[1] + p[2]).toBeCloseTo(1, 6);
    }
    expect(stackFeatures(rows[0]!, 2).length).toBe(2 * 2 + 1 + 2);
  });

  it("online weights use only outcomes resolved before the forecast", () => {
    const horizon = 10 * H;
    const w1 = hedgeWeights(rows, 2, horizon, 100 * H);
    // Changing outcomes that resolve after row 100's time must not change its weights.
    const altered = rows.map((r, i) => (i >= 91 ? { ...r, y: (r.y + 1) % 3 } : r));
    const w2 = hedgeWeights(altered, 2, horizon, 100 * H);
    expect(Array.from(w2[100]!)).toEqual(Array.from(w1[100]!));
    expect(Array.from(w2[200]!)).not.toEqual(Array.from(w1[200]!));
    expect(w1[2000]![0]!).toBeGreaterThan(0.9);
  });

  it("agreement and uncertainty reasons", () => {
    const p = new Float64Array([0.2, 0.3, 0.5, 0.5, 0.3, 0.2]);
    const ag = agreementOf(p, [0.5, 0.5], 2, [0.3, 0.3, 0.4]);
    expect(ag.agreement).toBeCloseTo(0.5, 9);
    expect(uncertaintyReasons([0.35, 0.3, 0.35], ag, 0.4)).toHaveLength(3);
    expect(uncertaintyReasons([0.2, 0.3, 0.5], { agreement: 1, dispersion: 0 }, 0.9)).toHaveLength(0);
  });

  it("gradient boosting learns a threshold rule", () => {
    const r = rng(4);
    const X = Array.from({ length: 4000 }, () => Float64Array.from([r() * 2 - 1, r()]));
    const y = X.map((x) => (x[0]! > 0.3 ? 2 : x[0]! < -0.3 ? 0 : 1));
    const m = fitGbm(X, y);
    expect(predictGbm(m, [0.8, 0.5])[2]).toBeGreaterThan(0.8);
    expect(predictGbm(m, [-0.8, 0.5])[0]).toBeGreaterThan(0.8);
    expect(predictGbm(m, [0, 0.5])[1]).toBeGreaterThan(0.8);
  });
});

describe("pipeline", () => {
  const bars = regimeWalk(9000);
  const now = bars[bars.length - 1]!.t + H;

  it("embargo keeps one extra horizon between training outcomes and the block", () => {
    const rows = [{ t: 0 }, { t: H }, { t: 2 * H }, { t: 3 * H }];
    expect(embargoed(rows, 3 * H, H).map((r) => r.t)).toEqual([0, H]);
  });

  it("development run never computes holdout blocks; meta predictions start at block 2", () => {
    const run = runPair({ asset: "BTC", spec: smallSpec, bars, peers: { BTC: bars }, now, productionDecision: "model", detector: "gmm", maxBlock: 4, methods: ["avg", "wpool", "stack_lr", "hedge"] });
    expect(Math.max(...run.rows.map((r) => r.block))).toBe(4);
    expect(run.bounds).toHaveLength(6);
    const ens = run.preds.get("ens_wpool_all")!;
    run.rows.forEach((r, j) => {
      if (r.block === 1) expect(Number.isNaN(ens[j * 3]!)).toBe(true);
      else expect(ens[j * 3]! + ens[j * 3 + 1]! + ens[j * 3 + 2]!).toBeCloseTo(1, 6);
    });
    for (const id of ["base", "clim", "trend", "momentum", "meanrev", "volatility", "regime", "orderflow"]) {
      const p = run.preds.get(id)!;
      expect(run.rows.every((_, j) => Number.isFinite(p[j * 3]!))).toBe(true);
    }
    // Every level-1 training window ends (with embargo) before its block.
    const b2 = run.bounds.find((b) => b.block === 2)!;
    expect(run.fits.find((f) => f.block === 2)!.trainN).toBeLessThan(run.rows.filter((r) => r.t < b2.from).length + run.samples);
    const dev = evaluateSegment(run, "dev")!;
    expect(dev.candidates.find((c) => c.id === "base")!.vsProd.gain.meanDiff).toBe(0);
    expect(dev.detectors.map((d) => d.detector)).toEqual(["rules", "kmeans", "gmm", "hmm"]);
    expect(evaluateSegment(run, "holdout")).toBeNull();
    expect(blockBounds([]).length).toBe(0);
  }, 300_000);

  it("contract view explains the ensemble forecast", () => {
    const view: EnsembleView = buildView({
      asset: "BTC",
      horizon: "1h",
      origin: now,
      price: 100,
      regime: { method: "hmm", state: 1, confidence: 0.42, trend: "weak_up", tags: ["high_vol"] },
      members: [
        { id: "trend", p: [0.2, 0.3, 0.5], weight: 0.6, accepted: false },
        { id: "meanrev", p: [0.45, 0.3, 0.25], weight: 0.4, accepted: false },
      ],
      ensemble: { method: "ens_wpool_all", p: [0.3, 0.3, 0.4], accepted: false },
      production: { p: [0.33, 0.34, 0.33], basis: "model" },
      factors: [{ id: "rg_trend", title: "Тренд за 64 свечи", value: 1.2, effect: "up" }],
    });
    expect(view.status).toBe("experimental");
    expect(view.regime.title).toContain("Слабый восходящий тренд");
    expect(view.agreement.share).toBeCloseTo(0.6, 9);
    expect(view.uncertainty.uncertain).toBe(true);
    expect(view.uncertainty.reasons.length).toBeGreaterThan(0);
    expect(view.members[0]!.contributionPct).toBeGreaterThan(0);
    expect(view.shownForecast).toBe("production");
  });
});

describe("pre-registered decision rules", () => {
  const pre: Prereg = {
    registeredAt: "2026-12-18",
    note: "test",
    detector: "hmm",
    primary: "ens_x",
    rules: { alpha: 0.05, minN: 500, minEffN: 150, maxEceIncrease: 0.005, maxDaDrop: 0.005, directionWorseAlpha: 0.05, regimeWorseAlpha: 0.01, regimeMinN: 300 },
  };
  const cand = (gain: number, p: number) => ({
    id: "ens_x",
    n: 5000,
    effN: 5000,
    metrics: { n: 5000, logLoss: 1, brier: 0.6, ece: 0.01, accuracy: 0.4, directionalAccuracy: 0.52, directionalN: 3000, auc: 0.52, maePct: 0.3, rmsePct: 0.4 },
    vsProd: {
      gain: { meanDiff: gain, ci90: [0, 0] as [number, number], pValue: p, blockLength: 2, n: 5000 },
      worseP: 1 - p,
      brierGain: gain,
      direction: { meanDiff: 0, ci90: [0, 0] as [number, number], pValue: 0.5, blockLength: 2, n: 3000 },
      directionWorseP: 0.5,
      daDiff: 0,
      eceDiff: 0,
      perBlock: [
        { block: 5, n: 2500, gain },
        { block: 6, n: 2500, gain },
      ],
      byTrend: {},
      byState: [],
    },
    trading: [],
    confident: null,
  });
  const pair = (gain: number, p: number): PairSummary =>
    ({
      asset: "BTC",
      horizon: "1h",
      segments: { dev: { candidates: [cand(gain, p)] }, holdout: { production: "base", candidates: [cand(gain, p)] } },
    }) as unknown as PairSummary;

  it("accepts only significant, stable improvements (Holm across pairs)", () => {
    const d = decide([pair(0.01, 0.001), pair(0.01, 0.04), pair(-0.01, 0.9)], pre);
    expect(d.map((x) => x.accepted)).toEqual([true, false, false]);
    expect(d[1]!.checks.find((c) => c.rule.startsWith("R2"))!.pass).toBe(false);
  });

  it("decisions do not depend on the trading result (reported only)", () => {
    const withTrades = (gain: number, p: number, total: number): PairSummary => {
      const ps = pair(gain, p);
      const c = (ps.segments.holdout!.candidates[0] as unknown as { trading: unknown[] });
      c.trading = [{ cost: "base", filter: "all", sim: { margin: 0.1, trades: 100, hitRate: 0.5, avgNetPct: total / 100, totalNetPct: total, maxDrawdownPct: 1, alwaysLongTotalPct: 0 } }];
      return ps;
    };
    const a = decide([withTrades(0.01, 0.001, 50)], pre);
    const b = decide([withTrades(0.01, 0.001, -50)], pre);
    expect(a[0]!.accepted).toBe(true);
    expect(b[0]!.accepted).toBe(true);
    expect(a[0]!.tradingEdge).toBe(true);
    expect(b[0]!.tradingEdge).toBe(false);
    // p_Holm comes from the bootstrap p-value, not from the normal approximation.
    expect(a[0]!.pHolm).toBeCloseTo(0.001, 9);
  });
});
