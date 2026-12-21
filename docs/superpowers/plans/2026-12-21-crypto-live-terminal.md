# Crypto Live Terminal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the crypto section of the Mini App with a live terminal: 20-coin strip on top, live signal + chart + indicators + derivatives + model forecast for the selected coin below, all fetched from exchanges in the browser.

**Architecture:** A pure TS layer `miniapp/src/live/` (coins, exchange clients with injectable `fetch`, indicator maths, signal scoring) is unit-tested with vitest. React hooks poll it (15 s selected coin, 15 s tickers, 60 s strip signals) and pause when the page is hidden. New `LiveCryptoScreen` + components render it; Polymarket tabs are hidden behind a flag.

**Tech Stack:** React 19, Vite 8, Tailwind 4, motion, TypeScript 7, vitest (new in miniapp).

**Spec:** `docs/superpowers/specs/2026-12-21-crypto-live-terminal-design.md`

## Global Constraints

- Coins (order fixed): BTC ETH SOL BNB XRP DOGE ADA AVAX LINK TRX SUI DOT LTC BCH NEAR APT ARB OP PEPE WIF. Binance `<C>USDT`, OKX swap `<C>-USDT-SWAP`, OKX spot `<C>-USDT`, Hyperliquid `<C>` except PEPE → `kPEPE` (price ×1000, divide by 1000).
- Endpoints: `https://data-api.binance.vision/api/v3/{klines,ticker/24hr}`, `https://www.okx.com/api/v5/{market/candles,market/tickers,public/funding-rate,public/open-interest,rubik/stat/contracts/open-interest-history,rubik/stat/contracts/long-short-account-ratio-contract}`, `POST https://api.hyperliquid.xyz/info {"type":"metaAndAssetCtxs"}`.
- Funding is shown normalised to 8 h: OKX `rate × 8 / intervalH` (interval = (nextFundingTime − fundingTime)/1h), Hyperliquid `funding × 8` (hourly).
- Signal thresholds: |score| < 25 → NEUTRAL; 25–50 moderate; > 50 strong. Funding extreme: ≥ 0.0005 (8h) bearish, ≤ −0.0003 bullish.
- Refresh: 15 s while visible; pause on `document.hidden`; refresh immediately on return.
- All UI copy in Russian, in `miniapp/src/i18n/live-ru.ts`. Disclaimer «Не инвестиционный совет».
- Every block shows its data age; on fetch failure show an error state, never old numbers labelled live.
- Model forecast: BTC/ETH/SOL only, from `crypto-forecast.json`, horizons with `status === "ok"` and `target > now`; `p` order is `[down, flat, up]`.

## Review Focus

1. One exchange blocked/down (e.g. Binance 451) → candles fall back to OKX, block names the source; if all fail, error state. Tested in Task 3.
2. Fast coin switching → a slow response for the old coin must not overwrite the new coin's data. Guarded by `latestOnly` (Task 5) with a test.
3. Tiny prices (PEPE ~0.00001) → formatted with ≥ 4 significant digits, not `0,00`. `formatPrice` test in Task 1.
4. Still-open last candle → signals use closed candles only; chart shows the live one. Test in Task 2 (`closedOnly`).
5. Telegram minimised and resumed after minutes → no burst of queued requests, one immediate refresh. `usePolling` (Task 5).

---

### Task 1: vitest, coin list, formatting

**Files:**
- Modify: `miniapp/package.json` (add `vitest` devDependency, script `"test": "vitest run"`), root `package.json` test script → run both workspaces
- Create: `miniapp/src/live/coins.ts`, `miniapp/src/live/types.ts`, `miniapp/src/live/format.ts`
- Test: `miniapp/src/live/coins.test.ts`, `miniapp/src/live/format.test.ts`

**Interfaces — Produces:**
```ts
// coins.ts
export interface Coin { id: string; binance: string; okxSwap: string; okxSpot: string; hl: string; hlScale: number }
export const COINS: readonly Coin[];
export function coinById(id: string): Coin | undefined;
// types.ts
export type Tf = "15m" | "1h" | "4h" | "1d";
export interface Candle { t: number; o: number; h: number; l: number; c: number; quoteVol: number; takerBuyQuoteVol: number | null; closed: boolean }
export interface Ticker { coin: string; price: number; change24hPct: number; quoteVol24h: number }
export interface Sourced<T> { value: T; source: "binance" | "okx" | "hyperliquid"; fetchedAt: number }
export interface Derivatives { funding8h: number | null; nextFundingTime: number | null; hlFunding8h: number | null; oiUsd: number | null; oiChange24hPct: number | null; longShortRatio: number | null; fetchedAt: number; errors: string[] }
// format.ts
export function formatPrice(v: number | null): string; // ≥4 significant digits, ru decimal comma, thousands separated
export function formatCompactUsd(v: number | null): string; // "1,45 млрд $", "320 млн $"
export function formatAge(fromMs: number, nowMs: number): string; // "3 сек", "2 мин", "1 ч"
```

