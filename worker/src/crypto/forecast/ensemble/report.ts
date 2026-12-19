import { existsSync, readFileSync } from "node:fs";
import type { EnsembleView } from "./contract.js";
import { holm } from "../metrics.js";
import type { Decision } from "../model-file.js";
import type { CandidateEval, DetectorEval, SegmentEval } from "./evaluate.js";
import { META_TITLES, type MetaMethod } from "./meta.js";
import type { BlockBound } from "./pipeline.js";
import { DETECTORS, type DetectorId } from "./regime-detect.js";
import { SPECIALIST_DEFS, type SpecialistId, type SpecialistMatrix } from "./specialists.js";

/* ------------------------------------------------------------------ pre-registration */

/**
 * Acceptance rules, detector and primary candidate, fixed (and committed) before
 * the holdout blocks are computed. `decide` applies exactly these rules.
 */
export interface Prereg {
  registeredAt: string;
  /** Commit message / note on how the choices were made on the development blocks. */
  note: string;
  detector: DetectorId;
  /** The single candidate (same for every pair) whose holdout test decides admission. */
  primary: string;
  rules: {
    alpha: number;
    minN: number;
    minEffN: number;
    maxEceIncrease: number;
    maxDaDrop: number;
    directionWorseAlpha: number;
    regimeWorseAlpha: number;
    regimeMinN: number;
  };
}

export function readPrereg(file: string): Prereg {
  if (!existsSync(file)) throw new Error(`нет файла предрегистрации ${file}: holdout запускается только после фиксации правил`);
  const p = JSON.parse(readFileSync(file, "utf8")) as Prereg;
  if (!p.detector || !p.primary || !p.rules) throw new Error("ensemble-prereg.json: неполный файл");
  return p;
}

/* ------------------------------------------------------------------ summaries */

export interface PairSummary {
  asset: string;
  horizon: string;
  barTf: string;
  samples: number;
  period: { from: number; to: number };
  bounds: Array<Omit<BlockBound, "to"> & { to: number | null }>;
  productionDecision: Decision;
  detector: DetectorId;
  matrices: Array<Omit<SpecialistMatrix, "x">>;
  fits: Array<{ block: number; trainN: number; testN: number; lambda: Record<string, number | null>; missing: Record<string, number> }>;
  metaWeights: Array<{ block: number; id: string; weights: number[] }>;
  memberSets: Record<string, string[]>;
  derivativesErrors: string[];
  segments: Partial<Record<"dev" | "holdout", SegmentEval>>;
  /** Example Mini App view (holdout runs). */
  example?: EnsembleView | null;
}

export interface PairDecision {
  asset: string;
  horizon: string;
  candidate: string;
  production: "base" | "clim";
  pHolm: number | null;
  checks: Array<{ rule: string; pass: boolean; detail: string }>;
  accepted: boolean;
  /** Trading is reported, never a criterion of forecast quality. */
  tradingEdge: boolean;
}

const fmt = (x: number | null | undefined, d = 4) => (x === null || x === undefined || !Number.isFinite(x) ? "—" : x.toFixed(d));
const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? "—" : `${(x * 100).toFixed(d)}%`);
const sci = (x: number) => (Math.abs(x) < 1e-3 && x !== 0 ? x.toExponential(1) : x.toFixed(4));

export function candidateTitle(id: string): string {
  if (id === "base") return "Базовая модель (production-тип)";
  if (id === "clim") return "Климатология";
  if (id in SPECIALIST_DEFS) return `Специалист: ${SPECIALIST_DEFS[id as SpecialistId].title}`;
  const m = /^ens_(.+)_(spec|all)$/.exec(id);
  if (m) return `Ансамбль: ${META_TITLES[m[1] as MetaMethod]} (${m[2] === "spec" ? "специалисты" : "специалисты + база"})`;
  return id;
}

/* ------------------------------------------------------------------ decisions (holdout) */

