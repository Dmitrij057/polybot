import { buildDataset, type Sample } from "../dataset.js";
import type { LayerLoadResult } from "../ext/layers.js";
import type { HorizonSpec } from "../horizons.js";
import { predict } from "../logistic.js";
import type { Decision } from "../model-file.js";
import { TF_MS, type Bar } from "../series.js";
import { climatologyOf, trainPredictor } from "../walkforward.js";
import { META_METHODS, fitMeta, hedgeWeights, mix, type MetaMethod, type MetaRow } from "./meta.js";
import { DETECTORS, REGIME_TITLES, chooseK, fitDetector, trendName, volTags, type Detector, type DetectorId, type Labelling, type StateInfo, type TrendName, type VolTag } from "./regime-detect.js";
import { regimeRow, regimeSeries, type RegimeSeries } from "./regime-features.js";
import { SPECIALISTS, fitRangeModel, matrixContext, predictRange, specialistMatrix, type SpecialistId, type SpecialistMatrix } from "./specialists.js";

/**
 * Walk-forward pipeline of the regime / ensemble experiment for one asset × horizon.
 *
 * Samples are the production samples (same labels, same training window). The
 * first 40 % are the initial training history; the remaining 60 % are cut into six
 * consecutive blocks with identical calendar boundaries for every model:
 *
 *   block 1      level-1 out-of-sample predictions only (first meta-training data)
 *   blocks 2–4   development: every model and meta-model is evaluated here
 *   blocks 5–6   holdout: computed only by the `holdout` command, after the
 *                acceptance rules and the primary candidate were fixed in
 *                docs/crypto-forecast/ensemble-prereg.json
 *
 * Level-1 models for block b are trained on samples whose outcome window ends at
 * least one extra horizon (the embargo) before the block starts: t + 2·h ≤ start.
 * Meta-models for block b are trained on level-1 predictions of blocks 1..b−1 under
 * the same purge + embargo rule. Regime detectors use only bars closed before the
 * block starts (they need no outcomes).
 */

export const BLOCKS = 6;
const TREND_ORDER: TrendName[] = ["strong_down", "weak_down", "sideways", "weak_up", "strong_up"];
/** Named regime groups seen by the meta-models: 5 trend classes × (normal | high volatility or stress). */
export const REGIME_GROUPS = 10;
export const groupOf = (s: Pick<StateInfo, "trend" | "tags">): number => TREND_ORDER.indexOf(s.trend) * 2 + (s.tags.includes("high_vol") || s.tags.includes("stress") ? 1 : 0);
export const groupTitle = (g: number): string => `${REGIME_TITLES[TREND_ORDER[Math.floor(g / 2)] as TrendName]}${g % 2 ? ", высокая волатильность" : ""}`;
export const START_SHARE = 0.4;
export const DEV_BLOCKS = [2, 3, 4];
export const HOLDOUT_BLOCKS = [5, 6];
const DAY = 86_400_000;

export interface BlockBound {
  block: number;
  from: number;
  /** Exclusive end. */
  to: number;
  role: "level1" | "dev" | "holdout";
}

export function blockBounds(samples: readonly Sample[]): BlockBound[] {
  const start = Math.floor(samples.length * START_SHARE);
  const size = Math.ceil((samples.length - start) / BLOCKS);
  const out: BlockBound[] = [];
  for (let b = 0; b < BLOCKS; b++) {
    const first = samples[start + b * size];
    if (!first) break;
    const next = samples[start + (b + 1) * size];
    const block = b + 1;
    out.push({ block, from: first.t, to: next ? next.t : Number.POSITIVE_INFINITY, role: block === 1 ? "level1" : HOLDOUT_BLOCKS.includes(block) ? "holdout" : "dev" });
  }
  return out;
}

/** Training rows for a block that starts at `from`: outcome known + embargo of one horizon. */
export const embargoed = <T extends { t: number }>(rows: readonly T[], from: number, horizonMs: number): T[] => rows.filter((r) => r.t + 2 * horizonMs <= from);

export const MEMBER_SETS = {
  /** Specialised models only. */
  spec: [...SPECIALISTS] as string[],
  /** Specialised models + the production-type base model. */
  all: [...SPECIALISTS, "base"] as string[],
};
export type MemberSet = keyof typeof MEMBER_SETS;

export const ensembleId = (method: MetaMethod, set: MemberSet) => `ens_${method}_${set}`;

