# Crypto live terminal — design

Date: 2026-12-21. Status: approved by the user in chat ("делай так").

## Intent

The project pivots from Polymarket to crypto. The user opens the Mini App and
must see **current** (this-minute) prices, signals and analytics for ~20 coins:
pick a coin at the top, see everything about it below. The current crypto
section layout is rejected and is rebuilt from scratch. Polymarket is paused,
not deleted.

## Key constraint found

All crypto data is computed today by the GitHub Actions cron and shipped as
static JSON. GitHub throttles the `*/5` cron to one run every ~3–5 h, so the
app shows prices hours old. "This minute" is impossible in that architecture.

Verified 2026-12-21: these public endpoints answer the browser directly (CORS
allowed for `https://dmitrij057.github.io`):

- `data-api.binance.vision` (spot klines, 24h tickers, taker volume) — `*`
- `www.okx.com/api/v5` (swap tickers, funding, OI, long/short ratio) — echoes origin
- `api.hyperliquid.xyz/info` (POST, preflight OK) — `*`
- `api.exchange.coinbase.com` — `*`

## Approaches

1. **Client-side live data (chosen).** The Mini App fetches market data from
   the exchanges itself when opened and refreshes while open; indicators and
   signals are computed in the browser. Fresh to seconds, zero server cost.
   The user's own IP is used, so Binance's US geo-block (451) does not apply
   to the user, and binance.vision works everywhere anyway.
2. Own always-on backend (VPS / Cloudflare Worker cron) writing JSON every
   minute. Fresh, but needs hosting, keys and ops; overkill for one user.
3. Keep GitHub cron, make it faster. Impossible: GitHub throttles it.

## Goals

- 20 coins: BTC ETH SOL BNB XRP DOGE ADA AVAX LINK TRX SUI DOT LTC BCH NEAR
  APT ARB OP PEPE WIF (TON was planned but is delisted on Binance, OKX and
  Hyperliquid; replaced with TRX). All 20 verified on binance.vision spot,
  OKX USDT swap and Hyperliquid (PEPE is `kPEPE` there; prices ×1000).
- Top: horizontal coin strip — symbol, price, 24h %, coloured dot of the
  current signal. Tapping selects the coin.
- Below, for the selected coin:
  1. Header: price, 24h %, "обновлено N сек назад", source.
  2. **Signal card**: ЛОНГ / ШОРТ / НЕЙТРАЛЬНО, strength 0–100, 3 short
     reasons, per timeframe (15m / 1h / 4h) with one headline verdict.
  3. **Chart**: candles 15m / 1h / 4h / 1d, with EMA20/50 overlay and
     support/resistance levels.
  4. **Indicators**: trend (EMA20/50/200 alignment), RSI(14), MACD,
     ATR volatility %, volume vs average, Bollinger position, nearest
     support/resistance.
  5. **Derivatives** (OKX swap): funding rate (+ next funding time), open
     interest and its 24h change, long/short account ratio; Hyperliquid
     funding shown alongside when available.
  6. **Model forecast** (BTC/ETH/SOL only, from the existing worker JSON):
     shown only for horizons whose target time has not passed, labelled with
     its computation time. Other coins: block hidden.
- Auto-refresh every 15 s while the app is visible (tickers for the strip,
  full data for the selected coin); pause when hidden; manual pull/refresh
  button. Each block shows its own age; a failed source shows a clear error
  instead of stale numbers presented as live.
- Signals are rule-based and explainable: score = weighted votes of trend,
  momentum (RSI/MACD), volume, Bollinger/levels and derivatives (funding
  extreme as contrarian, OI rising with price as confirmation). Thresholds:
  |score| < 25 → НЕЙТРАЛЬНО; 25–50 moderate; > 50 strong. Disclaimer "не
  инвестиционный совет" stays.

## Non-goals (this iteration)

- Retraining ML models for the 17 new coins; porting the ML engine to the
  browser.
- Telegram push alerts for new signals (needs a server; later).
- Smart-money (Hyperliquid wallets) screen — hidden from the new layout.
- Deleting Polymarket code, worker or workflows.

## Anti-goals

- Showing hours-old numbers as if live.
- A wall of cards with no clear "what does this coin look like right now".

## Navigation

Bottom nav keeps only **Крипто** and **Профиль**; Crypto is the default tab.
Polymarket tabs are hidden behind a single feature flag (code kept). The old
crypto screens (forecast detail, context, wallets, signal history) are no
longer reachable from the new screen.

## How (builder's calls, stated)

- Pure TS module `miniapp/src/live/` : exchange clients (fetch + timeout +
  fallback Binance→OKX for candles), indicator maths, signal scoring. Pure
  functions get vitest unit tests (vitest added to the miniapp workspace).
- React: one `LiveCryptoScreen` with `CoinStrip`, `SignalCard`,
  `PriceChart` (SVG, no chart library), `IndicatorsCard`,
  `DerivativesCard`, `ForecastCard`; hook `useLiveMarket(coin)` handles
  polling and visibility.
- Existing dark glass style, Russian i18n strings in `i18n`.
- Worker crypto job keeps running unchanged (it feeds the BTC/ETH/SOL
  forecast JSON).