- [ ] Step 1: tests — `COINS.length === 20`; ids in the Global Constraints order; `coinById("PEPE")` → `{hl:"kPEPE", hlScale:1000}`; `coinById("TON") === undefined`. `formatPrice(45929.53) === "45 929,53"`, `formatPrice(0.0000123456) === "0,00001235"`, `formatPrice(1.23456) === "1,2346"`, `formatPrice(null) === "—"`; `formatCompactUsd(1_447_240_285) === "1,45 млрд $"`; `formatAge(0, 3_000) === "3 сек"`, `formatAge(0, 125_000) === "2 мин"`.
- [ ] Step 2: `npm test -w miniapp` → FAIL (modules missing).
- [ ] Step 3: implement. Thousands separator: narrow no-break space is fine if the test uses `toLocaleString("ru-RU")` output; pin to what `Intl` produces and write the expected strings with `\u00a0`/`\u202f` accordingly.
- [ ] Step 4: `npm test -w miniapp` → PASS.
- [ ] Step 5: commit `miniapp: live crypto coin list, formatting and vitest`.

### Task 2: indicators and per-timeframe analysis

**Files:** Create `miniapp/src/live/indicators.ts`; Test `miniapp/src/live/indicators.test.ts`

**Interfaces — Produces:**
```ts
export function ema(values: readonly number[], period: number): number[];   // NaN until period-1, seeded with SMA
export function rsi(closes: readonly number[], period?: number): number[];  // Wilder, default 14
export function macd(closes: readonly number[]): { macd: number[]; signal: number[]; hist: number[] }; // 12/26/9
export function atr(c: readonly Candle[], period?: number): number[];       // Wilder, default 14
export function bollinger(closes: readonly number[], period?: number, k?: number): { mid: number[]; upper: number[]; lower: number[] }; // 20, 2
export function levels(c: readonly Candle[], price: number): { support: number | null; resistance: number | null }; // swing pivots, 3 bars each side; nearest below / above price
export function closedOnly(c: readonly Candle[]): Candle[];
export interface TfAnalysis { tf: Tf; last: number; trend: "up" | "down" | "flat"; ema20: number; ema50: number; rsi: number; macdHist: number; macdHistPrev: number; atrPct: number; bbPos: number; volRatio: number | null; lastBodySign: -1 | 0 | 1; support: number | null; resistance: number | null; change24hPct: number | null }
export function analyzeTf(tf: Tf, candles: readonly Candle[]): TfAnalysis | null; // null if < 60 closed candles
```
Trend: `up` if last > ema20 > ema50, `down` if last < ema20 < ema50, else `flat`. `bbPos` = (last − lower)/(upper − lower). `volRatio` = last closed quoteVol / mean of previous 20 (null if fewer). All computed on `closedOnly(candles)`.

- [ ] Step 1: tests — `ema([1..10],3)` last ≈ 9 (linear series → lag 1); `rsi` of strictly rising 30 closes → 100, strictly falling → 0; `macd` of a constant series → hist all 0 after warm-up; `bollinger` of constant → upper === lower === mid; `levels` on a hand-made V (low 90 at index 10 among highs ~100, price 95) → support 90; `analyzeTf` on 59 candles → null; on a rising 200-candle series → trend "up"; a candle with `closed:false` and a huge close is ignored by `analyzeTf` (`last` equals the previous close).
- [ ] Step 2: run → FAIL. Step 3: implement. Step 4: run → PASS.
- [ ] Step 5: commit `miniapp: indicator maths for live crypto`.

### Task 3: exchange clients

**Files:** Create `miniapp/src/live/api.ts`; Test `miniapp/src/live/api.test.ts` (fixtures inline, copied from real responses).