export interface PairInput {
  asset: string;
  spec: HorizonSpec;
  bars: Bar[];
  refBars?: Bar[] | undefined;
  peers: Record<string, Bar[]>;
  derivatives?: LayerLoadResult | undefined;
  now: number;
  productionDecision: Decision;
  /** Detector whose posterior feeds the regime model and the regime-aware meta-models. */
  detector: DetectorId;
  /** Last block to compute (4 = development only, 6 = with the holdout). */
  maxBlock: number;
  /** Meta-models to run (default: all). */
  methods?: readonly MetaMethod[];
}

export interface RowInfo {
  t: number;
  y: number;
  r: number;
  sigmaH: number;
  price: number;
  block: number;
  /** Chosen detector: state, confidence, posterior. */
  state: number;
  conf: number;
  /** Named regime from the regime inputs at the origin (rules vocabulary, for reporting). */
  trend: TrendName | null;
  tags: VolTag[];
}

export interface DetectorBlock {
  block: number;
  k: number;
  states: Detector["states"];
  bic: number | null;
  /** Labels of the block rows by this block's fit and by the previous block's fit (refit stability). */
  labels: Int16Array;
  prevLabels: Int16Array | null;
  conf: Float64Array;
  /** Regime-conditional climatology prediction (n × 3) and its training-window counterpart. */
  pRegime: Float64Array;
  /** Mean log(z² + 0.01) per state on the training rows, and globally (for the volatility informativeness). */
  volByState: Float64Array;
  volGlobal: number;
}

export interface PairRun {
  asset: string;
  spec: HorizonSpec;
  samples: number;
  period: { from: number; to: number };
  bounds: BlockBound[];
  productionDecision: Decision;
  detector: DetectorId;
  /** Rows of blocks 1..maxBlock in time order (block 1 rows are level-1 only). */
  rows: RowInfo[];
  /** Candidate predictions (n × 3), NaN where not available (meta-models: block 1). */
  preds: Map<string, Float64Array>;
  /** Class means of the vol-standardised return per row's training window (for the expected return). */
  classMeanZ: Float64Array;
  /** 80 % ranges (log-return units): production (empirical quantiles) and the volatility model. */
  rangeBase: Float64Array;
  rangeVol: Float64Array;
  /** Per-specialist inputs (for the report). */
  matrices: Array<Omit<SpecialistMatrix, "x">>;
  /** Level-1 fits per block. */
  fits: Array<{ block: number; trainN: number; testN: number; lambda: Record<string, number | null>; missing: Record<string, number> }>;
  /** Meta weights per block and method (pool methods), members in MEMBER_SETS order. */
  metaWeights: Array<{ block: number; id: string; weights: number[] }>;
  /** Regime detector diagnostics per detector and block. */
  detectors: Record<DetectorId, DetectorBlock[]>;
  /** Members of each set (in weight order). */
  memberSets: typeof MEMBER_SETS;
  /** Regime inputs at the last row's origin (for the example view). */
  lastInputs: { trend: number; volLvl: number; volChg: number; drawdown: number } | null;
}

function regimeClimatology(train: readonly Sample[], lab: Labelling, k: number, prior: [number, number, number], strength = 100): Float64Array {
  const counts = new Float64Array(k * 3);
  for (const s of train) {
    const i = s.i as number;
    for (let c = 0; c < k; c++) {
      const p = lab.post[i * k + c] as number;
      if (Number.isFinite(p)) counts[c * 3 + s.y] = (counts[c * 3 + s.y] as number) + p;
    }
  }
  const out = new Float64Array(k * 3);
  for (let c = 0; c < k; c++) {
    const n = (counts[c * 3] as number) + (counts[c * 3 + 1] as number) + (counts[c * 3 + 2] as number);
    for (let y = 0; y < 3; y++) out[c * 3 + y] = ((counts[c * 3 + y] as number) + strength * (prior[y] as number)) / (n + strength);
  }
  return out;
}

function regimePredict(table: Float64Array, lab: Labelling, k: number, i: number, fallback: readonly number[]): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  let tot = 0;
  for (let c = 0; c < k; c++) {
    const p = lab.post[i * k + c] as number;
    if (!Number.isFinite(p)) continue;
    tot += p;
    for (let y = 0; y < 3; y++) out[y] = (out[y] as number) + p * (table[c * 3 + y] as number);
  }
  if (tot <= 0) return [fallback[0] as number, fallback[1] as number, fallback[2] as number];
  return [out[0] / tot, out[1] / tot, out[2] / tot];
}

