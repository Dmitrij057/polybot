import { buildDataset, type Sample } from "./dataset.js";
import { EXT_FEATURES, featuresOfLayer, LAYER_IDS, LAYERS, persistenceBlock, type ExtCtx, type ExtFeatureDef, type LayerId, type LayerLoadResult, type PeerBars } from "./ext/layers.js";
import { barStats } from "./features.js";
import type { HorizonSpec } from "./horizons.js";
import { predict } from "./logistic.js";
import { blockBootstrapTest, logLoss, summarize, type ImprovementTest, type Probs } from "./metrics.js";
import type { Decision } from "./model-file.js";
import { REGIMES, type Regime } from "./regime.js";
import { TF_MS, type Bar } from "./series.js";
import { simulateTrades, trainPredictor, type OosRecord, type TradeSim } from "./walkforward.js";

/**
 * Multi-source experiments (A–G). For one asset × horizon:
 *  A  — the current base model (Binance spot features), walk-forward as in production;
 *  B–F — A + one additional layer, trained and tested on the rows where the layer has data;
 *  G  — A + every deployable layer that passed the *validation* folds.
 *
 * The out-of-sample half of the history is cut into five consecutive blocks with the
 * same calendar boundaries for every model. Blocks 1–3 are the validation period
 * (layer selection), blocks 4–5 the test period (final verdict, never used for
 * selection). Every model in a block is trained only on rows whose outcome was known
 * before the block started (purged). Comparisons are paired on identical test rows.
 */

export const FOLDS = 5;
export const VALIDATION_FOLDS = [1, 2, 3];
export const TEST_FOLDS = [4, 5];
const MIN_TRAIN_ROWS = 600;
const MIN_LAYER_ROWS = 1000;
/** Validation screening level for a layer (uncorrected; the test-period verdict is Holm-corrected). */
export const SCREEN_ALPHA = 0.1;
/** |correlation| above which a new feature duplicates an existing one and is dropped. */
export const DEDUP_CORR = 0.9;
const DAY = 86_400_000;

export interface FoldBound {
  fold: number;
  from: number;
  /** Exclusive end (start of the next block). */
  to: number;
  role: "validation" | "test";
}

export function foldBounds(samples: readonly Sample[], folds = FOLDS, testShare = 0.5): FoldBound[] {
  const start = Math.floor(samples.length * (1 - testShare));
  const size = Math.ceil((samples.length - start) / folds);
  const out: FoldBound[] = [];
  for (let f = 0; f < folds; f++) {
    const first = samples[start + f * size];
    if (!first) break;
    const next = samples[start + (f + 1) * size];
    out.push({ fold: f + 1, from: first.t, to: next ? next.t : Number.POSITIVE_INFINITY, role: TEST_FOLDS.includes(f + 1) ? "test" : "validation" });
  }
  return out;
}

interface Row {
  t: number;
  x: Float64Array;
  y: number;
  r: number;
  sigmaH: number;
  regime: Regime;
}

export interface PredRec {
  t: number;
  y: number;
  r: number;
  regime: Regime;
  fold: number;
  p: Probs;
  /** Climatology of the same training window. */
  pBase: Probs;
}

export interface FoldFit {
  fold: number;
  trainN: number;
  testN: number;
  lambda: number | null;
}

export function walkForwardRows(rows: readonly Row[], bounds: readonly FoldBound[], horizonMs: number): { recs: Map<number, PredRec>; fits: FoldFit[] } {
  const recs = new Map<number, PredRec>();
  const fits: FoldFit[] = [];
  for (const b of bounds) {
    const test = rows.filter((r) => r.t >= b.from && r.t < b.to);
    const train = rows.filter((r) => r.t + horizonMs <= b.from) as unknown as Sample[];
    if (test.length === 0 || train.length < MIN_TRAIN_ROWS) {
      fits.push({ fold: b.fold, trainN: train.length, testN: 0, lambda: null });
      continue;
    }
    const pred = trainPredictor(train, horizonMs);
    if (!pred.model) {
      fits.push({ fold: b.fold, trainN: train.length, testN: 0, lambda: null });
      continue;
    }
    for (const s of test) recs.set(s.t, { t: s.t, y: s.y, r: s.r, regime: s.regime, fold: b.fold, p: predict(pred.model, s.x), pBase: pred.climatology });
    fits.push({ fold: b.fold, trainN: train.length, testN: test.length, lambda: pred.model.lambda });
  }
  return { recs, fits };
}

