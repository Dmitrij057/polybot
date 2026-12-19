import { blockBootstrapTest, logLoss, summarize, type ImprovementTest, type Probs } from "../metrics.js";
import { simulateTrades, type OosRecord, type TradeSim } from "../walkforward.js";
import { agreementOf, META_METHODS, UNCERTAIN } from "./meta.js";
import { DETECTORS, REGIME_TITLES, type DetectorId, type StateInfo, type TrendName } from "./regime-detect.js";
import { DEV_BLOCKS, HOLDOUT_BLOCKS, MEMBER_SETS, ensembleId, type MemberSet, type PairRun, type RowInfo } from "./pipeline.js";
import { SPECIALISTS } from "./specialists.js";

/**
 * Evaluation of one pair run on a segment (development blocks 2–4 or holdout
 * blocks 5–6). Every comparison is paired on identical rows. Probability quality,
 * direction, ranges and the hypothetical trading result are reported separately.
 */

export type Segment = "dev" | "holdout";
export const SEGMENT_BLOCKS: Record<Segment, number[]> = { dev: DEV_BLOCKS, holdout: HOLDOUT_BLOCKS };

/** Cost scenarios per side (fee, slippage): base = Binance spot taker + small slippage; high = stressed. */
export const COSTS = { base: { fee: 0.0005, slip: 0.0002 }, high: { fee: 0.001, slip: 0.0005 } } as const;

export interface Metrics {
  n: number;
  logLoss: number;
  brier: number;
  ece: number;
  accuracy: number;
  directionalAccuracy: number | null;
  directionalN: number;
  /** ROC-AUC of P(up | moved) for up vs down among outcomes outside the flat band. */
  auc: number | null;
  /** Error of the expected return Σ p_k · E[r | k] (in % of price). */
  maePct: number;
  rmsePct: number;
}

export interface CandidateEval {
  id: string;
  n: number;
  /** Number of non-overlapping outcome windows in the segment. */
  effN: number;
  metrics: Metrics;
  /** Against the production forecast (base model for 5m–4h, climatology for 24h/7d). */
  vsProd: {
    gain: ImprovementTest;
    worseP: number;
    brierGain: number;
    direction: ImprovementTest;
    directionWorseP: number;
    daDiff: number | null;
    eceDiff: number;
    perBlock: Array<{ block: number; n: number; gain: number }>;
    byTrend: Partial<Record<TrendName, { n: number; gain: number; worseP: number }>>;
    byState: Array<{ state: number; n: number; gain: number; worseP: number }>;
  };
  trading: Array<{ cost: keyof typeof COSTS; filter: "all" | "confident"; sim: TradeSim }>;
  /** Uncertain-forecast rule (ensembles only). */
  confident: { share: number; n: number; da: number | null; daProd: number | null; daN: number } | null;
}

export interface RangeEval {
  n: number;
  base: { coverage: number; widthPct: number; scorePct: number };
  vol: { coverage: number; widthPct: number; scorePct: number };
  /** Interval-score improvement of the volatility model (positive = better), block bootstrap. */
  gain: ImprovementTest;
  worseP: number;
}

export interface DetectorEval {
  detector: DetectorId;
  k: number;
  states: Array<StateInfo & { title: string }>;
  n: number;
  /** Average length of a run of the same state (in forecast rows) and switches per 100 rows. */
  avgRun: number;
  switchesPer100: number;
  /** Share of rows with confidence < 0.6 (transitional / unclear). */
  lowConfShare: number;
  /** Mean adjusted Rand index between this block's fit and the previous block's fit on the same rows. */
  refitAri: number | null;
  /** Regime-conditional climatology vs climatology (log loss gain, > 0 = regimes carry outcome information). */
  outcomeGain: ImprovementTest;
  /** Variance of log z² explained by the state (out of sample, 1 − MSE_state / MSE_global). */
  volR2: number;
  byState: Array<{ state: number; n: number; pDown: number; pFlat: number; pUp: number; meanAbsZ: number }>;
}

