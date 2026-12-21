# Signal Backtest and Forecasting Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measure the live signal's historical accuracy per coin/tf and show it in the app. Add six candle-based tools, each evaluated on a dev/test split; only accepted ones enter the signal.

**Architecture:** Pure modules in `miniapp/src/live/` (`tools.ts`, `backtest.ts`, `stats.ts`) are shared by the app and a Node CLI (`miniapp/src/backtest/cli.ts`, run with `tsx`). A daily workflow commits `signal-stats.json` and `tool-report.json`. The app reads them like `crypto-oi.json`.

**Tech Stack:** TypeScript, vitest, React 19, tsx (new dev dependency of `miniapp`), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-21-signal-backtest-design.md`

## Global Constraints

- Horizons:

  | tf | bars ahead | horizon label | history (days) |
  |----|-----------:|---------------|---------------:|
  | 15m | 16 | 4h | 365 |
  | 1h | 24 | 24h | 730 |
  | 4h | 18 | 3d | 1095 |
  | 1d | 7 | 7d | 1460 |

- Verdict:
  - `edge` needs n ≥ 30, edge ≥ 0.02 and z = edge / sqrt(base·(1−base)/n) ≥ 1.96;
  - `none` when n ≥ 30 and those conditions fail;
  - `few` when n < 30;
  - the per-coin bucket is used when its n ≥ 30, otherwise the pooled one.
- Tool acceptance:
  - agreeing beats disagreeing by ≥ 3 pp on test, two-proportion z ≥ 1.96, n ≥ 100 on each side, and dev has the same sign;
  - `regime`: test edge +1 pp at z ≥ 1.96;
  - accepted tools enter the score with weight 10;
  - `ACCEPTED_TOOLS` starts empty and is changed only after the user sees the report.
- Dev/test split: 70 / 30 by time. Recent window: 90 days. Analysis window: 120 closed candles.
- History host: `https://data-api.binance.vision/api/v3/klines`, 1000 candles per request.
- All UI copy is Russian, in `miniapp/src/i18n/live-ru.ts`. Code and commits are in English.
- Node needs `NODE_USE_ENV_PROXY=1` for live runs in this sandbox.

## Review Focus

- A coin listed later than the history window (WIF, SUI, ARB, APT, PEPE): the pager must stop at the first empty page, and the stats must use what exists.
- The tool or stats file is missing or malformed: the app must render the signal exactly as today, with no stat line and no tools card errors.
- The `btc` tool for BTC itself: returns no vote (0), and its row is hidden.
- 1d `htf` needs weekly candles: the app must fetch 500 daily candles, otherwise weekly has fewer than 60 bars and the tool has no opinion.
- Lookup by the technical score must use the same accepted-tool set as the backtest that produced the file. The file stores `acceptedTools`. When it differs from the app's `ACCEPTED_TOOLS`, the app shows no stat line instead of a wrong one.

---

### Task 1: Tools module

**Files:**
- Create: `miniapp/src/live/tools.ts`, `miniapp/src/live/tools.test.ts`
- Modify: `miniapp/src/live/indicators.ts` (add `adx`), `miniapp/src/live/signal.ts`, `miniapp/src/live/signal.test.ts`

**Interfaces:**
- Produces:
  - `type ToolKey = "htf" | "regime" | "btc" | "flow" | "vprofile" | "divergence"` and `TOOL_KEYS`.
  - `adx(c: readonly Candle[], period = 14): number[]` (Wilder).
  - `toWeekly(daily: readonly Candle[]): Candle[]` (Monday 00:00 UTC buckets; the last bucket is closed only when it is complete).
  - `HIGHER_TF: Record<Tf, Tf | "1w">`.
  - `interface ToolInput { tf: Tf; candles: readonly Candle[]; higher: readonly Candle[] | null; btc: readonly Candle[] | null; isBtc: boolean }`. Candles are closed-only, and the caller cuts them at the evaluation time.
  - `interface ToolReading { key: ToolKey; vote: number; value: number; label: "up" | "down" | "flat" | "range" | "trend" | "none" | "bull" | "bear" }`.
  - `readTools(x: ToolInput): ToolReading[]`, always six entries. `regime` has vote 0 and label range/trend/none.
  - `const ACCEPTED_TOOLS: Partial<Record<Tf, readonly ToolKey[]>> = {}`.
  - In `signal.ts`, `scoreTf(a, d, tools?: { readings: readonly ToolReading[]; accepted: readonly ToolKey[] })`:
    - an accepted directional tool adds a reason `{ key, weight: 10, vote, value }`;
    - an accepted `regime` scales votes: range → trend and macd ×0.5, rsi and bands ×1.5; trend → the reverse; votes are clamped to ±1;
    - `ReasonKey` gains the tool keys.