export interface Brief {
  n: number;
  logLoss: number;
  brier: number;
  accuracy: number;
  directionalAccuracy: number | null;
  directionalN: number;
  ece: number;
}

const brief = (items: Array<{ p: Probs; y: number; r: number }>): Brief => {
  const m = summarize(items.map((i) => ({ ...i, lo: 0, mid: 0, hi: 0 })));
  return { n: m.n, logLoss: m.logLoss, brier: m.brier, accuracy: m.accuracy, directionalAccuracy: m.directionalAccuracy, directionalN: m.directionalN, ece: m.ece };
};

export interface Comparison {
  n: number;
  model: Brief;
  ref: Brief;
  /** Log-loss gain (ref − model), moving-block bootstrap; > 0 = model better. */
  gain: ImprovementTest;
  /** One-sided p-value that the model is *worse* than the reference. */
  worseP: number;
  brierGain: number;
  /** Direction-only gain on outcomes outside the flat band. */
  direction: ImprovementTest;
  perFold: Array<{ fold: number; n: number; gain: number }>;
  byRegime: Partial<Record<Regime, { n: number; gain: number }>>;
}

type RefKind = "model" | "climatology";

/** Paired comparison on the rows both prediction sets cover in the given folds. */
export function compare(model: Map<number, PredRec>, ref: Map<number, PredRec>, folds: readonly number[], horizonMs: number, tfMs: number, refKind: RefKind = "model", minBlock = 0): Comparison | null {
  const pm: PredRec[] = [];
  const pr: Probs[] = [];
  for (const [t, m] of model) {
    if (!folds.includes(m.fold)) continue;
    const r = ref.get(t);
    if (!r) continue;
    pm.push(m);
    pr.push(refKind === "model" ? r.p : r.pBase);
  }
  if (pm.length < 30) return null;
  const order = pm.map((_, k) => k).sort((a, b) => (pm[a] as PredRec).t - (pm[b] as PredRec).t);
  const M = order.map((k) => pm[k] as PredRec);
  const R = order.map((k) => pr[k] as Probs);
  const diffs = M.map((m, k) => logLoss(R[k] as Probs, m.y) - logLoss(m.p, m.y));
  const block = Math.max(2 * Math.max(1, Math.round(horizonMs / tfMs)), minBlock);
  const gain = blockBootstrapTest(diffs, block);
  const worse = blockBootstrapTest(
    diffs.map((d) => -d),
    block,
  );
  const dirLoss = (p: Probs, y: number) => {
    const up = (p[2] as number) / Math.max((p[2] as number) + (p[0] as number), 1e-12);
    return -Math.log(Math.max(y === 2 ? up : 1 - up, 1e-12));
  };
  const moved = M.map((m, k) => ({ m, r: R[k] as Probs })).filter((x) => x.m.y !== 1);
  const direction = blockBootstrapTest(
    moved.map((x) => dirLoss(x.r, x.m.y) - dirLoss(x.m.p, x.m.y)),
    block,
  );
  const modelBrief = brief(M.map((m) => ({ p: m.p, y: m.y, r: m.r })));
  const refBrief = brief(M.map((m, k) => ({ p: R[k] as Probs, y: m.y, r: m.r })));
  const perFold = folds
    .map((f) => {
      const idx = M.map((m, k) => (m.fold === f ? k : -1)).filter((k) => k >= 0);
      return { fold: f, n: idx.length, gain: idx.length ? idx.reduce((s, k) => s + (diffs[k] as number), 0) / idx.length : 0 };
    })
    .filter((x) => x.n > 0);
  const byRegime: Comparison["byRegime"] = {};
  for (const g of REGIMES) {
    const idx = M.map((m, k) => (m.regime === g ? k : -1)).filter((k) => k >= 0);
    if (idx.length >= 30) byRegime[g] = { n: idx.length, gain: idx.reduce((s, k) => s + (diffs[k] as number), 0) / idx.length };
  }
  return { n: M.length, model: modelBrief, ref: refBrief, gain, worseP: worse.pValue, brierGain: refBrief.brier - modelBrief.brier, direction, perFold, byRegime };
}

