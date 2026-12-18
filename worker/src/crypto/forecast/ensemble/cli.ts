#!/usr/bin/env node
/**
 * Market regime detection + ensemble forecasting experiment (research only).
 *
 *   npm run crypto:ensemble -w worker -- run --stage dev [--detector hmm] [--horizons 1h,4h] [--assets BTC,ETH,SOL]
 *       blocks 1–4 only (the holdout blocks 5–6 are never computed)
 *   npm run crypto:ensemble -w worker -- run --stage holdout [--horizons …]
 *       requires docs/crypto-forecast/ensemble-prereg.json (rules, detector and primary candidate fixed in advance)
 *   npm run crypto:ensemble -w worker -- report --stage dev|holdout [--write]
 *       holdout --write also writes data/crypto-ensemble.json: per pair decision + an example view in the Mini App
 *       contract shape (last evaluated row; experimental, not read by the app)
 *
 * Inputs come from the same cache as the production training and the PR #6 experiments
 * (`.cache/crypto-history`, filled by `crypto:experiment -- prefetch`). Never touches
 * Polymarket files, never enables Crypto, never changes data/crypto-models.json.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FetchHttpClient } from "../../../utils/http.js";
import { createLogger } from "../../../utils/logger.js";
import { loadLayerSeries } from "../ext/layers.js";
import type { LoadContext } from "../ext/sources.js";
import { HORIZON_IDS, HORIZONS, type HorizonId } from "../horizons.js";
import { modelKey, type ModelsFile } from "../model-file.js";
import { barsFor, loadAssetHistory, REFERENCE_ASSET, type SourceBars } from "../train.js";
import { viewFromRun } from "./contract.js";
import { evaluateSegment, type SegmentEval } from "./evaluate.js";
import { DETECTORS, type DetectorId } from "./regime-detect.js";
import { decide, readPrereg, renderReport, type PairSummary } from "./report.js";
import { runPair } from "./pipeline.js";

const log = createLogger("crypto-ensemble");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
const DAY = 86_400_000;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0] ?? "run";
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const stage = (value("--stage") ?? "dev") as "dev" | "holdout";
  if (stage !== "dev" && stage !== "holdout") throw new Error("--stage dev|holdout");
  const assets = (value("--assets") ?? "BTC,ETH,SOL").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const horizons = (value("--horizons")?.split(",") ?? [...HORIZON_IDS]).filter((h): h is HorizonId => (HORIZON_IDS as readonly string[]).includes(h));
  const cacheDir = path.resolve(repoRoot, value("--cache") ?? ".cache/crypto-history");
  const outDir = path.join(cacheDir, "ensemble");
  const dataDir = path.resolve(repoRoot, process.env.DATA_DIR || "data");
  const prereqPath = path.resolve(repoRoot, "docs/crypto-forecast/ensemble-prereg.json");
  // The experiment is anchored to a fixed "now" so that dev and holdout see identical samples.
  const now = Number(value("--now") ?? "") || Date.parse("2026-12-18T00:00:00Z");
  const http = new FetchHttpClient({ timeoutMs: 30_000, retries: 5, baseDelayMs: 1500, maxDelayMs: 20_000, concurrency: 8, userAgent: "polybot-crypto-research/1.0" });
  const models = existsSync(path.join(dataDir, "crypto-models.json")) ? (JSON.parse(readFileSync(path.join(dataDir, "crypto-models.json"), "utf8")) as ModelsFile) : null;
  const baseUrl = process.env.CRYPTO_BINANCE_VISION_URL ?? "https://data-api.binance.vision";

  if (cmd === "run") {
    let detector = (value("--detector") ?? "hmm") as DetectorId;
    let maxBlock = 4;
    if (stage === "holdout") {
      const pre = readPrereg(prereqPath);
      detector = pre.detector;
      maxBlock = 6;
      log.info(`holdout: prereg ${pre.registeredAt}, detector ${detector}, primary ${pre.primary}`);
    }
    if (!DETECTORS.includes(detector)) throw new Error(`unknown detector ${detector}`);
    mkdirSync(outDir, { recursive: true });
    const specs = HORIZONS.filter((h) => horizons.includes(h.id));
    const all = [REFERENCE_ASSET, ...assets.filter((a) => a !== REFERENCE_ASSET)];
    const history = new Map<string, SourceBars>();
    for (const a of all) history.set(a, await loadAssetHistory({ http, baseUrl, assets: all, cacheDir, now }, a, specs, now));
    for (const spec of specs) {
      const started = Date.now();
      const peers: Record<string, ReturnType<typeof barsFor>> = {};
      for (const a of all) peers[a] = barsFor(history.get(a) as SourceBars, spec);
      const out: PairSummary[] = [];
      for (const a of assets) {
        const t0 = Date.now();
        const lc: LoadContext = { http, archive: { cacheDir, now, concurrency: 8 }, from: now - (spec.trainDays + 30) * DAY, to: now };
        const derivatives = await loadLayerSeries("derivatives", a, lc);
        const run = runPair({
          asset: a,
          spec,
          bars: peers[a] ?? [],
          refBars: a === REFERENCE_ASSET ? undefined : peers[REFERENCE_ASSET],
          peers,
          derivatives,
          now,
          productionDecision: models?.models[modelKey(a, spec.id)]?.decision ?? "baseline",
          detector,
          maxBlock,
        });
        const segments: Partial<Record<"dev" | "holdout", SegmentEval>> = {};
        const dev = evaluateSegment(run, "dev");
        if (dev) segments.dev = dev;
        if (maxBlock >= 6) {
          const ho = evaluateSegment(run, "holdout");
          if (ho) segments.holdout = ho;
        }
        out.push({
          asset: a,
          horizon: spec.id,
          barTf: spec.bar,
          samples: run.samples,
          period: run.period,
          bounds: run.bounds.map((b) => ({ ...b, to: Number.isFinite(b.to) ? b.to : null })),
          productionDecision: run.productionDecision,
          detector,
          matrices: run.matrices,
          fits: run.fits,
          metaWeights: run.metaWeights,
          memberSets: run.memberSets,
          derivativesErrors: derivatives.errors,
          segments,
          ...(maxBlock >= 6 ? { example: viewFromRun(run, readPrereg(prereqPath).primary, { ensemble: false, members: {} }) } : {}),
        });
        log.info(`${stage} ${a} ${spec.id}: ${run.rows.length} rows in ${Math.round((Date.now() - t0) / 1000)} s`);
      }
      writeFileSync(path.join(outDir, `${stage}-${spec.id}.json`), JSON.stringify({ generatedAt: Date.now(), stage, now, horizon: spec.id, pairs: out }));
      log.info(`${stage} horizon ${spec.id} done in ${Math.round((Date.now() - started) / 1000)} s`);
    }
    return;
  }

  if (cmd === "report") {
    const files = existsSync(outDir) ? readdirSync(outDir).filter((f) => f.startsWith(`${stage}-`) && f.endsWith(".json")) : [];
    const pairs: PairSummary[] = [];
    for (const f of files) pairs.push(...(JSON.parse(readFileSync(path.join(outDir, f), "utf8")) as { pairs: PairSummary[] }).pairs);
    if (pairs.length === 0) throw new Error(`нет результатов этапа ${stage}: сначала run --stage ${stage}`);
    const pre = stage === "holdout" ? readPrereg(prereqPath) : existsSync(prereqPath) ? readPrereg(prereqPath) : null;
    const decisions = stage === "holdout" && pre ? decide(pairs, pre) : null;
    const { markdown, json } = renderReport(stage, pairs, pre, decisions);
    if (argv.includes("--write")) {
      writeFileSync(path.resolve(repoRoot, `docs/crypto-forecast/ensemble-${stage}.md`), markdown);
      // Compact, 5 significant digits: the full tables are in the markdown report.
      const round = (_k: string, v: unknown) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(5)) : v);
      writeFileSync(path.join(dataDir, `crypto-ensemble-${stage}.json`), `${JSON.stringify(json, round)}\n`);
      if (stage === "holdout" && decisions) {
        // Mini App contract file: decision per pair + example view; the app keeps showing production forecasts.
        const views = pairs.map((p) => {
          const d = decisions.find((x) => x.asset === p.asset && x.horizon === p.horizon);
          const ex = p.example ? { ...p.example, ensemble: { ...p.example.ensemble, accepted: Boolean(d?.accepted) }, shownForecast: d?.accepted ? ("ensemble" as const) : ("production" as const) } : null;
          return { asset: p.asset, horizon: p.horizon, accepted: Boolean(d?.accepted), example: ex };
        });
        writeFileSync(path.join(dataDir, "crypto-ensemble.json"), `${JSON.stringify({ version: 1, status: "experimental", generatedAt: new Date().toISOString(), primary: pre?.primary, detector: pre?.detector, pairs: views }, null, 1)}\n`);
      }
      log.info(`written docs/crypto-forecast/ensemble-${stage}.md and data/crypto-ensemble-${stage}.json`);
    } else console.log(markdown);
    return;
  }

  throw new Error(`unknown command ${cmd}`);
}

main().catch((err) => {
  log.error(String(err instanceof Error ? (err.stack ?? err.message) : err));
  process.exit(1);
});
