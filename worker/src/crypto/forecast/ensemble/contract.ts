import type { Decision } from "../model-file.js";
import { agreementOf, uncertaintyReasons } from "./meta.js";
import { REGIME_TITLES, type DetectorId, type TrendName, type VolTag } from "./regime-detect.js";
import { candidateTitle } from "./report.js";
import type { PairRun } from "./pipeline.js";
import { SPECIALIST_DEFS, type SpecialistId } from "./specialists.js";

/**
 * API contract for the Mini App (experimental block, not rendered yet).
 *
 * The app must keep showing the production forecast unless `shownForecast` is
 * "ensemble", which only happens for a pair whose ensemble passed the
 * pre-registered holdout rules (and after a separate decision to deploy it).
 * Everything else is explanatory: current regime, member forecasts, their
 * contributions, agreement, main factors and the reasons for uncertainty.
 */

export type Probs3 = [number, number, number];
export type Direction = "up" | "down" | "neutral";

export interface EnsembleView {
  version: 1;
  status: "experimental";
  asset: string;
  horizon: string;
  /** Forecast origin (close of the last bar used), ms UTC. */
  origin: number;
  price: number;
  regime: {
    method: DetectorId;
    state: number;
    /** Human-readable title, e.g. "Слабый восходящий тренд, высокая волатильность". */
    title: string;
    trend: TrendName | null;
    tags: Array<{ id: VolTag; title: string }>;
    /** 0…1; below 0.5 the regime is shown as transitional. */
    confidence: number;
    transitional: boolean;
  };
  members: Array<{
    id: string;
    title: string;
    p: Probs3;
    /** P(up) − P(down). */
    edge: number;
    direction: Direction;
    /** Weight in the ensemble (0…1). */
    weight: number;
    /** Signed share of the ensemble edge contributed by this member, % (sums to ±100 over members). */
    contributionPct: number;
    /** Passed the holdout rules as a standalone model. */
    accepted: boolean;
  }>;
  ensemble: { method: string; title: string; p: Probs3; direction: Direction; accepted: boolean };
  production: { p: Probs3; basis: Decision };
  /** Which forecast the app shows as the main one. */
  shownForecast: "production" | "ensemble";
  agreement: { share: number; dispersion: number; level: "высокая" | "средняя" | "низкая" };
  factors: Array<{ id: string; title: string; value: number; effect: Direction }>;
  uncertainty: { uncertain: boolean; reasons: string[] };
}

export interface ViewInput {
  asset: string;
  horizon: string;
  origin: number;
  price: number;
  regime: { method: DetectorId; state: number; confidence: number; trend: TrendName | null; tags: VolTag[] };
  members: Array<{ id: string; p: Probs3; weight: number; accepted: boolean }>;
  ensemble: { method: string; p: Probs3; accepted: boolean };
  production: { p: Probs3; basis: Decision };
  factors: EnsembleView["factors"];
}

const dir = (edge: number): Direction => (edge > 0.02 ? "up" : edge < -0.02 ? "down" : "neutral");