function trading(recs: Map<number, PredRec>, folds: readonly number[], horizonMs: number, use: "p" | "pBase" = "p"): TradeSim[] {
  const rows: OosRecord[] = [...recs.values()]
    .filter((r) => folds.includes(r.fold))
    .sort((a, b) => a.t - b.t)
    .map((r) => ({ t: r.t, y: r.y, r: r.r, sigmaH: 0, regime: r.regime, pModel: use === "p" ? r.p : r.pBase, pBase: r.pBase, lo: 0, mid: 0, hi: 0, fold: r.fold }));
  return [0.1, 0.2].map((m) => simulateTrades(rows, horizonMs, m));
}

function pearson(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let k = 0; k < n; k++) {
    ma += a[k] as number;
    mb += b[k] as number;
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let k = 0; k < n; k++) {
    const x = (a[k] as number) - ma;
    const y = (b[k] as number) - mb;
    sab += x * y;
    saa += x * x;
    sbb += y * y;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

/* ------------------------------------------------------------------ layer matrices */

export interface LayerData {
  layer: LayerId;
  status: "ok" | "unavailable" | "insufficient";
  reason: string | null;
  /** Feature ids kept after the duplicate check. */
  featureIds: string[];
  dropped: Array<{ id: string; reason: string }>;
  /** Rows (within the training window) where every kept feature exists. */
  rowsAvailable: number;
  coverage: { from: number | null; to: number | null };
  sources: string[];
  loadErrors: string[];
  /** Strongest correlation of each kept feature with any base or earlier layer feature. */
  maxCorr: Record<string, { with: string; r: number }>;
  /** Per-sample feature values (null = missing). */
  x: Array<Float64Array | null>;
}

export function buildExtCtx(asset: string, tfMs: number, bars: readonly Bar[], peers: Record<string, readonly Bar[]>, series: ExtCtx["series"]): ExtCtx {
  const closeIndex = new Map<number, number>();
  bars.forEach((b, k) => closeIndex.set(b.t + tfMs, k));
  const peerCtx: Record<string, PeerBars> = {};
  for (const [a, pb] of Object.entries(peers)) {
    if (a === asset) continue;
    const ci = new Map<number, number>();
    pb.forEach((b, k) => ci.set(b.t + tfMs, k));
    peerCtx[a] = { bars: pb, stats: barStats(pb, tfMs), closeIndex: ci };
  }
  return { asset, tfMs, bars, stats: barStats(bars, tfMs), closes: Float64Array.from(bars, (b) => b.c), closeIndex, peers: peerCtx, series };
}

export function extRow(ctx: ExtCtx, i: number, feats: readonly ExtFeatureDef[]): Float64Array | null {
  const out = new Float64Array(feats.length);
  for (let k = 0; k < feats.length; k++) {
    const v = (feats[k] as ExtFeatureDef).compute(ctx, i);
    if (v === null || !Number.isFinite(v)) return null;
    out[k] = v;
  }
  return out;
}

function layerData(layer: LayerId, asset: string, ctx: ExtCtx, samples: readonly Sample[], baseIds: readonly string[], selectionEnd: number, load: LayerLoadResult | undefined): LayerData {
  const empty = (status: LayerData["status"], reason: string): LayerData => ({
    layer,
    status,
    reason,
    featureIds: [],
    dropped: [],
    rowsAvailable: 0,
    coverage: { from: null, to: null },
    sources: load ? [...new Set(Object.values(load.series).map((s) => s.source))] : [],
    loadErrors: load?.errors ?? [],
    maxCorr: {},
    x: [],
  });
  let feats = featuresOfLayer(layer, asset);
  if (feats.length === 0) return empty("unavailable", "нет признаков для этого актива");
  if (layer !== "orderflow" && (!load || Object.keys(load.series).length === 0)) return empty("unavailable", load?.errors.join("; ") || "нет данных");
  // Per-feature availability first: a feature that is (almost) never available would wipe out the layer.
  const perFeature = feats.map((f) => samples.reduce((n, s) => n + (f.compute(ctx, s.i as number) === null ? 0 : 1), 0));
  const dropped: LayerData["dropped"] = [];
  feats = feats.filter((f, k) => {
    if ((perFeature[k] as number) < MIN_LAYER_ROWS) {
      dropped.push({ id: f.id, reason: `доступно только ${perFeature[k]} наблюдений` });
      return false;
    }
    return true;
  });
  if (feats.length === 0) return { ...empty("insufficient", "недостаточно исторических наблюдений"), dropped };
  // Duplicate check on rows before the validation period (no outcome information is used).
  const early = samples.filter((s) => s.t < selectionEnd);
  const rowsE = early.map((s) => extRow(ctx, s.i as number, feats));
  const okIdx = rowsE.map((r, k) => (r ? k : -1)).filter((k) => k >= 0);
  const kept: ExtFeatureDef[] = [];
  const maxCorr: LayerData["maxCorr"] = {};
  if (okIdx.length >= 200) {
    const col = (j: number) => Float64Array.from(okIdx, (k) => (rowsE[k] as Float64Array)[j] as number);
    const baseCol = (j: number) => Float64Array.from(okIdx, (k) => (early[k] as Sample).x[j] as number);
    const keptCols: Float64Array[] = [];
    feats.forEach((f, j) => {
      const c = col(j);
      let best = { with: "", r: 0 };
      baseIds.forEach((bid, bj) => {
        const r = pearson(c, baseCol(bj));
        if (Math.abs(r) > Math.abs(best.r)) best = { with: bid, r };
      });
      keptCols.forEach((kc, kj) => {
        const r = pearson(c, kc);
        if (Math.abs(r) > Math.abs(best.r)) best = { with: (kept[kj] as ExtFeatureDef).id, r };
      });
      const variance = pearson(c, c);
      if (variance === 0) dropped.push({ id: f.id, reason: "постоянное значение" });
      else if (Math.abs(best.r) > DEDUP_CORR) dropped.push({ id: f.id, reason: `дублирует ${best.with} (r = ${best.r.toFixed(2)})` });
      else {
        kept.push(f);
        keptCols.push(c);
        maxCorr[f.id] = { with: best.with, r: best.r };
      }
    });
  } else {
    // Not enough early rows to check: keep everything (reported).
    kept.push(...feats);
  }
  if (kept.length === 0) return { ...empty("insufficient", "все признаки отброшены"), dropped };
  const x = samples.map((s) => extRow(ctx, s.i as number, kept));
  const avail = samples.filter((_, k) => x[k] !== null);
  const status = avail.length >= MIN_LAYER_ROWS ? "ok" : "insufficient";
  return {
    layer,
    status,
    reason: status === "ok" ? null : `доступно только ${avail.length} наблюдений`,
    featureIds: kept.map((f) => f.id),
    dropped,
    rowsAvailable: avail.length,
    coverage: { from: avail[0]?.t ?? null, to: avail[avail.length - 1]?.t ?? null },
    sources: load ? [...new Set(Object.values(load.series).map((s) => s.source))] : ["Binance spot (data-api.binance.vision): свечи с taker-buy объёмом и числом сделок"],
    loadErrors: load?.errors ?? [],
    maxCorr,
    x,
  };
}

/* ------------------------------------------------------------------ results */

export interface VariantResult {
  id: string;
  layers: LayerId[];
  featureIds: string[];
  rows: number;
  fits: FoldFit[];
  validation: Comparison | null;
  test: Comparison | null;
  /** Test period against the climatology of the same windows. */
  testVsClimatology: Comparison | null;
  /** Test period against the current production forecast (model or climatology, per crypto-models.json). */
  testVsProduction: Comparison | null;
  allFolds: Comparison | null;
  /**
   * Control for the shorter history of a layer: base features retrained on exactly the
   * rows where the layer is available (A′). Null when the rows are the same as A's (A′ = A).
   * Separates the contribution of the new features from the effect of a shorter, more recent training window.
   */
  sameRows: { rows: number; validation: Comparison | null; test: Comparison | null } | null;
  trading: { model: TradeSim[]; ref: TradeSim[] } | null;
}

export interface PairResult {
  asset: string;
  horizon: string;
  barTf: string;
  samples: number;
  period: { from: number; to: number };
  folds: FoldBound[];
  productionDecision: Decision;
  base: { featureIds: string[]; fits: FoldFit[]; testVsClimatology: Comparison | null };
  layers: Array<Omit<LayerData, "x"> & { variant: VariantResult | null; screen: { pass: boolean; reason: string } | null }>;
  combined: (VariantResult & { selected: LayerId[]; ablation: Array<{ layer: LayerId; test: Comparison | null }>; correlatedPairs: Array<{ a: string; b: string; r: number }> }) | null;
  /** Final G model trained on all rows (only stored; deployment is decided across all pairs). */
  finalModel: { featureIds: string[]; layers: LayerId[]; model: NonNullable<ReturnType<typeof trainPredictor>["model"]>; climatology: [number, number, number]; zq: [number, number, number]; trainN: number } | null;
}

export interface PairInput {
  asset: string;
  spec: HorizonSpec;
  bars: Bar[];
  refBars?: Bar[] | undefined;
  /** All assets' bars on the same timeframe (for cross features). */
  peers: Record<string, Bar[]>;
  layers: Partial<Record<LayerId, LayerLoadResult>>;
  now: number;
  productionDecision: Decision;
}

interface Prepared {
  input: PairInput;
  samples: Sample[];
  bounds: FoldBound[];
  baseIds: string[];
  baseRecs: Map<number, PredRec>;
  baseFits: FoldFit[];
  data: Partial<Record<LayerId, LayerData>>;
  variants: Partial<Record<LayerId, VariantResult>>;
  tfMs: number;
}

const toRows = (samples: readonly Sample[], ext: ReadonlyArray<ReadonlyArray<Float64Array | null>>): Row[] => {
  const out: Row[] = [];
  samples.forEach((s, k) => {
    const parts: Float64Array[] = [s.x];
    for (const e of ext) {
      const v = e[k];
      if (!v) return;
      parts.push(v);
    }
    const x = new Float64Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      x.set(p, o);
      o += p.length;
    }
    out.push({ t: s.t, x, y: s.y, r: s.r, sigmaH: s.sigmaH, regime: s.regime });
  });
  return out;
};