export function decide(pairs: readonly PairSummary[], pre: Prereg): PairDecision[] {
  const R = pre.rules;
  const rows = pairs.map((p) => ({ p, ho: p.segments.holdout, dev: p.segments.dev }));
  const cands = rows.map((r) => r.ho?.candidates.find((c) => c.id === pre.primary) ?? null);
  const pv = cands.map((c) => c?.vsProd.gain.pValue ?? 1);
  const pass = holm(pv, R.alpha);
  // Holm-adjusted p-values (step-down) for the report.
  const order = pv.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const adj = new Array<number>(pv.length).fill(1);
  let run = 0;
  order.forEach((o, k) => {
    run = Math.max(run, Math.min(1, o.p * (pv.length - k)));
    adj[o.i] = run;
  });
  return rows.map((r, i) => {
    const c = cands[i];
    const checks: PairDecision["checks"] = [];
    const add = (rule: string, ok: boolean, detail: string) => checks.push({ rule, pass: ok, detail });
    if (!c || !r.ho) {
      add("данные", false, "нет результатов на holdout");
      return { asset: r.p.asset, horizon: r.p.horizon, candidate: pre.primary, production: r.ho?.production ?? "clim", pHolm: null, checks, accepted: false, tradingEdge: false };
    }
    add("R1 наблюдения", c.n >= R.minN && c.effN >= R.minEffN, `n = ${c.n}, независимых окон = ${c.effN} (нужно ≥ ${R.minN} и ≥ ${R.minEffN})`);
    add("R2 Log Loss (Холм)", c.vsProd.gain.meanDiff > 0 && (pass[i] as boolean), `выигрыш ${sci(c.vsProd.gain.meanDiff)}, p = ${fmt(c.vsProd.gain.pValue, 4)}, p_Холм = ${fmt(adj[i], 4)}`);
    add("R3 Brier", c.vsProd.brierGain > 0, `выигрыш ${sci(c.vsProd.brierGain)}`);
    add("R4 калибровка", c.vsProd.eceDiff <= R.maxEceIncrease, `ECE ${fmt(c.metrics.ece)} (изменение ${sci(c.vsProd.eceDiff)}, допуск +${R.maxEceIncrease})`);
    add(
      "R5 направление",
      (c.vsProd.daDiff ?? 0) >= -R.maxDaDrop && c.vsProd.directionWorseP >= R.directionWorseAlpha,
      `DA ${pct(c.metrics.directionalAccuracy)} (изменение ${c.vsProd.daDiff === null ? "—" : `${(c.vsProd.daDiff * 100).toFixed(2)} п.п.`}), p ухудшения направления = ${fmt(c.vsProd.directionWorseP, 3)}`,
    );
    const devC = r.dev?.candidates.find((x) => x.id === pre.primary);
    const hoBlocksOk = c.vsProd.perBlock.every((b) => b.gain > 0);
    const devOk = (devC?.vsProd.gain.meanDiff ?? -1) > 0;
    add("R6 стабильность", hoBlocksOk && devOk, `блоки holdout: ${c.vsProd.perBlock.map((b) => sci(b.gain)).join(" / ")}; разработка: ${devC ? sci(devC.vsProd.gain.meanDiff) : "—"}`);
    const badRegimes = Object.entries(c.vsProd.byTrend).filter(([, v]) => v && v.n >= R.regimeMinN && v.worseP < R.regimeWorseAlpha);
    add("R7 режимы", badRegimes.length === 0, badRegimes.length ? `значимо хуже в режимах: ${badRegimes.map(([k]) => k).join(", ")}` : "ни в одном режиме не хуже значимо");
    const accepted = checks.every((x) => x.pass);
    // Trading (reported only): ≥ 30 trades, positive after base costs and better than production with the same rule.
    const tr = c.trading.find((t) => t.cost === "base" && t.filter === "all")?.sim;
    const prodTr = r.ho.candidates.find((x) => x.id === r.ho?.production)?.trading.find((t) => t.cost === "base" && t.filter === "all")?.sim;
    const tradingEdge = Boolean(tr && tr.trades >= 30 && tr.totalNetPct > 0 && tr.totalNetPct > (prodTr?.totalNetPct ?? 0));
    return { asset: r.p.asset, horizon: r.p.horizon, candidate: pre.primary, production: r.ho.production, pHolm: adj[i] ?? null, checks, accepted, tradingEdge };
  });
}

/* ------------------------------------------------------------------ rendering */

const HORIZON_ORDER = ["5m", "15m", "1h", "4h", "24h", "7d"];
const sortPairs = (p: readonly PairSummary[]) => [...p].sort((a, b) => HORIZON_ORDER.indexOf(a.horizon) - HORIZON_ORDER.indexOf(b.horizon) || a.asset.localeCompare(b.asset));