export function buildView(v: ViewInput): EnsembleView {
  const m = v.members.length;
  const flat = new Float64Array(m * 3);
  v.members.forEach((x, q) => flat.set(x.p, q * 3));
  const weights = v.members.map((x) => x.weight);
  const ag = agreementOf(flat, weights, m, v.ensemble.p);
  const contrib = v.members.map((x) => x.weight * (x.p[2] - x.p[0]));
  const abs = contrib.reduce((s, c) => s + Math.abs(c), 0) || 1;
  const reasons = uncertaintyReasons(v.ensemble.p, ag, v.regime.confidence);
  const edge = v.ensemble.p[2] - v.ensemble.p[0];
  return {
    version: 1,
    status: "experimental",
    asset: v.asset,
    horizon: v.horizon,
    origin: v.origin,
    price: v.price,
    regime: {
      method: v.regime.method,
      state: v.regime.state,
      title: v.regime.trend ? [REGIME_TITLES[v.regime.trend], ...v.regime.tags.map((t) => REGIME_TITLES[t].toLowerCase())].join(", ") : "режим не определён",
      trend: v.regime.trend,
      tags: v.regime.tags.map((t) => ({ id: t, title: REGIME_TITLES[t] })),
      confidence: v.regime.confidence,
      transitional: !(v.regime.confidence >= 0.5),
    },
    members: v.members.map((x, q) => ({
      id: x.id,
      title: x.id in SPECIALIST_DEFS ? SPECIALIST_DEFS[x.id as SpecialistId].title : x.id === "base" ? "Базовая модель" : x.id,
      p: x.p,
      edge: x.p[2] - x.p[0],
      direction: dir(x.p[2] - x.p[0]),
      weight: x.weight,
      contributionPct: (100 * (contrib[q] as number)) / abs,
      accepted: x.accepted,
    })),
    ensemble: { method: v.ensemble.method, title: candidateTitle(v.ensemble.method), p: v.ensemble.p, direction: dir(edge), accepted: v.ensemble.accepted },
    production: v.production,
    shownForecast: v.ensemble.accepted ? "ensemble" : "production",
    agreement: { share: ag.agreement, dispersion: ag.dispersion, level: ag.agreement >= 0.8 ? "высокая" : ag.agreement >= 0.6 ? "средняя" : "низкая" },
    factors: v.factors,
    uncertainty: { uncertain: reasons.length > 0, reasons },
  };
}

/** Example view from the last evaluated row of a run (the live wiring is a later step). */
export function viewFromRun(run: PairRun, primary: string, accepted: { ensemble: boolean; members: Record<string, boolean> }): EnsembleView | null {
  const inputs = run.lastInputs;
  const j = run.rows.length - 1;
  const row = run.rows[j];
  const P = run.preds.get(primary);
  if (!row || !P || !Number.isFinite(P[j * 3] as number)) return null;
  const set = /_(spec|all)$/.exec(primary)?.[1] === "spec" ? run.memberSets.spec : run.memberSets.all;
  const w = run.metaWeights.find((x) => x.block === row.block && x.id === primary)?.weights ?? run.metaWeights.find((x) => x.block === row.block && x.id === primary.replace(/^ens_[a-z_]+?_(spec|all)$/, "ens_wpool_$1"))?.weights ?? set.map(() => 1 / set.length);
  const at = (id: string): Probs3 => {
    const a = run.preds.get(id) as Float64Array;
    return [a[j * 3] as number, a[j * 3 + 1] as number, a[j * 3 + 2] as number];
  };
  const factors: EnsembleView["factors"] = [];
  if (inputs) {
    factors.push({ id: "trend", title: "Тренд за 64 свечи (в единицах волатильности)", value: inputs.trend, effect: dir(inputs.trend / 10) });
    factors.push({ id: "volLvl", title: "Уровень волатильности относительно истории", value: inputs.volLvl, effect: "neutral" });
    factors.push({ id: "volChg", title: "Расширение (+) / сжатие (−) волатильности", value: inputs.volChg, effect: "neutral" });
    factors.push({ id: "drawdown", title: "Просадка от максимума 48 свечей", value: inputs.drawdown, effect: inputs.drawdown < -2 ? "down" : "neutral" });
  }
  const production = run.productionDecision === "model" ? "base" : "clim";
  return buildView({
    asset: run.asset,
    horizon: run.spec.id,
    origin: row.t,
    price: row.price,
    regime: { method: run.detector, state: row.state, confidence: row.conf, trend: row.trend, tags: row.tags },
    members: set.map((id, q) => ({ id, p: at(id), weight: w[q] ?? 0, accepted: accepted.members[id] ?? false })),
    ensemble: { method: primary, p: at(primary), accepted: accepted.ensemble },
    production: { p: at(production), basis: run.productionDecision },
    factors,
  });
}