function evaluateVariant(p: Prepared, id: string, layers: LayerId[]): VariantResult {
  return runVariant(p, id, layers).result;
}

function runVariant(p: Prepared, id: string, layers: LayerId[]): { result: VariantResult; recs: Map<number, PredRec> } {
  const ext = layers.map((l) => (p.data[l] as LayerData).x);
  const rows = toRows(p.samples, ext);
  const { recs, fits } = walkForwardRows(rows, p.bounds, p.input.spec.ms);
  const result = variantResult(p, id, layers, rows.length, fits, recs);
  if (rows.length < p.samples.length) {
    const dim = p.baseIds.length;
    const { recs: same } = walkForwardRows(
      rows.map((r) => ({ ...r, x: r.x.slice(0, dim) })),
      p.bounds,
      p.input.spec.ms,
    );
    const h = p.input.spec.ms;
    const mb = persistenceBlock(layers, p.tfMs);
    result.sameRows = { rows: rows.length, validation: compare(recs, same, VALIDATION_FOLDS, h, p.tfMs, "model", mb), test: compare(recs, same, TEST_FOLDS, h, p.tfMs, "model", mb) };
  }
  return { result, recs };
}

function variantResult(p: Prepared, id: string, layers: LayerId[], nRows: number, fits: FoldFit[], recs: Map<number, PredRec>): VariantResult {
  const h = p.input.spec.ms;
  const prodKind: RefKind = p.input.productionDecision === "model" ? "model" : "climatology";
  const mb = persistenceBlock(layers, p.tfMs);
  return {
    id,
    layers,
    featureIds: [...p.baseIds, ...layers.flatMap((l) => (p.data[l] as LayerData).featureIds)],
    rows: nRows,
    fits,
    validation: compare(recs, p.baseRecs, VALIDATION_FOLDS, h, p.tfMs, "model", mb),
    test: compare(recs, p.baseRecs, TEST_FOLDS, h, p.tfMs, "model", mb),
    testVsClimatology: compare(recs, p.baseRecs, TEST_FOLDS, h, p.tfMs, "climatology", mb),
    testVsProduction: compare(recs, p.baseRecs, TEST_FOLDS, h, p.tfMs, prodKind, mb),
    allFolds: compare(
      recs,
      p.baseRecs,
      p.bounds.map((b) => b.fold),
      h,
      p.tfMs,
      "model",
      mb,
    ),
    sameRows: null,
    trading: (() => {
      const common = new Map([...recs].filter(([t, r]) => TEST_FOLDS.includes(r.fold) && p.baseRecs.has(t)));
      const ref = new Map([...p.baseRecs].filter(([t]) => common.has(t)));
      return common.size ? { model: trading(common, TEST_FOLDS, h), ref: trading(ref, TEST_FOLDS, h, prodKind === "model" ? "p" : "pBase") } : null;
    })(),
  };
}

