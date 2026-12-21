# Signal backtest and forecasting tools — design

Date: 2026-12-21. Status: approach approved by the user in chat ("Да"), spec
awaiting review.

## Intent

The user wants "more accurate forecasts". Findings before designing:

- The worker ML forecast (BTC/ETH/SOL) has 51–53 % directional accuracy at
  5m–4h and does not beat base rates at 24h/7d.
- Extra data layers (derivatives, orderflow, on-chain, macro, news,
  smart money) were already tested as features; none passed the
  Holm-corrected validation for any of the 18 asset × horizon pairs.
- The rule-based LONG/SHORT signal the user sees in the live terminal has
  **never been measured**.

So this spec builds the measurement first, and on top of it a set of new
forecasting tools. Each tool is evaluated by the same harness and enters the
signal only if it measurably improves accuracy out of sample (the user:
"инструменты которые влияют на результат").

The user holds positions from a few hours to several days depending on the
signal, so each timeframe gets its own evaluation horizon.

## Horizons

| Signal tf | Horizon | Bars ahead | History used |
|-----------|---------|-----------:|--------------|
| 15m | 4 h | 16 | last 365 days |
| 1h | 24 h | 24 | last 2 years |
| 4h | 3 days | 18 | last 3 years |
| 1d | 7 days | 7 | last 4 years (or since listing) |

## What is measured

The signal is the existing `scoreTf(analyzeTf(tf, window), null)` from
`miniapp/src/live/` — the same code the app runs, imported, not copied.
History has no free funding / OI series, so derivatives drop out
(`d = null`); the backtest measures the **technical** score (trend, RSI,
MACD, volume, bands). The app computes this technical score as well, to
look up the matching statistic, while still displaying the full live score.

Sampling: for each coin and tf, walk the closed candles; at every
`H`-th bar (H = bars ahead, so outcomes do not overlap) take the last 120
closed candles as the window, compute the signal, and the forward return
`r = close[t+H] / close[t] − 1`.

Per bucket `(coin, tf, direction ∈ {LONG, SHORT}, grade ∈ {moderate, strong})`
and the pooled bucket over all coins `(tf, direction, grade)`:

- `n` — samples;
- `hit` — share where the price moved in the signal's direction
  (`r > 0` for LONG, `r < 0` for SHORT);
- `base` — the same share over **all** samples of that coin/tf
  (or pool), regardless of signal: "what you get by always going long"
  (for SHORT, always short). This keeps a bull market from passing for skill;
- `edge = hit − base`;
- `avgMovePct` — mean of `r` signed in the signal's direction, in %;
- `recent` — the same `n` / `hit` / `base` over the last 90 days only,
  to spot decay;
- `verdict`:
  - `edge` when `n ≥ 30`, `edge ≥ 0.02` and
    `z = edge / sqrt(base·(1−base)/n) ≥ 1.96`;
  - `none` when `n ≥ 30` and those conditions fail;
  - `few` when `n < 30`.

NEUTRAL signals are not scored.

## Output

`miniapp/public/data/signal-stats.json`:

```json
{
  "generatedAt": "2026-12-22T03:10:00Z",
  "horizons": { "15m": "4h", "1h": "24h", "4h": "3d", "1d": "7d" },
  "pooled": { "1h": { "LONG": { "strong": { "n": 1240, "hit": 0.58, "base": 0.52, "edge": 0.06, "avgMovePct": 2.1, "verdict": "edge", "recent": { "n": 60, "hit": 0.55, "base": 0.5 } } } } },
  "coins": { "BTC": { "1h": { "LONG": { "strong": { "...": "same shape" } } } } },
  "errors": { "WIF": "4h: fetch failed" }
}
```

## Where it runs

- A script in the `miniapp` workspace (so it imports `src/live/*.ts`
  directly), run with `tsx`: `npm run backtest -w miniapp`.
- History comes from `data-api.binance.vision` klines (1000 per request,
  paged backwards; about 1 300 requests per run, with a short pause between
  requests). Binance's main API answers 451 to GitHub runners; this host
  works there.
- New workflow `backtest.yml`: daily cron, plus manual run. It writes the
  JSON and commits it to `main`; the existing deploy publishes it. A coin
  that fails is recorded in `errors` and the rest still publishes; if every
  coin fails, nothing is committed.

## App changes

