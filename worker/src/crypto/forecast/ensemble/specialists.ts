import type { Sample } from "../dataset.js";
import { buildExtCtx } from "../experiment.js";
import { featuresOfLayer, type ExtCtx, type ExtFeatureDef, type LayerLoadResult } from "../ext/layers.js";
import { choleskySolve } from "../logistic.js";
import { quantileSorted } from "../metrics.js";
import { TF_MS, type Bar } from "../series.js";
import type { HorizonSpec } from "../horizons.js";
import { regimeRow, type RegimeSeries } from "./regime-features.js";

/**
 * Specialised level-1 models. Each one is a small 3-class (down / flat / up)
 * logistic regression on its own, themed feature set, trained exactly like the
 * production model (same labels, λ chosen on the purged tail of the training
 * window). The "regime" model is a regime-conditional climatology (see pipeline).
 * Feature values at bar i use data available at the close of bar i only.
 */

export const SPECIALISTS = ["trend", "momentum", "meanrev", "volatility", "regime", "orderflow", "derivatives"] as const;
export type SpecialistId = (typeof SPECIALISTS)[number];

export interface SpecialistDef {
  id: SpecialistId;
  title: string;
  description: string;
  /** Feature ids (base features from features.ts, regime inputs `rg_*`, extra `x_*`, or layer features `of_*` / `d_*`). */
  features: (spec: HorizonSpec, asset: string) => string[];
  sources: string;
}

const intraday = (spec: HorizonSpec) => TF_MS[spec.bar] < TF_MS["1d"];

export const SPECIALIST_DEFS: Record<SpecialistId, SpecialistDef> = {
  trend: {
    id: "trend",
    title: "Тренд",
    description: "направление и сила тренда на 16–64 свечах",
    features: () => ["rg_trend", "rg_eff", "ema_trend", "efficiency20", "ret_16"],
    sources: "Binance spot, цены закрытия",
  },
  momentum: {
    id: "momentum",
    title: "Импульс",
    description: "краткосрочный импульс и его ускорение",
    features: () => ["ret_1", "ret_4", "rsi14", "rg_trendS", "x_accel"],
    sources: "Binance spot, цены закрытия",
  },
  meanrev: {
    id: "meanrev",
    title: "Возврат к среднему",
    description: "отклонение цены от средних и границ диапазона",
    features: () => ["ema20_dist", "bb_pos", "range_pos48", "x_dist100", "rg_drawdown"],
    sources: "Binance spot, OHLC",
  },
  volatility: {
    id: "volatility",
    title: "Волатильность",
    description: "вероятность выхода из боковика и ширина ценового диапазона (без направления)",
    features: (spec) => ["vol_ratio", "rg_volLvl", "rg_volChg", "x_abs1", "x_abs4", "x_hl", "volume_z", ...(intraday(spec) ? ["hour_sin", "hour_cos"] : [])],
    sources: "Binance spot, OHLC и объём",
  },
  regime: {
    id: "regime",
    title: "Рыночный режим",
    description: "частоты исходов в текущем рыночном режиме (по выбранному детектору)",
    features: () => [],
    sources: "Binance spot (входы детектора режимов)",
  },
  orderflow: {
    id: "orderflow",
    title: "Поток ордеров",
    description: "дисбаланс агрессивных покупок/продаж, CVD, поглощение, размер сделок",
    features: () => ["taker_imb_1", "taker_imb_8", "of_cvd32", "of_cvd_x_ret", "of_absorb", "of_tsize_z", "of_trades_z"],
    sources: "Binance spot: taker-buy объём и число сделок в свечах",
  },
  derivatives: {
    id: "derivatives",
    title: "Деривативы",
    description: "funding, basis перпетуалов, OI и long/short (архив с задержкой публикации)",
    features: (_spec, asset) => featuresOfLayer("derivatives", asset).map((f) => f.id),
    sources: "Hyperliquid funding, OKX basis, архив Binance Futures (data.binance.vision, лаг ~12 ч)",
  },
};

/** Minimal share of samples on which a derivatives feature must exist to be kept. */
export const DERIV_MIN_SHARE = 0.5;