export interface SegmentEval {
  segment: Segment;
  n: number;
  effN: number;
  production: "base" | "clim";
  candidates: CandidateEval[];
  range: RangeEval | null;
  detectors: DetectorEval[];
}

/* ------------------------------------------------------------------ helpers */

export function rocAuc(scores: readonly number[], positive: readonly boolean[]): number | null {
  const idx = scores.map((_, i) => i).sort((a, b) => (scores[a] as number) - (scores[b] as number));
  let nPos = 0;
  let nNeg = 0;
  for (const p of positive) p ? nPos++ : nNeg++;
  if (nPos === 0 || nNeg === 0) return null;
  // Rank sum with ties averaged.
  let rankSum = 0;
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && scores[idx[j + 1] as number] === scores[idx[i] as number]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (positive[idx[k] as number]) rankSum += avg;
    i = j + 1;
  }
  return (rankSum - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/** Adjusted Rand index between two labelings (negative labels ignored). */
export function adjustedRand(a: ArrayLike<number>, b: ArrayLike<number>): number | null {
  const pairs = new Map<string, number>();
  const ca = new Map<number, number>();
  const cb = new Map<number, number>();
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number;
    const y = b[i] as number;
    if (x < 0 || y < 0) continue;
    n++;
    pairs.set(`${x}:${y}`, (pairs.get(`${x}:${y}`) ?? 0) + 1);
    ca.set(x, (ca.get(x) ?? 0) + 1);
    cb.set(y, (cb.get(y) ?? 0) + 1);
  }
  if (n < 2) return null;
  const c2 = (v: number) => (v * (v - 1)) / 2;
  let sij = 0;
  for (const v of pairs.values()) sij += c2(v);
  let sa = 0;
  for (const v of ca.values()) sa += c2(v);
  let sb = 0;
  for (const v of cb.values()) sb += c2(v);
  const expected = (sa * sb) / c2(n);
  const max = (sa + sb) / 2;
  return max === expected ? 1 : (sij - expected) / (max - expected);
}

const probsAt = (a: Float64Array, j: number): Probs => [a[j * 3] as number, a[j * 3 + 1] as number, a[j * 3 + 2] as number];
const dirLoss = (p: Probs, y: number) => {
  const up = (p[2] as number) / Math.max((p[2] as number) + (p[0] as number), 1e-12);
  return -Math.log(Math.max(y === 2 ? up : 1 - up, 1e-12));
};

function metricsOf(run: PairRun, P: Float64Array, J: readonly number[]): Metrics {
  const rows = run.rows;
  const s = summarize(J.map((j) => ({ p: probsAt(P, j), y: (rows[j] as RowInfo).y, r: (rows[j] as RowInfo).r, lo: 0, mid: 0, hi: 0 })));
  const moved = J.filter((j) => (rows[j] as RowInfo).y !== 1);
  const auc = rocAuc(
    moved.map((j) => (P[j * 3 + 2] as number) / Math.max((P[j * 3 + 2] as number) + (P[j * 3] as number), 1e-12)),
    moved.map((j) => (rows[j] as RowInfo).y === 2),
  );
  let ae = 0;
  let se = 0;
  for (const j of J) {
    const r = rows[j] as RowInfo;
    let ez = 0;
    for (let c = 0; c < 3; c++) ez += (P[j * 3 + c] as number) * (run.classMeanZ[j * 3 + c] as number);
    const err = (Math.exp(r.r) - Math.exp(ez * r.sigmaH)) * 100;
    ae += Math.abs(err);
    se += err * err;
  }
  const d = Math.max(J.length, 1);
  return { n: J.length, logLoss: s.logLoss, brier: s.brier, ece: s.ece, accuracy: s.accuracy, directionalAccuracy: s.directionalAccuracy, directionalN: s.directionalN, auc, maePct: ae / d, rmsePct: Math.sqrt(se / d) };
}

function tradeRecords(run: PairRun, P: Float64Array, J: readonly number[]): OosRecord[] {
  return J.map((j) => {
    const r = run.rows[j] as RowInfo;
    return { t: r.t, y: r.y, r: r.r, sigmaH: r.sigmaH, regime: "range", pModel: probsAt(P, j), pBase: probsAt(P, j), lo: 0, mid: 0, hi: 0, fold: r.block };
  });
}

