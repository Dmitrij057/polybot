import type { FactorKey, FactorReading } from "./factors";
import modelJson from "./model.json";
import type { Tf } from "./types";

export type Direction = "LONG" | "SHORT" | "NEUTRAL";

export interface Reason {
  key: FactorKey;
  /** Contribution to the score: + pushes up, − pushes down; 10 points = 1 p.p. of probability. */
  points: number;
  /** The indicator value behind it (for the explanation text). */
  value: number;
}

export interface TfSignal {
  tf: Tf;
  /** −100 … 100: 10 points per percentage point of the chance of growth above or below 50 %. */
  score: number;
  direction: Direction;
  strength: number;
  reasons: Reason[];
}

/** Timeframes where the factors beat the market on history. On 1d none did, so there is no signal there. */
export const MODEL_TFS = ["15m", "1h", "4h"] as const;
export type ModelTf = (typeof MODEL_TFS)[number];
export const isModelTf = (tf: Tf): tf is ModelTf => (MODEL_TFS as readonly Tf[]).includes(tf);

export interface ModelVersion {
  /** Valid from this moment: fitted only on outcomes known before it. */
  from: number;
  bias: number;
  /** Chance of growth = 50 % + 50 % × (bias + Σ w·x). */
  w: Record<FactorKey, number>;
}
export interface ModelFile {
  /** Changes with every refit; statistics measured on another model are not shown. */
  id: string;
  versions: Partial<Record<ModelTf, ModelVersion[]>>;
}
/** Written by `npm run train -w miniapp`. */
export const MODEL = modelJson as ModelFile;

/** Below: a 2.5 p.p. edge or less, out of position. */
export const NEUTRAL_BELOW = 25;
const POINTS = 500;

/** The newest weights already known at `t`; null before the first ones. */
export function versionAt(tf: Tf, t: number, model: ModelFile = MODEL): ModelVersion | null {
  return (isModelTf(tf) && model.versions[tf]?.filter((v) => v.from <= t).at(-1)) || null;
}

/** Signal of one coin and timeframe from its factor readings. */
export function scoreFactors(tf: Tf, readings: readonly FactorReading[], v: ModelVersion): TfSignal {
  const reasons = readings.map((r) => ({ key: r.key, points: POINTS * v.w[r.key] * r.x, value: r.value }));
  const raw = POINTS * v.bias + reasons.reduce((s, r) => s + r.points, 0);
  const score = Math.round(Math.min(100, Math.max(-100, raw))) || 0;
  const strength = Math.abs(score);
  return {
    tf,
    score,
    direction: strength < NEUTRAL_BELOW ? "NEUTRAL" : score > 0 ? "LONG" : "SHORT",
    strength,
    reasons,
  };
}

export const noSignal = (tf: Tf): TfSignal => ({ tf, score: 0, direction: "NEUTRAL", strength: 0, reasons: [] });

/** Estimated chance, %, that the price goes the signal's way (that it grows, when out of position). */
export const chance = (s: TfSignal): number => Math.round(50 + (s.direction === "SHORT" ? -s.score : s.score) / 10);

/** Up to three strongest reasons on the signal's side (any side when out of position). */
export function topReasons(s: TfSignal): Reason[] {
  const want = s.direction === "LONG" ? 1 : s.direction === "SHORT" ? -1 : 0;
  return s.reasons
    .filter((r) => r.points !== 0 && (want === 0 || Math.sign(r.points) === want))
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points))
    .slice(0, 3);
}