- `useCoinView` loads `signal-stats.json` (cached for 1 h, like the OI file).
- `SignalCard` adds one line under the strength, for the selected tf:
  - with `edge`: «Исторически: верно в 58 % из 1 240 случаев (рынок сам — 52 %), в среднем +2,1 % за 24 ч»;
  - with `none`: the big label becomes **«Нет преимущества»** (neutral
    colour); the line reads «Правила дают лонг, но на истории за 24 ч он не
    лучше рынка (54 % против 52 %, 1 240 случаев)»;
  - with `few`: «Мало истории для оценки»;
  - stats missing or still loading: no line.
- The per-coin bucket is used when its `n ≥ 30`, otherwise the pooled one
  with «по всем монетам» appended.
- The four tf cells show «нет преим.» instead of Лонг/Шорт when that tf's
  verdict is `none`.
- Copy lives in `i18n/live-ru.ts`.

## New tools

Only tools computable from Binance klines qualify, because only those can be
checked on years of history. Each lives in `miniapp/src/live/tools.ts` as a
pure function of the candles (plus BTC candles where noted). Each tool
returns a vote from −1 (bearish) to +1 (bullish), or 0 when it has no
opinion, and a short reason for the UI.

| Tool | Inputs | Vote |
|------|--------|------|
| `htf` — higher timeframe | Next tf up (15m→1h, 1h→4h, 4h→1d, 1d→weekly built from daily). | Trend of that tf: up +1, down −1, flat 0. |
| `regime` — trend vs range | ADX(14) of the same tf. | Not a direction. In a range (ADX < 20) it scales the trend and MACD votes by 0.5 and the RSI and bands votes by 1.5. In a trend (ADX > 25) the opposite. |
| `btc` — BTC as leader | BTC candles of the same tf (not used for BTC itself). | BTC's technical score / 100. |
| `flow` — taker flow | Taker-buy share of quote volume over the last 12 candles, against its own 120-candle mean. | (share − mean) / 0.05, clamped to ±1. |
| `vprofile` — volume levels | Volume-by-price over the last 120 candles, 24 bins. | +0.5 within 0.5 ATR above a high-volume node, −0.5 within 0.5 ATR below one. |
| `divergence` — RSI divergence | The last two swing highs and lows on price and RSI. | Bearish divergence −1, bullish +1. |

### Evaluation

- The history is split by time: the first 70 % is dev, the last 30 % is test.
- For each tool, on base signals that are not NEUTRAL:
  - compare the hit rate where the tool **agrees** with the signal against
    the rate where it **disagrees** (for `regime`: the score with the
    scaling against the score without it);
  - do this per tf, pooled over the coins.
- A tool is **accepted** for a tf when, on test, agreeing signals beat
  disagreeing ones by at least 3 pp, with a two-proportion z ≥ 1.96 and
  n ≥ 100 on each side, and the dev split points the same way.
  `regime` is accepted when it raises the test edge by at least 1 pp at
  z ≥ 1.96.
- The report goes to `miniapp/public/data/tool-report.json`, with per tool
  and tf: n, hit when agreeing, hit when disagreeing, z, and accepted yes/no.
- Accepted tools join the score as reasons of weight 10 (`regime` as its
  scaling). The list is a constant, `ACCEPTED_TOOLS` in `tools.ts`. It is
  changed by a commit after the user sees the report, not automatically, so
  the signal does not shift day to day on noise.
- The daily backtest then measures the final signal (base plus accepted
  tools), and that is the statistic the app shows.

### In the app

New card «Инструменты» under the signal card, for the selected coin and tf.
It has one row per tool with:

- its reading, e.g. «Старший ТФ (4 ч): тренд вверх»;
- whether it agrees with the signal;
- its measured effect, e.g. «когда согласен: верно 61 % против 49 %»;
- for a tool that did not pass: muted, with «не влияет на результат»,
  so the user sees what was tried.

## Data collection for later

The worker already fetches funding, OI and long/short every cron run. It
will also append them to `data/crypto-deriv-history.jsonl`, so derivatives
can be evaluated with this harness once months of history exist.

## Out of scope

- Liquidations and orderbook (no free history).
- ML model extension to 20 coins.
- Entry / stop / target levels.

## Testing

- Unit tests:
  - the sampler: non-overlapping steps, forward return, window size;
  - bucket statistics: hit, base, edge, the z-test and verdict thresholds;
  - recent-window filtering;
  - the kline pager, against a fake HTTP;
  - each tool: hand-built candle series with a known vote (higher-tf trend,
    ADX range vs trend, taker share, volume node, divergence);
  - acceptance rule thresholds;
  - the stats lookup used by the UI: per-coin vs pooled fallback, the
    technical-score bucket;
  - SignalCard copy for the three verdicts, and the tools card rows.
- One manual live run here, to check the request count, the run time and
  that the numbers look sane before enabling the cron.
