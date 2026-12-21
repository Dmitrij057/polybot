import type { Bucket, ScoredGrade, Side, StatsFile, ToolEval, ToolReport, Verdict } from "./backtest";
import { MIN_N } from "./backtest";
import type { TfSignal } from "./signal";
import type { ToolKey } from "./tools";
import type { Tf } from "./types";

export interface StatLine {
  bucket: Bucket;
  scope: "coin" | "pool";
  /** Horizon label from the file: 4h, 24h, 3d, 7d. */
  horizon: string;
  dir: Side;
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const validBucket = (b: unknown): b is Bucket => {
  const x = b as Partial<Bucket> | null;
  return !!x && num(x.n) && num(x.hit) && num(x.base) && num(x.avgMovePct) && (x.verdict === "edge" || x.verdict === "none" || x.verdict === "few");
};

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Historical accuracy of a technical signal like `tech`; null when not comparable (neutral, no data, other tool set). */
export function statFor(file: StatsFile | null, coinId: string, tf: Tf, tech: TfSignal | undefined, accepted: readonly ToolKey[], shown?: TfSignal): StatLine | null {
  if (!file || !tech || tech.direction === "NEUTRAL" || tech.grade === "weak") return null;
  // Derivatives can move the shown signal away from the technical one the backtest measured.
  if (shown && shown.direction !== tech.direction) return null;
  if (!sameSet(file.acceptedTools?.[tf] ?? [], accepted)) return null;
  const dir = tech.direction;
  const g = tech.grade as ScoredGrade;
  const horizon = file.horizons?.[tf];
  const coin = file.coins?.[coinId]?.[tf]?.[dir]?.[g];
  if (validBucket(coin) && coin.n >= MIN_N && horizon) return { bucket: coin, scope: "coin", horizon, dir };
  const pool = file.pooled?.[tf]?.[dir]?.[g];
  return validBucket(pool) && horizon ? { bucket: pool, scope: "pool", horizon, dir } : null;
}

export function verdictsByTf(file: StatsFile | null, coinId: string, tech: Partial<Record<Tf, TfSignal>>, accepted: Partial<Record<Tf, readonly ToolKey[]>>, shown?: Partial<Record<Tf, TfSignal>>): Partial<Record<Tf, Verdict>> {
  const out: Partial<Record<Tf, Verdict>> = {};
  for (const [tf, s] of Object.entries(tech) as Array<[Tf, TfSignal]>) {
    const st = statFor(file, coinId, tf, s, accepted[tf] ?? [], shown?.[tf]);
    if (st) out[tf] = st.bucket.verdict;
  }
  return out;
}

export function toolEffect(report: ToolReport | null, tool: ToolKey, tf: Tf): ToolEval | null {
  return report?.results?.find((r) => !!r && r.tool === tool && r.tf === tf && num(r.hitAgree) && num(r.hitDisagree) && num(r.nAgree) && num(r.nDisagree)) ?? null;
}