/** Ensemble candidates: id → members set (for the agreement / uncertainty rule). */
export function ensembleSets(): Map<string, MemberSet> {
  const out = new Map<string, MemberSet>();
  for (const set of Object.keys(MEMBER_SETS) as MemberSet[]) for (const m of META_METHODS) out.set(ensembleId(m, set), set);
  return out;
}

export function confidentMask(run: PairRun, id: string, J: readonly number[]): boolean[] | null {
  const set = ensembleSets().get(id);
  if (!set) return null;
  const members = MEMBER_SETS[set];
  const m = members.length;
  const P = run.preds.get(id) as Float64Array;
  const block = (j: number) => (run.rows[j] as RowInfo).block;
  return J.map((j) => {
    const p = new Float64Array(m * 3);
    members.forEach((mid, q) => p.set((run.preds.get(mid) as Float64Array).subarray(j * 3, j * 3 + 3), q * 3));
    // Agreement weighted by the block's meta weights when known, else equal.
    const w = run.metaWeights.find((x) => x.id === id && x.block === block(j))?.weights ?? new Array<number>(m).fill(1 / m);
    const ens = probsAt(P, j);
    const ag = agreementOf(p, w, m, ens);
    const conf = (run.rows[j] as RowInfo).conf;
    return Math.abs((ens[2] as number) - (ens[0] as number)) >= UNCERTAIN.minEdge && ag.agreement >= UNCERTAIN.minAgreement && conf >= UNCERTAIN.minRegimeConf;
  });
}

/* ------------------------------------------------------------------ main */