- [ ] **Step 1: Write failing tests in `tools.test.ts`:**
  - `adx` is > 25 on a steady linear rise of 100 candles and < 20 on a ±0.5 % zigzag;
  - `toWeekly` makes 2 weeks from 14 daily candles starting on a Monday (o = first o, c = last c, h = max, l = min, volumes summed);
  - `htf` votes +1 when the higher candles trend up and 0 when `higher` has fewer than 60 candles;
  - `btc` votes 0 when `isBtc`, and > 0 on rising BTC candles;
  - `flow` votes +1 when the last 12 candles have a taker share of 0.65 against a 0.5 mean, and is clamped;
  - `vprofile` votes +0.5 when price sits 0.3 ATR above the bin with the most volume;
  - `divergence` votes −1 when price makes a higher high while RSI makes a lower high;
  - `readTools` returns 6 entries in `TOOL_KEYS` order.

  In `signal.test.ts`:
  - with `accepted = []` the score equals today's score;
  - an accepted `htf` +1 raises the score;
  - an accepted regime "range" halves the trend vote.
- [ ] **Step 2:** Run `npm test -w miniapp -- tools signal`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement.** Swing points for `divergence` reuse the ±3-bar pivot rule of `levels`, over the last 60 candles. `vprofile` bins quote volume by the candle's typical price `(h+l+c)/3`, and nodes are bins ≥ 1.5× the mean bin. `flow` is skipped (vote 0) when the 120-candle mean share is not finite.
- [ ] **Step 4:** Run `npm test -w miniapp`. Expected: PASS, all suites.
- [ ] **Step 5:** Commit: `feat(live): candle-based forecasting tools and tool-aware scoring`.

### Task 2: Backtest core

**Files:**
- Create: `miniapp/src/live/backtest.ts`, `miniapp/src/live/backtest.test.ts`

**Interfaces:**
- Consumes: `analyzeTf`, `scoreTf`, `readTools`, `toWeekly`, `HIGHER_TF`, `ACCEPTED_TOOLS`.
- Produces:
  - `HORIZONS: Record<Tf, { bars: number; label: string; days: number }>`.
  - `interface Sample { t: number; score: number; direction: Direction; grade: Grade; r: number; readings: ToolReading[]; baseScoreNoRegime: number }`.
  - `sampleSeries(tf, candles, higher, btc, isBtc, accepted): Sample[]`:
    - walks closed candles from index 119, step = `HORIZONS[tf].bars`, while `t+bars` exists;
    - the window is the last 120 candles;
    - higher and btc are cut to candles whose close time is ≤ the evaluation time (the higher window keeps up to 120).
  - `interface Bucket { n: number; hit: number; base: number; edge: number; avgMovePct: number; verdict: "edge" | "none" | "few"; recent: { n: number; hit: number; base: number } }`.
  - `bucketStats(samples: Sample[], all: Sample[], dir: "LONG"|"SHORT", nowMs: number): Bucket`. `base` comes from `all` (the share with r > 0, or r < 0 for SHORT).
  - `interface StatsFile { generatedAt: string; acceptedTools: Partial<Record<Tf, ToolKey[]>>; horizons: Record<Tf, string>; pooled: Partial<Record<Tf, DirGradeMap>>; coins: Record<string, Partial<Record<Tf, DirGradeMap>>>; errors: Record<string, string> }`, where `DirGradeMap = Partial<Record<"LONG"|"SHORT", Partial<Record<"moderate"|"strong", Bucket>>>>`.
  - `buildStats(byCoin: Record<string, Partial<Record<Tf, Sample[]>>>, nowMs, accepted, errors): StatsFile`.
  - `interface ToolEval { tool: ToolKey; tf: Tf; nAgree: number; nDisagree: number; hitAgree: number; hitDisagree: number; z: number; devSameSign: boolean; accepted: boolean }`.
  - `evaluateTools(byCoin, ...): { generatedAt: string; results: ToolEval[] }`:
    - the split is by sample time at the 70 % quantile of all sample times per tf;
    - a tool agrees when sign(vote) = direction sign, and disagrees when it is the opposite (0 is excluded);
    - for `regime` the "agree" fields hold the hit of signals rescored with the regime scaling (re-classified), and "disagree" holds the plain ones.