const LOGV = (z: number) => Math.log(z * z + 0.01);

export function runPair(input: PairInput): PairRun {
  const { spec, asset, now } = input;
  const h = spec.ms;
  const tfMs = TF_MS[spec.bar];
  const { ids, samples: all } = buildDataset({ spec, bars: input.bars, refBars: input.refBars });
  const samples = all.filter((s) => s.t >= now - spec.trainDays * DAY);
  const bounds = blockBounds(samples);
  const regime: RegimeSeries = regimeSeries(input.bars, tfMs);
  const mctx = matrixContext(spec, asset, input.bars, ids, regime, input.peers, input.derivatives);
  const logistic = SPECIALISTS.filter((s) => s !== "regime");
  const mats = new Map<SpecialistId, SpecialistMatrix>();
  for (const id of logistic) mats.set(id, specialistMatrix(id, mctx, samples));

  const blocks = bounds.filter((b) => b.block <= input.maxBlock);
  const rowsIdx: number[] = [];
  const blockOf = new Int8Array(samples.length);
  for (const b of blocks)
    samples.forEach((s, k) => {
      if (s.t >= b.from && s.t < b.to) {
        rowsIdx.push(k);
        blockOf[k] = b.block;
      }
    });
  const n = rowsIdx.length;
  const pos = new Map<number, number>();
  rowsIdx.forEach((k, j) => pos.set(k, j));
  const preds = new Map<string, Float64Array>();
  const slot = (id: string) => {
    let a = preds.get(id);
    if (!a) {
      a = new Float64Array(n * 3).fill(Number.NaN);
      preds.set(id, a);
    }
    return a;
  };
  const put = (id: string, j: number, p: ArrayLike<number>) => slot(id).set([p[0] as number, p[1] as number, p[2] as number], j * 3);
  const classMeanZ = new Float64Array(n * 3).fill(Number.NaN);
  const rangeBase = new Float64Array(n * 3).fill(Number.NaN);
  const rangeVol = new Float64Array(n * 3).fill(Number.NaN);
  const rowState = new Int16Array(n).fill(-1);
  const rowConf = new Float64Array(n).fill(Number.NaN);
  const detectors = Object.fromEntries(DETECTORS.map((d) => [d, [] as DetectorBlock[]])) as unknown as Record<DetectorId, DetectorBlock[]>;
  const regimePost: Float64Array[] = new Array(n);
  const fits: PairRun["fits"] = [];
  const prevFit: Partial<Record<DetectorId, Detector>> = {};

  for (const b of blocks) {
    const testK = rowsIdx.filter((k) => blockOf[k] === b.block);
    const train = embargoed(samples, b.from, h);
    const clim = climatologyOf(train);
    const lambda: Record<string, number | null> = {};
    const missing: Record<string, number> = {};
    // Class means of z = r / σ_H (expected return of a probability forecast).
    const cm = [0, 0, 0];
    const cn = [0, 0, 0];
    for (const s of train) {
      cm[s.y] = (cm[s.y] as number) + s.r / s.sigmaH;
      cn[s.y] = (cn[s.y] as number) + 1;
    }
    for (const k of testK) {
      const j = pos.get(k) as number;
      for (let c = 0; c < 3; c++) classMeanZ[j * 3 + c] = (cm[c] as number) / Math.max(cn[c] as number, 1);
    }
    // Production-type base model and climatology.
    const base = trainPredictor(train, h);
    lambda.base = base.model?.lambda ?? null;
    for (const k of testK) {
      const s = samples[k] as Sample;
      const j = pos.get(k) as number;
      put("clim", j, clim);
      put("base", j, base.model ? predict(base.model, s.x) : clim);
      rangeBase.set([base.zq[0] * s.sigmaH, base.zq[1] * s.sigmaH, base.zq[2] * s.sigmaH], j * 3);
    }
    // Logistic specialists (rows with missing inputs fall back to the climatology of the window).
    for (const id of logistic) {
      const mat = mats.get(id) as SpecialistMatrix;
      const rows: Sample[] = [];
      for (const s of train) {
        const x = mat.x[idxOf(samples, s)];
        if (x) rows.push({ ...s, x });
      }
      const pr = rows.length >= 600 ? trainPredictor(rows, h) : null;
      lambda[id] = pr?.model?.lambda ?? null;
      let miss = 0;
      for (const k of testK) {
        const x = mat.x[k];
        const j = pos.get(k) as number;
        if (pr?.model && x) put(id, j, predict(pr.model, x));
        else {
          put(id, j, pr?.climatology ?? clim);
          miss++;
        }
      }
      missing[id] = miss;
      if (id === "volatility" && rows.length >= 600) {
        const rm = fitRangeModel(
          rows.map((r) => r.x),
          rows.map((r) => r.r / r.sigmaH),
        );
        if (rm)
          for (const k of testK) {
            const x = mat.x[k];
            const s = samples[k] as Sample;
            const j = pos.get(k) as number;
            const rg = x ? predictRange(rm, x, s.sigmaH) : [base.zq[0] * s.sigmaH, base.zq[1] * s.sigmaH, base.zq[2] * s.sigmaH];
            rangeVol.set(rg, j * 3);
          }
      }
    }
    // Regime detectors: fit on bars closed before the block, label causally.
    // Fallback when the detector cannot be fitted yet (short history): the regime model equals the climatology.
    for (const k of testK) put("regime", pos.get(k) as number, clim);
    const endBar = firstBarClosingAfter(input.bars, tfMs, b.from);
    const kChosen = chooseK(regime, endBar).k;
    for (const d of DETECTORS) {
      const det = fitDetector(d, regime, { endExclusive: endBar, k: kChosen });
      if (!det) continue;
      const lab = det.label(regime);
      const table = regimeClimatology(train, lab, det.k, clim);
      const pReg = new Float64Array(testK.length * 3);
      const labels = new Int16Array(testK.length);
      const conf = new Float64Array(testK.length);
      testK.forEach((k, q) => {
        const i = (samples[k] as Sample).i as number;
        pReg.set(regimePredict(table, lab, det.k, i, clim), q * 3);
        labels[q] = lab.state[i] as number;
        conf[q] = lab.conf[i] as number;
      });
      let prevLabels: Int16Array | null = null;
      const prev = prevFit[d];
      if (prev && prev.k === det.k) {
        const pl = prev.label(regime);
        prevLabels = Int16Array.from(testK, (k) => pl.state[(samples[k] as Sample).i as number] as number);
      }
      // Volatility informativeness: mean log z² per state on the training rows.
      const vs = new Float64Array(det.k);
      const vn = new Float64Array(det.k);
      let vg = 0;
      for (const s of train) {
        const st = lab.state[s.i as number] as number;
        const v = LOGV(s.r / s.sigmaH);
        vg += v;
        if (st >= 0) {
          vs[st] = (vs[st] as number) + v;
          vn[st] = (vn[st] as number) + 1;
        }
      }
      vg /= Math.max(train.length, 1);
      for (let c = 0; c < det.k; c++) vs[c] = (vn[c] as number) > 30 ? (vs[c] as number) / (vn[c] as number) : vg;
      detectors[d].push({ block: b.block, k: det.k, states: det.states, bic: det.bic, labels, prevLabels, conf, pRegime: pReg, volByState: vs, volGlobal: vg });
      prevFit[d] = det;
      if (d === input.detector) {
        testK.forEach((k, q) => {
          const j = pos.get(k) as number;
          const i = (samples[k] as Sample).i as number;
          put("regime", j, Array.from(pReg.subarray(q * 3, q * 3 + 3)));
          // State indices of different refits do not correspond: the meta-models see the posterior
          // over *named* groups (trend class × high volatility), which is comparable across blocks.
          const g = new Float64Array(REGIME_GROUPS).fill(0);
          let tot = 0;
          for (let c = 0; c < det.k; c++) {
            const p = lab.post[i * det.k + c] as number;
            if (!Number.isFinite(p)) continue;
            g[groupOf(det.states[c] as StateInfo)] = (g[groupOf(det.states[c] as StateInfo)] as number) + p;
            tot += p;
          }
          if (tot <= 0) g.fill(1 / REGIME_GROUPS);
          let best = 0;
          for (let c = 1; c < REGIME_GROUPS; c++) if ((g[c] as number) > (g[best] as number)) best = c;
          rowState[j] = tot > 0 ? best : -1;
          rowConf[j] = conf[q] as number;
          regimePost[j] = g;
        });
      }
    }
    fits.push({ block: b.block, trainN: train.length, testN: testK.length, lambda, missing });
  }

  // Rows (time order).
  const rows: RowInfo[] = rowsIdx.map((k, j) => {
    const s = samples[k] as Sample;
    const rr = regimeRow(regime, s.i as number);
    return {
      t: s.t,
      y: s.y,
      r: s.r,
      sigmaH: s.sigmaH,
      price: s.price,
      block: blockOf[k] as number,
      state: rowState[j] as number,
      conf: rowConf[j] as number,
      trend: rr ? trendName(rr[0] as number, rr[2] as number) : null,
      tags: rr ? volTags(rr[3] as number, rr[4] as number, rr[5] as number) : [],
    };
  });

  // Level 2.
  const metaWeights: PairRun["metaWeights"] = [];
  const methods = input.methods ?? META_METHODS;
  for (const set of Object.keys(MEMBER_SETS) as MemberSet[]) {
    const members = MEMBER_SETS[set];
    const m = members.length;
    const metaRows: MetaRow[] = rows.map((r, j) => {
      const p = new Float64Array(m * 3);
      members.forEach((id, q) => p.set((preds.get(id) as Float64Array).subarray(j * 3, j * 3 + 3), q * 3));
      return { t: r.t, y: r.y, p, post: regimePost[j] ?? new Float64Array(REGIME_GROUPS).fill(1 / REGIME_GROUPS) };
    });
    for (const b of blocks) {
      if (b.block < 2) continue;
      const tr = embargoed(
        metaRows.filter((_, j) => (rows[j] as RowInfo).block < b.block),
        b.from,
        h,
      );
      for (const method of methods) {
        if (method === "hedge") continue;
        const fm = fitMeta(method, tr, { members: m, horizonMs: h });
        const id = ensembleId(method, set);
        rows.forEach((r, j) => {
          if (r.block !== b.block) return;
          put(id, j, fm ? fm.predict(metaRows[j] as MetaRow) : (preds.get("clim") as Float64Array).subarray(j * 3, j * 3 + 3));
        });
        if (fm?.weights) metaWeights.push({ block: b.block, id, weights: Array.from(fm.weights) });
      }
    }
    if (methods.includes("hedge")) {
      const halfLife = Math.max(30 * DAY, 200 * tfMs);
      const W = hedgeWeights(metaRows, m, h, halfLife);
      const id = ensembleId("hedge", set);
      const acc = new Map<number, { w: Float64Array; n: number }>();
      rows.forEach((r, j) => {
        if (r.block < 2) return;
        const w = W[j] as Float64Array;
        put(id, j, mix((metaRows[j] as MetaRow).p, w, m));
        const a = acc.get(r.block) ?? { w: new Float64Array(m), n: 0 };
        for (let q = 0; q < m; q++) a.w[q] = (a.w[q] as number) + (w[q] as number);
        a.n++;
        acc.set(r.block, a);
      });
      for (const [block, a] of acc) metaWeights.push({ block, id, weights: Array.from(a.w, (v) => v / a.n) });
    }
  }

  return {
    asset,
    spec,
    samples: samples.length,
    period: { from: samples[0]?.t ?? 0, to: samples[samples.length - 1]?.t ?? 0 },
    bounds,
    productionDecision: input.productionDecision,
    detector: input.detector,
    rows,
    preds,
    classMeanZ,
    rangeBase,
    rangeVol,
    matrices: [...mats.values()].map(({ x: _x, ...rest }) => rest),
    fits,
    metaWeights,
    detectors,
    memberSets: MEMBER_SETS,
    lastInputs: (() => {
      const k = rowsIdx[rowsIdx.length - 1];
      const rr = k === undefined ? null : regimeRow(regime, (samples[k] as Sample).i as number);
      return rr ? { trend: rr[0] as number, volLvl: rr[3] as number, volChg: rr[4] as number, drawdown: rr[5] as number } : null;
    })(),
  };
}

/** Index of a sample object in the (sorted, unique-t) sample array. */
function idxOf(samples: readonly Sample[], s: Sample): number {
  let lo = 0;
  let hi = samples.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = (samples[mid] as Sample).t;
    if (t === s.t) return mid;
    if (t < s.t) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** First bar index whose close (t + tf) is after `time` — detectors are fitted on bars before it. */
export function firstBarClosingAfter(bars: readonly Bar[], tfMs: number, time: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid] as Bar).t + tfMs <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