/**
 * One-sided p-value from the normal approximation of the bootstrap distribution
 * (sd from the 90% interval). Used only for the descriptive family-wide Holm table:
 * the resampling p-value cannot go below 1/2001, which × ~360 tests makes every
 * family-wide test non-significant by construction. Added after the holdout run
 * (descriptive statistics only; the pre-registered decision uses the bootstrap p).
 */
export function normalP(t: { meanDiff: number; ci90: readonly [number, number] | number[] }): number {
  const sd = ((t.ci90[1] as number) - (t.ci90[0] as number)) / (2 * 1.6449);
  if (!(sd > 0)) return t.meanDiff > 0 ? 0 : 1;
  const z = t.meanDiff / sd;
  // 1 − Φ(z), Abramowitz–Stegun 7.1.26 via erfc.
  const x = Math.abs(z) / Math.SQRT2;
  const k = 1 / (1 + 0.3275911 * x);
  const erfc = k * (0.254829592 + k * (-0.284496736 + k * (1.421413741 + k * (-1.453152027 + k * 1.061405429)))) * Math.exp(-x * x);
  return z >= 0 ? erfc / 2 : 1 - erfc / 2;
}

/** Holm over the whole family of (candidate × pair) tests of a segment: adjusted p per key. */
function familyHolm(pairs: readonly PairSummary[], seg: "dev" | "holdout"): Map<string, number> {
  const keys: string[] = [];
  const ps: number[] = [];
  for (const p of pairs)
    for (const c of p.segments[seg]?.candidates ?? []) {
      if (c.id === p.segments[seg]?.production) continue;
      keys.push(`${p.asset}:${p.horizon}:${c.id}`);
      ps.push(normalP(c.vsProd.gain));
    }
  const order = ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Map<string, number>();
  let run = 0;
  order.forEach((o, k) => {
    run = Math.max(run, Math.min(1, o.p * (ps.length - k)));
    out.set(keys[o.i] as string, run);
  });
  return out;
}