**Interfaces — Produces:**
```ts
export type FetchFn = typeof fetch;
export function parseBinanceKlines(raw: unknown, nowMs: number): Candle[];   // closed = closeTime < nowMs; quoteVol = [7], takerBuyQuoteVol = [10]
export function parseOkxCandles(raw: unknown): Candle[];                      // data newest-first → sort asc; closed = confirm === "1"; quoteVol = volCcyQuote [7]; takerBuyQuoteVol null
export function parseBinanceTickers(raw: unknown): Ticker[];                  // only COINS symbols, coin = id
export function parseOkxFunding(raw: unknown): { funding8h: number; nextFundingTime: number } | null;
export function oiChangePct(rows: unknown): number | null;                    // OKX OI history rows [ts, oi, oiCcy, oiUsd], newest first; change of oiUsd vs row 24 h earlier
export function fetchCandles(coin: Coin, tf: Tf, f?: FetchFn, limit?: number): Promise<Sourced<Candle[]>>; // binance → okx; throws Error listing both failures
export function fetchTickers(f?: FetchFn): Promise<Sourced<Ticker[]>>;       // binance batch `symbols=[...]`; fallback OKX spot tickers (`last`, `open24h`, `volCcy24h`)
export function fetchDerivatives(coin: Coin, f?: FetchFn): Promise<Derivatives>; // allSettled over funding, OI, OI history (period=1H, limit=25), L/S ratio (period=1H, limit=1), HL ctx; failures → errors[]
```
Every request: `AbortController` timeout 8 s, non-2xx or OKX `code !== "0"` → throw. OKX bar names: 15m→`15m`, 1h→`1H`, 4h→`4H`, 1d→`1Dutc`. Default limit 300.

- [ ] Step 1: tests — parse fixtures for each parser (values from real samples: BTC funding `0.0000351718284464`, fundingTime 1797868800000, next 1797897600000 → interval 8h → funding8h equals the rate); `fetchCandles` with a fake fetch returning 451 for binance and an OKX fixture → `source === "okx"`; both failing → rejects with message containing `binance` and `okx`; `fetchDerivatives` with OKX funding failing → `funding8h === null`, `errors.length === 1`, other fields filled; HL PEPE funding uses `kPEPE`.
- [ ] Step 2: run → FAIL. Step 3: implement. Step 4: run → PASS.
- [ ] Step 5: commit `miniapp: browser exchange clients with fallback`.

### Task 4: signal scoring

**Files:** Create `miniapp/src/live/signal.ts`; Test `miniapp/src/live/signal.test.ts`

**Interfaces — Produces:**
```ts
export type Direction = "LONG" | "SHORT" | "NEUTRAL";
export type Grade = "weak" | "moderate" | "strong";
export interface Reason { key: "trend" | "rsi" | "macd" | "volume" | "bands" | "funding" | "oi"; vote: number; weight: number; value: number }
export interface TfSignal { tf: Tf; score: number; direction: Direction; strength: number; grade: Grade; reasons: Reason[] }
export function scoreTf(a: TfAnalysis, d: Derivatives | null): TfSignal;
export function headline(signals: Partial<Record<Tf, TfSignal>>): TfSignal & { topReasons: Reason[] };
```
Components (vote ∈ [−1, 1], weight): trend 30 (up +1, down −1, flat: sign(last−ema50)·0.5); momentum 25 split as rsi 12.5 (≥70 → −0.5, ≤30 → +0.5, else (rsi−50)/20) and macd 12.5 (sign(hist)·(|hist| > |histPrev| ? 1 : 0.5)); volume 15 (volRatio > 1 → lastBodySign·min(1,(volRatio−1)/1.5), else 0); bands 10 (bbPos ≥ 0.95 → −0.5, ≤ 0.05 → +0.5, else 0); funding 10 (thresholds in Global Constraints, ±1); oi 10 (oiChange24hPct > 3 → 0.5·sign(change24hPct), < −3 → −0.25·sign(change24hPct), else 0). Missing inputs drop their weight from the denominator. `score = 100·Σ(w·v)/Σw`, rounded. Direction/grade from Global Constraints thresholds (grade `weak` below 25). Headline: weights 15m 0.2, 1h 0.35, 4h 0.45 over present tfs, renormalised; `topReasons` = 1h reasons (else 4h) sorted by |w·v| desc, first 3, only those whose sign matches the headline direction (or all if NEUTRAL).

- [ ] Step 1: tests — bullish analysis (trend up, rsi 60, hist rising positive, volRatio 2 green, bbPos 0.5) with no derivatives → LONG, score > 50, grade strong; same with funding8h 0.001 → score lower than without; mirrored bearish → SHORT; all-zero votes → NEUTRAL score 0; headline of {15m:+80, 1h:0, 4h:−40} → round(0.2·80 − 0.45·40)= −2 → NEUTRAL; missing 15m renormalises.
- [ ] Step 2: run → FAIL. Step 3: implement. Step 4: run → PASS.
- [ ] Step 5: commit `miniapp: explainable live crypto signal scoring`.

### Task 5: polling hooks

**Files:** Create `miniapp/src/live/latest.ts`, `miniapp/src/hooks/usePolling.ts`, `miniapp/src/hooks/useLiveMarket.ts`; Test `miniapp/src/live/latest.test.ts`