/** Phase 1: base model + one variant per layer (validation and test). */
export function prepareAndScreen(input: PairInput): Prepared {
  const { spec, asset, now } = input;
  const tfMs = TF_MS[spec.bar];
  const { ids, samples: all } = buildDataset({ spec, bars: input.bars, refBars: input.refBars });
  const samples = all.filter((s) => s.t >= now - spec.trainDays * DAY);
  const bounds = foldBounds(samples);
  const baseRows = toRows(samples, []);
  const { recs: baseRecs, fits: baseFits } = walkForwardRows(baseRows, bounds, spec.ms);
  const series: ExtCtx["series"] = {};
  for (const l of LAYER_IDS) Object.assign(series, input.layers[l]?.series ?? {});
  const ctx = buildExtCtx(asset, tfMs, input.bars, input.peers, series);
  const p: Prepared = { input, samples, bounds, baseIds: ids, baseRecs, baseFits, data: {}, variants: {}, tfMs };
  const selectionEnd = bounds[0]?.from ?? Number.POSITIVE_INFINITY;
  for (const l of LAYER_IDS) {
    const d = layerData(l, asset, ctx, samples, ids, selectionEnd, input.layers[l]);
    p.data[l] = d;
    if (d.status === "ok") p.variants[l] = evaluateVariant(p, l, [l]);
  }
  return p;
}