- [ ] **Step 1: Write failing tests:**
  - on 400 synthetic 1h candles, `sampleSeries` produces samples spaced 24 bars apart;
  - the first sample is at index 119, and `r` equals `close[i+24]/close[i]−1`;
  - `bucketStats`:
    - 100 LONG samples with 60 up against a 50 % base give hit 0.6, edge 0.1, z = 2.0, `edge`;
    - 25 samples give `few`;
    - 100 samples with hit 0.51 and base 0.5 give `none`;
    - `recent` counts only samples within 90 days of `nowMs`;
  - `evaluateTools`: a planted tool that agrees on 70 % winners against 45 % gives `accepted: true`, and a random one gives `accepted: false`.
- [ ] **Step 2:** Run `npm test -w miniapp -- backtest`. Expected: FAIL.
- [ ] **Step 3:** Implement. Precompute nothing across samples; correctness first. Task 4 measures the run time.
- [ ] **Step 4:** Run `npm test -w miniapp`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(live): backtest sampler, bucket stats and tool evaluation`.

### Task 3: History pager, CLI and workflow

**Files:**
- Create: `miniapp/src/backtest/history.ts`, `miniapp/src/backtest/history.test.ts`, `miniapp/src/backtest/cli.ts`, `.github/workflows/backtest.yml`
- Modify: `miniapp/package.json` (devDependency `tsx`, script `"backtest": "tsx src/backtest/cli.ts"`)

**Interfaces:**
- Produces:
  - `fetchHistory(symbol: string, interval: string, startMs: number, endMs: number, f: FetchFn, sleep): Promise<Candle[]>`:
    - pages forward with `startTime`/`limit=1000`;
    - stops on an empty page or past `endMs`;
    - deduplicates by `t`;
    - uses `parseBinanceKlines`;
    - pauses 250 ms between requests;
    - retries a failed request twice.
  - CLI: `npm run backtest -w miniapp -- --out-dir public/data`. For each coin it fetches 15m, 1h, 4h and 1d for the longest window its tfs need (1d covers weekly). It samples with the `ACCEPTED_TOOLS` of each tf and writes `signal-stats.json` and `tool-report.json`. If every coin fails, it exits 1 and writes nothing.
- [ ] **Step 1: Write failing tests:**
  - the pager over a fake fetch serving 2 500 candles in pages of 1000 returns 2 500 unique candles in 3 calls;
  - it stops at an empty first page (a coin not listed yet);
  - one failure followed by success is retried.
- [ ] **Step 2:** Run `npm test -w miniapp -- history`. Expected: FAIL.
- [ ] **Step 3:** Implement the pager and CLI. Add the workflow:
  - daily cron `17 3 * * *` and `workflow_dispatch`;
  - Node 22, `npm ci`, `npm run backtest -w miniapp -- --out-dir public/data`;
  - commit both files to `main` with a `[skip ci]`-free message `data: daily signal backtest`, using the same git user and retry-push pattern as `poll-signals.yml`;
  - `permissions: contents: write`; `concurrency` group `backtest`.
- [ ] **Step 4:** Run `npm test -w miniapp && npm run typecheck -w miniapp`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(backtest): history pager, CLI and daily workflow`.

### Task 4: First live run and report

- [ ] **Step 1:** Run `NODE_USE_ENV_PROXY=1 npm run backtest -w miniapp -- --out-dir public/data` and time it. Expected: it finishes in under 25 min, `errors` is empty or lists only real failures, and pooled n per tf is in the thousands for 15m and 1h.
- [ ] **Step 2:** Sanity-check the numbers. Base rates must be near 0.5 and no hit rate should exceed 0.7. A violation is a bug: investigate with superpowers:systematic-debugging.
- [ ] **Step 3:** If the run time exceeds 25 min, cache the per-window indicator arrays (rolling computation) before going on; the tests from Task 2 must stay green.
- [ ] **Step 4:** Commit both JSON files: `data: first signal backtest`.

### Task 5: App — stats line and tools card

