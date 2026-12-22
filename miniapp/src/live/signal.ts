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
  /** Contributions of this timeframe's indicators. */
  reasons: Reason[];
  /** What the setup's other timeframe adds, all its indicators together. */
  other: { tf: ModelTf; points: number } | null;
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

/** A signal is one rule: the timeframes it averages, how long it is held and the score it takes to enter. */
export interface Setup {
  tfs: readonly ModelTf[];
  horizonMs: number;
  label: "4h" | "24h";
  /** 10 points = 1 p.p. of chance: 25 is 52.5 %, 40 is 54 %. */
  enterAt: number;
}
export type SetupId = "15m" | "day";
export const SETUP_IDS: readonly SetupId[] = ["15m", "day"];
export const SETUPS: Record<SetupId, Setup> = {
  "15m": { tfs: ["15m"], horizonMs: 4 * 3_600_000, label: "4h", enterAt: 25 },
  day: { tfs: ["1h", "4h"], horizonMs: 24 * 3_600_000, label: "24h", enterAt: 40 },
};
/** 1 hour and 4 hours look a day ahead, so they give one signal together. */
export const setupOf = (tf: ModelTf): SetupId => (tf === "15m" ? "15m" : "day");

const POINTS = 500;

/** The newest weights already known at `t`; null before the first ones. */
export function versionAt(tf: Tf, t: number, model: ModelFile = MODEL): ModelVersion | null {
  return (isModelTf(tf) && model.versions[tf]?.filter((v) => v.from <= t).at(-1)) || null;
}

/** Signal of one coin at moment `at`, one entry per timeframe of the setup: same score, own reasons. Null while a timeframe is missing. */
export function scoreSetup(id: SetupId, readings: Partial<Record<ModelTf, readonly FactorReading[]>>, at: number, model: ModelFile = MODEL): Partial<Record<ModelTf, TfSignal>> | null {
  const { tfs, enterAt } = SETUPS[id];
  const parts: Array<{ tf: ModelTf; points: number; reasons: Reason[] }> = [];
  for (const tf of tfs) {
    const v = versionAt(tf, at, model);
    const rs = readings[tf];
    if (!v || !rs) return null;
    const share = POINTS / tfs.length;
    const reasons = rs.map((r) => ({ key: r.key, points: share * v.w[r.key] * r.x, value: r.value }));
    parts.push({ tf, reasons, points: share * v.bias + reasons.reduce((s, r) => s + r.points, 0) });
  }
  const raw = parts.reduce((s, p) => s + p.points, 0);
  const score = Math.round(Math.min(100, Math.max(-100, raw))) || 0;
  const strength = Math.abs(score);
  const direction: Direction = strength < enterAt ? "NEUTRAL" : score > 0 ? "LONG" : "SHORT";
  return Object.fromEntries(
    parts.map(({ tf, reasons }) => {
      const other = parts.find((p) => p.tf !== tf);
      return [tf, { tf, score, direction, strength, reasons, other: other ? { tf: other.tf, points: other.points } : null }];
    }),
  );
}

export const noSignal = (tf: Tf): TfSignal => ({ tf, score: 0, direction: "NEUTRAL", strength: 0, reasons: [], other: null });

/** Estimated chance, %, that the price goes the signal's way; out of position, that it grows (cut, so it never reads as the entry level). */
export const chance = (s: TfSignal): number => (s.direction === "NEUTRAL" ? 50 + Math.trunc(s.score / 10) : Math.round(50 + s.strength / 10));

/** Up to three strongest reasons on the signal's side (any side when out of position). */
export function topReasons(s: TfSignal): Reason[] {
  const want = s.direction === "LONG" ? 1 : s.direction === "SHORT" ? -1 : 0;
  return s.reasons
    .filter((r) => r.points !== 0 && (want === 0 || Math.sign(r.points) === want))
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points))
    .slice(0, 3);
}