export function screen(v: VariantResult | null | undefined): { pass: boolean; reason: string } {
  const c = v?.validation;
  if (!v || !c) return { pass: false, reason: "нет валидационных данных" };
  if (c.n < 300) return { pass: false, reason: `мало наблюдений на валидации (${c.n})` };
  if (c.gain.meanDiff <= 0) return { pass: false, reason: `на валидации Log Loss не лучше (${c.gain.meanDiff.toExponential(2)})` };
  if (c.gain.pValue >= SCREEN_ALPHA) return { pass: false, reason: `улучшение на валидации не значимо (p = ${c.gain.pValue.toFixed(3)})` };
  if (c.brierGain <= 0) return { pass: false, reason: "на валидации Brier не лучше" };
  // The layer covers less history than A: the gain must come from its features, not from a shorter training window.
  if (v.sameRows) {
    const s = v.sameRows.validation;
    if (!s || s.gain.meanDiff <= 0 || s.gain.pValue >= SCREEN_ALPHA)
      return {
        pass: false,
        reason: `выигрыш объясняется более коротким окном обучения: против A на тех же наблюдениях ${s ? `${s.gain.meanDiff.toExponential(2)}, p = ${s.gain.pValue.toFixed(3)}` : "нет данных"}`,
      };
  }
  return { pass: true, reason: `валидация: выигрыш ${c.gain.meanDiff.toExponential(2)}, p = ${c.gain.pValue.toFixed(3)}` };
}

/**
 * Phase 2 (after all assets of the horizon are screened): G from the selected
 * deployable layers, ablation, final fit. `exclude` lists layers rejected by the
 * cross-asset rule for this asset.
 */