**Files:**
- Create: `miniapp/src/live/stats.ts`, `miniapp/src/live/stats.test.ts`, `miniapp/src/components/live/ToolsCard.tsx`
- Modify:
  - `miniapp/src/live/api.ts` (`fetchDataFile<T>(name)`, generalising `fetchOiFile`);
  - `miniapp/src/hooks/useLiveMarket.ts`;
  - `miniapp/src/components/live/SignalCard.tsx`;
  - `miniapp/src/screens/LiveCryptoScreen.tsx`;
  - `miniapp/src/i18n/live-ru.ts`.

**Interfaces:**
- Produces:
  - `statFor(file: StatsFile | null, coinId: string, tf: Tf, techSignal: TfSignal, accepted: readonly ToolKey[]): { bucket: Bucket; scope: "coin" | "pool"; horizon: string } | null`:
    - returns null when the file is null, the signal is NEUTRAL, the bucket is missing, or `file.acceptedTools[tf]` differs from `accepted`;
    - uses the coin bucket when n ≥ 30, else the pooled one.
  - `toolEffect(report, tool, tf): ToolEval | null`.
  - `useCoinView` additionally returns:
    - `tools: Partial<Record<Tf, ToolReading[]>>` and `techSignals` (scored with `d = null`);
    - `stats: StatsFile | null` and `toolReport` (cached 1 h).
  - It fetches 1d with `limit 500`, and BTC candles of all tfs when the coin is not BTC. `signals` use the tools with `ACCEPTED_TOOLS[tf]`.
- [ ] **Step 1: Write failing tests in `stats.test.ts`:**
  - coin bucket with n 40 is used, with scope "coin";
  - coin bucket with n 10 falls back to "pool";
  - NEUTRAL gives null;
  - a mismatching `acceptedTools` gives null;
  - copy functions in `live-ru`:
    - `stat.edge(...)` gives «Исторически: верно в 58 % из 1 240 случаев (рынок сам — 52 %), в среднем +2,1 % за 24 ч»;
    - `stat.none("LONG", ...)` contains «не лучше рынка»;
    - `stat.few` gives «Мало истории для оценки».
- [ ] **Step 2:** Run `npm test -w miniapp -- stats`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `SignalCard` gets props `stat` and `statsByTf: Partial<Record<Tf, Verdict>>`:
    - with `none` the big label is «Нет преимущества» in `text-ink`, and the line below explains;
    - tf cells show «нет преим.» for `none`.
  - `ToolsCard` has one row per tool (the btc row is hidden for BTC):
    - reading text;
    - an agree / against / no-opinion dot relative to the selected signal;
    - the effect line from the report, or «не влияет на результат», muted, when not accepted;
    - «нет данных» when the report is missing.
  - Place the card under `SignalCard`.
- [ ] **Step 4:** Run `npm test -w miniapp && npm run build -w miniapp`. Expected: PASS.
- [ ] **Step 5:** Browser check with `vite preview` and Playwright (proxy launch options as before):
  - BTC 1h and PEPE 15m in both themes;
  - with the stats file removed: no errors and no stat line.
- [ ] **Step 6:** Commit: `feat(live): historical accuracy line and tools card`.

### Task 6: Derivatives history and docs

**Files:**
- Modify: `worker/src/crypto/oi-snapshot.ts`, `worker/src/index.ts`, `worker/tests/crypto-oi-snapshot.test.ts`, `README.md`

**Interfaces:**
- Produces: `appendDerivHistory(file: OiFile, path: string): Promise<number>`. It appends one JSON line per coin, `{t, coin, oiUsd, longShortRatio}`, skipping coins whose latest point is already present (same `t`).
- [ ] **Step 1:** Write a failing test: appending the same file twice writes the lines once, in a temp dir.
- [ ] **Step 2:** Run `npm test -w worker -- crypto-oi-snapshot`. Expected: FAIL.
- [ ] **Step 3:** Implement; call it in `index.ts` after `writeOiFile` with `data/crypto-deriv-history.jsonl`. Add the file to the poll workflow's commit paths if they are listed explicitly.
- [ ] **Step 4:** Run `npm run typecheck && npm test`. Expected: PASS.
- [ ] **Step 5:** README: a section «Точность сигнала и инструменты» covering the horizons, the verdicts, how tools are accepted and the daily workflow.
- [ ] **Step 6:** Commit: `feat(worker): keep derivatives history; docs`.

## Closing checks

- `npm ci && npm run typecheck && npm test && npm run build` at the root. Expected: all green.
- Push the branch, then report the tool report to the user and ask which tools to accept. That decision is theirs, per the spec.