export function renderReport(stage: "dev" | "holdout", pairsIn: readonly PairSummary[], pre: Prereg | null, decisions: PairDecision[] | null): { markdown: string; json: unknown } {
  const pairs = sortPairs(pairsIn);
  const seg = stage;
  const fam = familyHolm(pairs, seg);
  const L: string[] = [];
  L.push(`# Режимы рынка и ансамбль — ${stage === "dev" ? "этап разработки (блоки 2–4)" : "независимый holdout (блоки 5–6)"}`);
  L.push("");
  L.push("Файл сгенерирован командой `npm run crypto:ensemble -w worker -- report --stage " + stage + " --write`. Описание методики — `05-regime-ensemble.md`.");
  L.push("");
  if (stage === "holdout")
    L.push(
      "**Ограничение независимости:** период holdout (блоки 5–6) пересекается с тестовым периодом PR #6, на котором ранее оценивалась базовая (production-тип) модель. Новые модели на нём не настраивались, но это **не полностью независимое подтверждение**; окончательная проверка — теневой прогон на будущих данных (Validation Engine).",
      "",
    );
  if (pre) L.push(`Предрегистрация: ${pre.registeredAt}; детектор режимов — **${pre.detector}**; основной кандидат — **${candidateTitle(pre.primary)}** (\`${pre.primary}\`).`);
  L.push("");
  // Overview: every candidate, mean gain over pairs and count of positive / significant pairs.
  const ids = [...new Set(pairs.flatMap((p) => p.segments[seg]?.candidates.map((c) => c.id) ?? []))];
  L.push("## Сводка кандидатов против production");
  L.push("");
  L.push("Выигрыш Log Loss = Log Loss production − Log Loss кандидата (> 0 — кандидат лучше). «Значимо лучше» — p < 0,05 после поправки Холма по всему семейству (все кандидаты × все пары этапа); для этой описательной таблицы p берётся из нормальной аппроксимации бутстрэп-распределения (у бутстрэпа минимальное p = 1/2001, что при ~360 тестах делает поправку бессодержательной; изменение внесено после просмотра holdout и на решения не влияет). «Значимо хуже» — одностороннее p < 0,05 без поправки (строже к кандидату).");
  L.push("");
  L.push("| Кандидат | Пар | Средний выигрыш | Лучше | Значимо лучше | Значимо хуже (p<0,05) | Средняя DA | Средний ECE |");
  L.push("|---|---|---|---|---|---|---|---|");
  const overview: Array<{ id: string; pairs: number; meanGain: number; positive: number; significant: number; worse: number; meanDa: number; meanEce: number }> = [];
  for (const id of ids) {
    const cs = pairs.map((p) => ({ p, c: p.segments[seg]?.candidates.find((x) => x.id === id) })).filter((x): x is { p: PairSummary; c: CandidateEval } => Boolean(x.c));
    if (cs.length === 0) continue;
    const isProd = (x: { p: PairSummary }) => x.p.segments[seg]?.production === id;
    const meanGain = cs.reduce((s, x) => s + x.c.vsProd.gain.meanDiff, 0) / cs.length;
    const row = {
      id,
      pairs: cs.length,
      meanGain,
      positive: cs.filter((x) => x.c.vsProd.gain.meanDiff > 0 && !isProd(x)).length,
      significant: cs.filter((x) => !isProd(x) && (fam.get(`${x.p.asset}:${x.p.horizon}:${id}`) ?? 1) < 0.05 && x.c.vsProd.gain.meanDiff > 0).length,
      worse: cs.filter((x) => !isProd(x) && x.c.vsProd.worseP < 0.05).length,
      meanDa: cs.reduce((s, x) => s + (x.c.metrics.directionalAccuracy ?? 0.5), 0) / cs.length,
      meanEce: cs.reduce((s, x) => s + x.c.metrics.ece, 0) / cs.length,
    };
    overview.push(row);
  }
  overview.sort((a, b) => b.meanGain - a.meanGain);
  for (const o of overview) L.push(`| ${candidateTitle(o.id)} | ${o.pairs} | ${sci(o.meanGain)} | ${o.positive} | ${o.significant} | ${o.worse} | ${pct(o.meanDa)} | ${fmt(o.meanEce)} |`);
  L.push("");

  if (decisions) {
    L.push("## Решения по парам (правила предрегистрации)");
    L.push("");
    L.push("| Пара | Production | Решение | p_Холм | Не выполнено | Торговое преимущество после издержек (≥ 30 сделок, > 0 и лучше production; не критерий допуска) |");
    L.push("|---|---|---|---|---|---|");
    for (const d of [...decisions].sort((a, b) => HORIZON_ORDER.indexOf(a.horizon) - HORIZON_ORDER.indexOf(b.horizon) || a.asset.localeCompare(b.asset)))
      L.push(
        `| ${d.asset} ${d.horizon} | ${d.production === "base" ? "модель" : "климатология"} | ${d.accepted ? "**кандидат допускается**" : "оставить baseline"} | ${fmt(d.pHolm, 4)} | ${
          d.checks
            .filter((c) => !c.pass)
            .map((c) => c.rule)
            .join("; ") || "—"
        } | ${d.tradingEdge ? "есть" : "нет"} |`,
      );
    L.push("");
  }

  // Regime detectors.
  L.push("## Детекторы режимов");
  L.push("");
  L.push("Выигрыш по исходам — Log Loss климатологии минус Log Loss климатологии по режиму (> 0 — режим несёт информацию об исходе). R² волатильности — доля дисперсии log z² будущего движения, объяснённая режимом (вне выборки). ARI — согласие разметки после переобучения детектора на следующем блоке (1 — полностью устойчиво).");
  L.push("");
  L.push("| Пара | Детектор | K | Средняя длина режима | Переключений на 100 | Неуверенных | ARI переобучения | Выигрыш по исходам (p) | R² волатильности |");
  L.push("|---|---|---|---|---|---|---|---|---|");
  const detAgg = new Map<DetectorId, { n: number; gain: number; sig: number; r2: number; ari: number; ariN: number; run: number; sw: number; low: number }>();
  for (const p of pairs)
    for (const d of p.segments[seg]?.detectors ?? []) {
      L.push(`| ${p.asset} ${p.horizon} | ${d.detector} | ${d.k} | ${d.avgRun.toFixed(1)} | ${d.switchesPer100.toFixed(1)} | ${pct(d.lowConfShare, 0)} | ${fmt(d.refitAri, 2)} | ${sci(d.outcomeGain.meanDiff)} (${fmt(d.outcomeGain.pValue, 3)}) | ${fmt(d.volR2, 3)} |`);
      const a = detAgg.get(d.detector) ?? { n: 0, gain: 0, sig: 0, r2: 0, ari: 0, ariN: 0, run: 0, sw: 0, low: 0 };
      a.n++;
      a.gain += d.outcomeGain.meanDiff;
      a.sig += d.outcomeGain.pValue < 0.05 && d.outcomeGain.meanDiff > 0 ? 1 : 0;
      a.r2 += d.volR2;
      if (d.refitAri !== null) {
        a.ari += d.refitAri;
        a.ariN++;
      }
      a.run += d.avgRun;
      a.sw += d.switchesPer100;
      a.low += d.lowConfShare;
      detAgg.set(d.detector, a);
    }
  L.push("");
  L.push("Итого по детекторам (среднее по парам):");
  L.push("");
  L.push("| Детектор | Выигрыш по исходам | Пар со значимым выигрышем | R² волатильности | ARI | Переключений на 100 | Неуверенных |");
  L.push("|---|---|---|---|---|---|---|");
  const detSummary: Record<string, unknown> = {};
  for (const d of DETECTORS) {
    const a = detAgg.get(d);
    if (!a) continue;
    detSummary[d] = { pairs: a.n, meanOutcomeGain: a.gain / a.n, significantPairs: a.sig, meanVolR2: a.r2 / a.n, meanAri: a.ariN ? a.ari / a.ariN : null, switchesPer100: a.sw / a.n, lowConfShare: a.low / a.n };
    L.push(`| ${d} | ${sci(a.gain / a.n)} | ${a.sig}/${a.n} | ${fmt(a.r2 / a.n, 3)} | ${a.ariN ? fmt(a.ari / a.ariN, 2) : "—"} | ${(a.sw / a.n).toFixed(1)} | ${pct(a.low / a.n, 0)} |`);
  }
  L.push("");

  // Per pair details.
  L.push("## По парам");
  L.push("");
  const pairJson: unknown[] = [];
  for (const p of pairs) {
    const s = p.segments[seg];
    if (!s) continue;
    L.push(`### ${p.asset} ${p.horizon}`);
    L.push("");
    const blocks = p.bounds.filter((b) => (seg === "dev" ? b.role === "dev" : b.role === "holdout"));
    L.push(
      `Свеча ${p.barTf}; наблюдений в окне обучения ${p.samples}; сегмент: ${blocks.map((b) => `${new Date(b.from).toISOString().slice(0, 10)}…${b.to ? new Date(b.to).toISOString().slice(0, 10) : "конец"}`).join(", ")}; n = ${s.n}, независимых окон ≈ ${s.effN}; production — ${s.production === "base" ? "логистическая модель" : "климатология"}.`,
    );
    L.push("");
    L.push("| Кандидат | Log Loss | Brier | ECE | DA | AUC | MAE % | Выигрыш LL | p | p_Холм (семейство) | p хуже | Направление: выигрыш (p) | Блоки |");
    L.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
    const sorted = [...s.candidates].sort((a, b) => b.vsProd.gain.meanDiff - a.vsProd.gain.meanDiff);
    for (const c of sorted) {
      const isProd = c.id === s.production;
      L.push(
        `| ${isProd ? "**production** " : ""}${candidateTitle(c.id)} | ${fmt(c.metrics.logLoss)} | ${fmt(c.metrics.brier)} | ${fmt(c.metrics.ece)} | ${pct(c.metrics.directionalAccuracy)} | ${fmt(c.metrics.auc, 3)} | ${fmt(c.metrics.maePct, 3)} | ${isProd ? "—" : sci(c.vsProd.gain.meanDiff)} | ${isProd ? "—" : fmt(c.vsProd.gain.pValue, 3)} | ${isProd ? "—" : fmt(fam.get(`${p.asset}:${p.horizon}:${c.id}`), 3)} | ${isProd ? "—" : fmt(c.vsProd.worseP, 3)} | ${isProd ? "—" : `${sci(c.vsProd.direction.meanDiff)} (${fmt(c.vsProd.direction.pValue, 3)})`} | ${c.vsProd.perBlock.map((b) => sci(b.gain)).join(" / ")} |`,
      );
    }
    L.push("");
    if (s.range)
      L.push(
        `Диапазон 80%: production — покрытие ${pct(s.range.base.coverage)}, ширина ${fmt(s.range.base.widthPct, 3)}%, interval score ${fmt(s.range.base.scorePct, 3)}; модель волатильности — покрытие ${pct(s.range.vol.coverage)}, ширина ${fmt(s.range.vol.widthPct, 3)}%, interval score ${fmt(s.range.vol.scorePct, 3)} (выигрыш ${sci(s.range.gain.meanDiff)}, p = ${fmt(s.range.gain.pValue, 3)}, p хуже = ${fmt(s.range.worseP, 3)}).`,
      );
    L.push("");
    const ens = s.candidates.filter((c) => c.confident);
    if (ens.length) {
      L.push("Правило «неопределённый прогноз» (|P(рост) − P(падение)| < 0,05, согласие моделей < 60% или уверенность режима < 0,5):");
      L.push("");
      L.push("| Ансамбль | Доля уверенных | DA на уверенных | DA production на тех же | Торговля (все), % | Торговля (уверенные), % |");
      L.push("|---|---|---|---|---|---|");
      for (const c of ens) {
        const t = (f: "all" | "confident") => c.trading.find((x) => x.cost === "base" && x.filter === f)?.sim;
        L.push(`| ${candidateTitle(c.id)} | ${pct(c.confident?.share)} | ${pct(c.confident?.da)} (${c.confident?.daN}) | ${pct(c.confident?.daProd)} | ${fmt(t("all")?.totalNetPct, 1)} (${t("all")?.trades}) | ${fmt(t("confident")?.totalNetPct, 1)} (${t("confident")?.trades}) |`);
      }
      L.push("");
    }
    const prodTr = s.candidates.find((c) => c.id === s.production)?.trading.filter((t) => t.filter === "all");
    if (prodTr) L.push(`Торговля production (порог 0,1): база издержек ${fmt(prodTr[0]?.sim.totalNetPct, 1)}% за ${prodTr[0]?.sim.trades} сделок; высокие издержки ${fmt(prodTr[1]?.sim.totalNetPct, 1)}%; «всегда в лонге» ${fmt(prodTr[0]?.sim.alwaysLongTotalPct, 1)}%.`);
    L.push("");
    pairJson.push({
      asset: p.asset,
      horizon: p.horizon,
      n: s.n,
      effN: s.effN,
      production: s.production,
      candidates: s.candidates.map((c) => ({
        id: c.id,
        metrics: c.metrics,
        gain: c.vsProd.gain.meanDiff,
        ci90: c.vsProd.gain.ci90,
        p: c.vsProd.gain.pValue,
        pHolmFamily: fam.get(`${p.asset}:${p.horizon}:${c.id}`) ?? null,
        worseP: c.vsProd.worseP,
        brierGain: c.vsProd.brierGain,
        direction: { gain: c.vsProd.direction.meanDiff, p: c.vsProd.direction.pValue, worseP: c.vsProd.directionWorseP },
        daDiff: c.vsProd.daDiff,
        eceDiff: c.vsProd.eceDiff,
        perBlock: c.vsProd.perBlock,
        byTrend: c.vsProd.byTrend,
        trading: c.trading.map((t) => ({ cost: t.cost, filter: t.filter, trades: t.sim.trades, totalNetPct: t.sim.totalNetPct, hitRate: t.sim.hitRate, maxDrawdownPct: t.sim.maxDrawdownPct })),
        confident: c.confident,
      })),
      range: s.range,
      detectors: s.detectors.map((d: DetectorEval) => ({ ...d, outcomeGain: { meanDiff: d.outcomeGain.meanDiff, p: d.outcomeGain.pValue } })),
      specialists: p.matrices.map((m) => ({ id: m.id, features: m.featureIds, dropped: m.dropped, available: m.available, coverage: m.coverage })),
      metaWeights: p.metaWeights.filter((w) => p.bounds.find((b) => b.block === w.block)?.role === (seg === "dev" ? "dev" : "holdout")),
    });
  }
  return {
    markdown: `${L.join("\n")}\n`,
    json: { version: 1, stage, generatedAt: new Date().toISOString(), prereg: pre, overview, detectors: detSummary, decisions, pairs: pairJson },
  };
}