export function evaluateSegment(run: PairRun, segment: Segment): SegmentEval | null {
  const blocks = SEGMENT_BLOCKS[segment];
  const J = run.rows.map((r, j) => (blocks.includes(r.block) ? j : -1)).filter((j) => j >= 0);
  if (J.length < 30) return null;
  const rows = run.rows;
  const h = run.spec.ms;
  const overlap = Math.max(1, run.spec.steps);
  const block = 2 * overlap;
  const effN = Math.floor(J.length / overlap);
  const production: "base" | "clim" = run.productionDecision === "model" ? "base" : "clim";
  const PP = run.preds.get(production) as Float64Array;
  const prodMetrics = metricsOf(run, PP, J);
  const ids = ["base", "clim", ...SPECIALISTS, ...ensembleSets().keys()].filter((id) => run.preds.has(id));
  const candidates: CandidateEval[] = [];
  for (const id of ids) {
    const P = run.preds.get(id) as Float64Array;
    if (J.some((j) => !Number.isFinite(P[j * 3] as number))) continue;
    const metrics = metricsOf(run, P, J);
    const diffs = J.map((j) => logLoss(probsAt(PP, j), (rows[j] as RowInfo).y) - logLoss(probsAt(P, j), (rows[j] as RowInfo).y));
    const gain = blockBootstrapTest(diffs, block);
    const worse = blockBootstrapTest(
      diffs.map((d) => -d),
      block,
    );
    const moved = J.filter((j) => (rows[j] as RowInfo).y !== 1);
    const dd = moved.map((j) => dirLoss(probsAt(PP, j), (rows[j] as RowInfo).y) - dirLoss(probsAt(P, j), (rows[j] as RowInfo).y));
    const direction = blockBootstrapTest(dd, block);
    const dirWorse = blockBootstrapTest(
      dd.map((d) => -d),
      block,
    );
    const perBlock = blocks
      .map((b) => {
        const k = J.map((j, q) => ((rows[j] as RowInfo).block === b ? q : -1)).filter((q) => q >= 0);
        return { block: b, n: k.length, gain: k.length ? k.reduce((s, q) => s + (diffs[q] as number), 0) / k.length : 0 };
      })
      .filter((x) => x.n > 0);
    const byTrend: CandidateEval["vsProd"]["byTrend"] = {};
    for (const tn of ["strong_up", "weak_up", "sideways", "weak_down", "strong_down"] as TrendName[]) {
      const k = J.map((j, q) => ((rows[j] as RowInfo).trend === tn ? q : -1)).filter((q) => q >= 0);
      if (k.length < 100) continue;
      const sub = k.map((q) => diffs[q] as number);
      byTrend[tn] = { n: k.length, gain: sub.reduce((s, x) => s + x, 0) / k.length, worseP: blockBootstrapTest(sub.map((x) => -x), block, 500).pValue };
    }
    const states = [...new Set(J.map((j) => (rows[j] as RowInfo).state))].filter((s) => s >= 0).sort((a, b) => a - b);
    const byState = states
      .map((st) => {
        const k = J.map((j, q) => ((rows[j] as RowInfo).state === st ? q : -1)).filter((q) => q >= 0);
        const sub = k.map((q) => diffs[q] as number);
        return { state: st, n: k.length, gain: sub.reduce((s, x) => s + x, 0) / Math.max(k.length, 1), worseP: k.length >= 100 ? blockBootstrapTest(sub.map((x) => -x), block, 500).pValue : 1 };
      })
      .filter((x) => x.n >= 100);
    const recs = tradeRecords(run, P, J);
    const mask = confidentMask(run, id, J);
    const trading: CandidateEval["trading"] = [];
    for (const cost of Object.keys(COSTS) as Array<keyof typeof COSTS>) {
      const c = COSTS[cost];
      trading.push({ cost, filter: "all", sim: simulateTrades(recs, h, 0.1, c.fee, c.slip) });
      if (mask) trading.push({ cost, filter: "confident", sim: simulateTrades(recs.filter((_, q) => mask[q]), h, 0.1, c.fee, c.slip) });
    }
    let confident: CandidateEval["confident"] = null;
    if (mask) {
      const K = J.filter((_, q) => mask[q]);
      const da = (Pm: Float64Array) => {
        let hit = 0;
        let nn = 0;
        for (const j of K) {
          const r = rows[j] as RowInfo;
          if (r.y === 1 || Pm[j * 3 + 2] === Pm[j * 3]) continue;
          nn++;
          if (((Pm[j * 3 + 2] as number) > (Pm[j * 3] as number)) === (r.y === 2)) hit++;
        }
        return { da: nn ? hit / nn : null, nn };
      };
      const a = da(P);
      confident = { share: K.length / J.length, n: K.length, da: a.da, daProd: da(PP).da, daN: a.nn };
    }
    candidates.push({
      id,
      n: J.length,
      effN,
      metrics,
      vsProd: {
        gain,
        worseP: worse.pValue,
        brierGain: prodMetrics.brier - metrics.brier,
        direction,
        directionWorseP: dirWorse.pValue,
        daDiff: metrics.directionalAccuracy !== null && prodMetrics.directionalAccuracy !== null ? metrics.directionalAccuracy - prodMetrics.directionalAccuracy : null,
        eceDiff: metrics.ece - prodMetrics.ece,
        perBlock,
        byTrend,
        byState,
      },
      trading,
      confident,
    });
  }
  return { segment, n: J.length, effN, production, candidates, range: rangeEval(run, J, block), detectors: detectorEval(run, segment, block) };
}

/** Interval (Winkler) score of an 80 % interval, in % of price; lower is better. */
const intervalScore = (lo: number, hi: number, r: number) => {
  const a = 0.2;
  const L = Math.exp(lo) * 100;
  const H = Math.exp(hi) * 100;
  const R = Math.exp(r) * 100;
  return H - L + (R < L ? (2 / a) * (L - R) : 0) + (R > H ? (2 / a) * (R - H) : 0);
};