export function finishPair(p: Prepared, exclude: Partial<Record<LayerId, string>>): PairResult {
  const { asset, spec } = p.input;
  const screens: Partial<Record<LayerId, { pass: boolean; reason: string }>> = {};
  for (const l of LAYER_IDS) {
    if (!p.variants[l]) continue;
    const s = screen(p.variants[l]);
    if (s.pass && exclude[l]) screens[l] = { pass: false, reason: exclude[l] as string };
    else if (s.pass && !LAYERS[l].deployable) screens[l] = { pass: false, reason: `${s.reason}; источник недоступен Worker'у — только исследование` };
    else screens[l] = s;
  }
  const selected = LAYER_IDS.filter((l) => screens[l]?.pass);
  let combined: PairResult["combined"] = null;
  let finalModel: PairResult["finalModel"] = null;
  if (selected.length > 0) {
    const gRun = runVariant(p, "G", selected);
    const g = gRun.result;
    // Leave-one-layer-out on the test period: positive gain = G is better than G without the layer.
    const ablation =
      selected.length > 1
        ? selected.map((l) => {
            const without = runVariant(
              p,
              `G-${l}`,
              selected.filter((x) => x !== l),
            ).recs;
            return { layer: l, test: compare(gRun.recs, without, TEST_FOLDS, spec.ms, p.tfMs, "model", persistenceBlock(selected, p.tfMs)) };
          })
        : [];
    // Correlated pairs among the final features (double-counting check), on the early rows.
    const rows = toRows(p.samples, selected.map((s) => (p.data[s] as LayerData).x));
    const early = rows.filter((r) => r.t < (p.bounds[0]?.from ?? Number.POSITIVE_INFINITY));
    const correlatedPairs: Array<{ a: string; b: string; r: number }> = [];
    if (early.length >= 200) {
      const d = g.featureIds.length;
      const cols = Array.from({ length: d }, (_, j) => Float64Array.from(early, (r) => r.x[j] as number));
      for (let a = 0; a < d; a++)
        for (let b = a + 1; b < d; b++) {
          const r = pearson(cols[a] as Float64Array, cols[b] as Float64Array);
          if (Math.abs(r) >= 0.7) correlatedPairs.push({ a: g.featureIds[a] as string, b: g.featureIds[b] as string, r });
        }
    }
    combined = { ...g, selected, ablation, correlatedPairs };
    const final = trainPredictor(rows as unknown as Sample[], spec.ms);
    if (final.model) finalModel = { featureIds: g.featureIds, layers: selected, model: final.model, climatology: final.climatology, zq: final.zq, trainN: final.trainN };
  }
  return {
    asset,
    horizon: spec.id,
    barTf: spec.bar,
    samples: p.samples.length,
    period: { from: p.samples[0]?.t ?? 0, to: p.samples[p.samples.length - 1]?.t ?? 0 },
    folds: p.bounds,
    productionDecision: p.input.productionDecision,
    base: { featureIds: p.baseIds, fits: p.baseFits, testVsClimatology: compare(p.baseRecs, p.baseRecs, TEST_FOLDS, spec.ms, p.tfMs, "climatology") },
    layers: LAYER_IDS.map((l) => {
      const { x: _x, ...rest } = p.data[l] as LayerData;
      return { ...rest, variant: p.variants[l] ?? null, screen: screens[l] ?? null };
    }),
    combined,
    finalModel,
  };
}

/**
 * Cross-asset rule: a layer that passes validation for one asset but makes another
 * asset of the same horizon significantly worse on validation (one-sided p < 0.05)
 * is considered unstable and excluded for every asset of that horizon.
 */
export function crossAssetExclusions(prepared: readonly Prepared[]): Map<string, Partial<Record<LayerId, string>>> {
  const out = new Map<string, Partial<Record<LayerId, string>>>();
  for (const p of prepared) out.set(p.input.asset, {});
  for (const l of LAYER_IDS) {
    const worse = prepared.filter((p) => (p.variants[l]?.validation?.worseP ?? 1) < 0.05).map((p) => p.input.asset);
    if (worse.length === 0) continue;
    for (const p of prepared) {
      (out.get(p.input.asset) as Partial<Record<LayerId, string>>)[l] = `слой значимо ухудшает прогноз других активов на валидации (${worse.join(", ")})`;
    }
  }
  return out;
}

export { EXT_FEATURES };