**Interfaces — Produces:**
```ts
// latest.ts — race guard
export function latestOnly(): <T>(p: Promise<T>) => Promise<T | typeof STALE>;
export const STALE: unique symbol;
// usePolling.ts
export function usePolling(fn: () => Promise<void>, intervalMs: number, deps: unknown[]): { refresh: () => void };
// useLiveMarket.ts
export interface CoinView { coin: Coin; candles: Partial<Record<Tf, Sourced<Candle[]>>>; analyses: Partial<Record<Tf, TfAnalysis>>; signals: Partial<Record<Tf, TfSignal>>; headline: ReturnType<typeof headline> | null; derivatives: Derivatives | null; error: string | null; loading: boolean }
export function useTickers(): { tickers: Map<string, Ticker>; fetchedAt: number | null; error: string | null };      // 15 s
export function useStripSignals(): Map<string, Direction>;   // 1h candles for all 20 coins, 60 s, concurrency 4
export function useCoinView(coinId: string): CoinView & { refresh: () => void }; // 15 s: candles 15m/1h/4h/1d + derivatives
```
`usePolling`: runs `fn` immediately and every `intervalMs` while `!document.hidden`; never overlaps runs; on `visibilitychange` to visible runs once immediately. `useCoinView` wraps each round in `latestOnly` so a resolved round for a previous coin is dropped.

- [ ] Step 1: test — two calls through one `latestOnly()` guard, first resolves after second → first returns `STALE`, second its value.
- [ ] Step 2: run → FAIL. Step 3: implement all three files. Step 4: run → PASS; `npm run typecheck -w miniapp` → no errors.
- [ ] Step 5: commit `miniapp: live polling hooks`.

### Task 6: screen and components

**Files:** Create `miniapp/src/i18n/live-ru.ts`, `miniapp/src/screens/LiveCryptoScreen.tsx`, `miniapp/src/components/live/{CoinStrip,SignalCard,PriceChart,IndicatorsCard,DerivativesCard,ForecastCard}.tsx`; Modify `miniapp/src/i18n/ru.ts` (export `live`).

Layout top→bottom as in the spec: sticky `CoinStrip` (horizontal scroll, selected chip highlighted, dot colour yes/no/muted by strip direction, price + 24h % from tickers); header (price, 24h %, «обновлено N сек назад» ticking each second, source); `SignalCard` (headline direction big, strength bar 0–100, grade, 3 reasons as sentences from `live-ru`, row of 15m/1h/4h mini-verdicts); `PriceChart` (SVG candles of chosen tf, tf chips 15m/1h/4h/1d, last 80 candles, EMA20/EMA50 lines, dashed support/resistance, live last candle); `IndicatorsCard` (for selected chart tf: trend, RSI, MACD, ATR %, volume ×, Bollinger position, support/resistance, each with a one-word colour verdict); `DerivativesCard` (funding 8h % + countdown to next, HL funding, OI $ + 24h %, long/short ratio; per-field «нет данных»); `ForecastCard` (only BTC/ETH/SOL with valid horizons: horizon, ↑/→/↓ probabilities, range, computed-at time); disclaimer. Existing `glass`, `SectionTitle`, `Chips`, `Skeleton`, `Empty` reused. Persist selected coin and chart tf in `localStorage` (`live.coin`, `live.tf`).

- [ ] Step 1: implement components and screen.
- [ ] Step 2: `npm run typecheck -w miniapp && npm run build -w miniapp` → success.
- [ ] Step 3: commit `miniapp: live crypto terminal screen`.

### Task 7: navigation, verification, docs

**Files:** Modify `miniapp/src/App.tsx`, `miniapp/src/components/BottomNav.tsx`, `README.md` (new section «Крипто-терминал (live)» at top of crypto part, note Polymarket paused).

- `const POLYMARKET_ENABLED = false` in `App.tsx`; BottomNav receives the tab list; when false tabs = crypto, profile; initial tab `crypto`; crypto tab renders `LiveCryptoScreen` (old `CryptoScreen` kept in the codebase, unreachable). Forecast file loaded via existing `useCryptoData(tab === "crypto")`.
- [ ] Step 1: implement.
- [ ] Step 2: `npm test && npm run typecheck && npm run build` from repo root → all pass.
- [ ] Step 3: run `vite preview`, open in Playwright (Chromium through the sandbox proxy), screenshot BTC and PEPE at 390×844; check console has no errors and the strip shows 20 coins with prices.
- [ ] Step 4: commit `miniapp: crypto-first navigation, Polymarket hidden` and push branch.