export interface SpecialistMatrix {
  id: SpecialistId;
  featureIds: string[];
  dropped: Array<{ id: string; reason: string }>;
  /** Per sample (aligned with the dataset), null = inputs missing. */
  x: Array<Float64Array | null>;
  available: number;
  coverage: { from: number | null; to: number | null };
}

export interface MatrixContext {
  spec: HorizonSpec;
  asset: string;
  bars: readonly Bar[];
  baseIds: readonly string[];
  regime: RegimeSeries;
  ext: ExtCtx;
}

export function matrixContext(spec: HorizonSpec, asset: string, bars: readonly Bar[], baseIds: readonly string[], regime: RegimeSeries, peers: Record<string, readonly Bar[]>, derivatives?: LayerLoadResult): MatrixContext {
  return { spec, asset, bars, baseIds, regime, ext: buildExtCtx(asset, TF_MS[spec.bar], bars, peers, derivatives?.series ?? {}) };
}

const RG = ["trend", "trendS", "eff", "volLvl", "volChg", "drawdown"];

function extraValue(ctx: MatrixContext, s: Sample, id: string): number | null {
  const i = s.i as number;
  const b = ctx.bars;
  const sig = ctx.ext.stats.sigma[i] as number;
  if (!Number.isFinite(sig)) return null;
  const col = (fid: string) => {
    const k = ctx.baseIds.indexOf(fid);
    return k >= 0 ? (s.x[k] as number) : null;
  };
  switch (id) {
    case "x_accel": {
      const r4 = col("ret_4");
      const r16 = col("ret_16");
      return r4 === null || r16 === null ? null : r4 - r16;
    }
    case "x_dist100": {
      if (i < 100) return null;
      let m = 0;
      for (let k = i - 99; k <= i; k++) m += (b[k] as Bar).c;
      m /= 100;
      return Math.log((b[i] as Bar).c / m) / (sig * 10);
    }
    case "x_abs1": {
      const r = col("ret_1");
      return r === null ? null : Math.abs(r);
    }
    case "x_abs4": {
      const r = col("ret_4");
      return r === null ? null : Math.abs(r);
    }
    case "x_hl": {
      const bar = b[i] as Bar;
      return bar.h > 0 && bar.l > 0 ? Math.log(bar.h / bar.l) / sig : null;
    }
    default:
      throw new Error(`unknown extra feature ${id}`);
  }
}

function value(ctx: MatrixContext, s: Sample, id: string, ext: Map<string, ExtFeatureDef>): number | null {
  if (id.startsWith("rg_")) {
    const r = regimeRow(ctx.regime, s.i as number);
    return r ? (r[RG.indexOf(id.slice(3))] as number) : null;
  }
  if (id.startsWith("x_")) return extraValue(ctx, s, id);
  const def = ext.get(id);
  if (def) return def.compute(ctx.ext, s.i as number);
  const k = ctx.baseIds.indexOf(id);
  if (k < 0) throw new Error(`feature ${id} unavailable for ${ctx.asset} ${ctx.spec.id}`);
  return s.x[k] as number;
}

export function specialistMatrix(id: SpecialistId, ctx: MatrixContext, samples: readonly Sample[]): SpecialistMatrix {
  let ids = SPECIALIST_DEFS[id].features(ctx.spec, ctx.asset).filter((f) => !(f.startsWith("hour_") && !ctx.baseIds.includes(f)));
  const ext = new Map<string, ExtFeatureDef>();
  for (const l of ["orderflow", "derivatives"] as const) for (const f of featuresOfLayer(l, ctx.asset)) ext.set(f.id, f);
  const dropped: SpecialistMatrix["dropped"] = [];
  if (id === "derivatives") {
    // Point-in-time series with short history would wipe out most rows: keep features available on ≥ DERIV_MIN_SHARE of samples.
    ids = ids.filter((fid) => {
      let n = 0;
      for (const s of samples) {
        const v = value(ctx, s, fid, ext);
        if (v !== null && Number.isFinite(v)) n++;
      }
      if (n < DERIV_MIN_SHARE * samples.length) {
        dropped.push({ id: fid, reason: `доступно ${n} из ${samples.length} наблюдений` });
        return false;
      }
      return true;
    });
  }
  const x: Array<Float64Array | null> = [];
  let available = 0;
  let from: number | null = null;
  let to: number | null = null;
  for (const s of samples) {
    if (ids.length === 0) {
      x.push(null);
      continue;
    }
    const row = new Float64Array(ids.length);
    let ok = true;
    for (let k = 0; k < ids.length; k++) {
      const v = value(ctx, s, ids[k] as string, ext);
      if (v === null || !Number.isFinite(v)) {
        ok = false;
        break;
      }
      row[k] = v;
    }
    x.push(ok ? row : null);
    if (ok) {
      available++;
      from ??= s.t;
      to = s.t;
    }
  }
  return { id, featureIds: ids, dropped, x, available, coverage: { from, to } };
}