function rangeEval(run: PairRun, J: readonly number[], block: number): RangeEval | null {
  const K = J.filter((j) => Number.isFinite(run.rangeVol[j * 3] as number) && Number.isFinite(run.rangeBase[j * 3] as number));
  if (K.length < 30) return null;
  const stat = (R: Float64Array) => {
    let cov = 0;
    let w = 0;
    let sc = 0;
    const per: number[] = [];
    for (const j of K) {
      const r = (run.rows[j] as RowInfo).r;
      const lo = R[j * 3] as number;
      const hi = R[j * 3 + 2] as number;
      if (r >= lo && r <= hi) cov++;
      w += (Math.exp(hi) - Math.exp(lo)) * 100;
      const s = intervalScore(lo, hi, r);
      sc += s;
      per.push(s);
    }
    return { coverage: cov / K.length, widthPct: w / K.length, scorePct: sc / K.length, per };
  };
  const b = stat(run.rangeBase);
  const v = stat(run.rangeVol);
  const diffs = b.per.map((x, q) => x - (v.per[q] as number));
  return {
    n: K.length,
    base: { coverage: b.coverage, widthPct: b.widthPct, scorePct: b.scorePct },
    vol: { coverage: v.coverage, widthPct: v.widthPct, scorePct: v.scorePct },
    gain: blockBootstrapTest(diffs, block),
    worseP: blockBootstrapTest(
      diffs.map((d) => -d),
      block,
    ).pValue,
  };
}

function detectorEval(run: PairRun, segment: Segment, block: number): DetectorEval[] {
  const blocks = SEGMENT_BLOCKS[segment];
  const out: DetectorEval[] = [];
  const climP = run.preds.get("clim") as Float64Array;
  for (const d of DETECTORS) {
    const fits = run.detectors[d].filter((f) => blocks.includes(f.block));
    if (fits.length === 0) continue;
    const labels: number[] = [];
    const conf: number[] = [];
    const diffs: number[] = [];
    let mseS = 0;
    let mseG = 0;
    const aris: number[] = [];
    const per = new Map<number, { n: number; y: [number, number, number]; az: number }>();
    for (const f of fits) {
      const J = run.rows.map((r, j) => (r.block === f.block ? j : -1)).filter((j) => j >= 0);
      J.forEach((j, q) => {
        const r = run.rows[j] as RowInfo;
        const st = f.labels[q] as number;
        labels.push(st);
        conf.push(f.conf[q] as number);
        const pr: Probs = [f.pRegime[q * 3] as number, f.pRegime[q * 3 + 1] as number, f.pRegime[q * 3 + 2] as number];
        diffs.push(logLoss(probsAt(climP, j), r.y) - logLoss(pr, r.y));
        const v = Math.log((r.r / r.sigmaH) ** 2 + 0.01);
        mseS += (v - (st >= 0 ? (f.volByState[st] as number) : f.volGlobal)) ** 2;
        mseG += (v - f.volGlobal) ** 2;
        if (st >= 0) {
          const e = per.get(st) ?? { n: 0, y: [0, 0, 0] as [number, number, number], az: 0 };
          e.n++;
          e.y[r.y as 0 | 1 | 2]++;
          e.az += Math.abs(r.r / r.sigmaH);
          per.set(st, e);
        }
      });
      if (f.prevLabels) {
        const a = adjustedRand(f.labels, f.prevLabels);
        if (a !== null) aris.push(a);
      }
    }
    let switches = 0;
    for (let i = 1; i < labels.length; i++) if (labels[i] !== labels[i - 1]) switches++;
    const last = fits[fits.length - 1] as (typeof fits)[number];
    out.push({
      detector: d,
      k: last.k,
      states: last.states.map((s) => ({ ...s, title: [REGIME_TITLES[s.trend], ...s.tags.map((t) => REGIME_TITLES[t].toLowerCase())].join(", ") })),
      n: labels.length,
      avgRun: labels.length / (switches + 1),
      switchesPer100: (100 * switches) / Math.max(labels.length - 1, 1),
      lowConfShare: conf.filter((c) => !(c >= 0.6)).length / Math.max(conf.length, 1),
      refitAri: aris.length ? aris.reduce((s, x) => s + x, 0) / aris.length : null,
      outcomeGain: blockBootstrapTest(diffs, block),
      volR2: mseG > 0 ? 1 - mseS / mseG : 0,
      byState: [...per.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([state, e]) => ({ state, n: e.n, pDown: e.y[0] / e.n, pFlat: e.y[1] / e.n, pUp: e.y[2] / e.n, meanAbsZ: e.az / e.n })),
    });
  }
  return out;
}