/* ------------------------------------------------------------------ volatility range model */

export interface RangeModel {
  /** Ridge regression of log(z² + c) on the volatility features (with intercept). */
  beta: Float64Array;
  mean: Float64Array;
  std: Float64Array;
  /** Quantiles (10 / 50 / 90 %) of z / exp(pred / 2) on the training rows. */
  q: [number, number, number];
}

const LOG_C = 0.01;

export function fitRangeModel(xs: readonly Float64Array[], z: readonly number[], lambda = 1): RangeModel | null {
  const n = xs.length;
  const d = xs[0]?.length ?? 0;
  if (n < 300 || d === 0) return null;
  const mean = new Float64Array(d);
  const std = new Float64Array(d);
  for (const x of xs) for (let j = 0; j < d; j++) mean[j] = (mean[j] as number) + (x[j] as number) / n;
  for (const x of xs) for (let j = 0; j < d; j++) std[j] = (std[j] as number) + ((x[j] as number) - (mean[j] as number)) ** 2 / Math.max(1, n - 1);
  for (let j = 0; j < d; j++) std[j] = Math.sqrt(std[j] as number) || 1;
  const p = d + 1;
  const A = new Float64Array(p * p);
  const bvec = new Float64Array(p);
  const row = new Float64Array(p);
  const target = z.map((v) => Math.log(v * v + LOG_C));
  for (let i = 0; i < n; i++) {
    row[0] = 1;
    for (let j = 0; j < d; j++) row[j + 1] = Math.max(-5, Math.min(5, (((xs[i] as Float64Array)[j] as number) - (mean[j] as number)) / (std[j] as number)));
    for (let a = 0; a < p; a++) {
      bvec[a] = (bvec[a] as number) + (row[a] as number) * (target[i] as number);
      for (let c = 0; c < p; c++) A[a * p + c] = (A[a * p + c] as number) + (row[a] as number) * (row[c] as number);
    }
  }
  for (let a = 1; a < p; a++) A[a * p + a] = (A[a * p + a] as number) + lambda;
  A[0] = (A[0] as number) + 1e-9;
  const beta = choleskySolve(A, bvec, p);
  const m: RangeModel = { beta, mean, std, q: [0, 0, 0] };
  const scaled = Float64Array.from(xs, (x, i) => (z[i] as number) / Math.exp(rangeLogScale(m, x) / 2)).sort();
  m.q = [quantileSorted(scaled, 0.1), quantileSorted(scaled, 0.5), quantileSorted(scaled, 0.9)];
  return m;
}

export function rangeLogScale(m: RangeModel, x: ArrayLike<number>): number {
  let v = m.beta[0] as number;
  for (let j = 0; j < x.length; j++) v += (m.beta[j + 1] as number) * Math.max(-5, Math.min(5, ((x[j] as number) - (m.mean[j] as number)) / (m.std[j] as number)));
  return v;
}

/** Forecast range (log-return units) for a row: quantiles × predicted scale × σ_H. */
export function predictRange(m: RangeModel, x: ArrayLike<number>, sigmaH: number): [number, number, number] {
  const k = Math.exp(rangeLogScale(m, x) / 2) * sigmaH;
  return [m.q[0] * k, m.q[1] * k, m.q[2] * k];
}

