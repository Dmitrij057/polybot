#!/usr/bin/env node
/**
 * Source probe: one or two real requests per candidate data source; prints a JSON
 * report (HTTP status, latency, freshness, history depth). Used to decide which
 * sources the forecasting engine can rely on — here and on GitHub Actions runners.
 *   npm run crypto:probe -w worker [-- --out report.json]
 */
import { writeFileSync } from "node:fs";

type Summary = Record<string, string | number | boolean | null>;
interface Probe {
  id: string;
  group: string;
  url: string;
  method?: "GET" | "POST" | "HEAD";
  body?: unknown;
  /** Extracts what the probe is about (depth, freshness, fields). */
  summarize?: (data: unknown, text: string) => Summary;
}

const iso = (ms: number | null | undefined): string | null => (ms && Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number | null => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const span = (times: Array<number | null>): Summary => {
  const t = times.filter((x): x is number => x !== null).sort((a, b) => a - b);
  return { rows: t.length, first: iso(t[0]), last: iso(t[t.length - 1]) };
};
const day = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
const month = (m: number) => {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - m);
  return d.toISOString().slice(0, 7);
};
const HL = "https://api.hyperliquid.xyz/info";

const PROBES: Probe[] = [
  // ---- Binance ----
  { id: "binance-spot-klines", group: "Binance", url: "https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=5m&limit=3" },
  { id: "binance-futures-premium", group: "Binance", url: "https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT" },
  { id: "binance-futures-lsratio", group: "Binance", url: "https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=5m&limit=5" },
  {
    id: "binance-vision-klines-1d-from-2017",
    group: "Binance",
    url: "https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&startTime=1500000000000&limit=1000",
    summarize: (d) => ({ ...span(arr(d).map((r) => num(arr(r)[0]))), takerField: arr(arr(d)[0]).length >= 10 }),
  },
  { id: "binance-vision-depth", group: "Binance", url: "https://data-api.binance.vision/api/v3/depth?symbol=BTCUSDT&limit=100", summarize: (d) => ({ bids: arr(obj(d).bids).length, asks: arr(obj(d).asks).length }) },
  { id: "binance-vision-aggtrades", group: "Binance", url: "https://data-api.binance.vision/api/v3/aggTrades?symbol=BTCUSDT&limit=1000", summarize: (d) => span(arr(d).map((r) => num(obj(r).T))) },
  { id: "binance-archive-spot-5m", group: "Binance", method: "HEAD", url: `https://data.binance.vision/data/spot/daily/klines/BTCUSDT/5m/BTCUSDT-5m-${day(2)}.zip` },
  { id: "binance-archive-futures-metrics", group: "Binance", method: "HEAD", url: `https://data.binance.vision/data/futures/um/daily/metrics/BTCUSDT/BTCUSDT-metrics-${day(2)}.zip` },
  { id: "binance-archive-futures-funding", group: "Binance", method: "HEAD", url: `https://data.binance.vision/data/futures/um/monthly/fundingRate/BTCUSDT/BTCUSDT-fundingRate-${month(1)}.zip` },
  { id: "binance-archive-futures-klines", group: "Binance", method: "HEAD", url: `https://data.binance.vision/data/futures/um/daily/klines/BTCUSDT/5m/BTCUSDT-5m-${day(2)}.zip` },
  // ---- Bybit ----
  { id: "bybit-tickers", group: "Bybit", url: "https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT", summarize: (d) => ({ retCode: num(obj(d).retCode), msg: String(obj(d).retMsg ?? "") }) },
  {
    id: "bybit-oi-history",
    group: "Bybit",
    url: "https://api.bybit.com/v5/market/open-interest?category=linear&symbol=BTCUSDT&intervalTime=5min&limit=200",
    summarize: (d) => span(arr(obj(obj(d).result).list).map((r) => num(obj(r).timestamp))),
  },
  { id: "bybit-long-short", group: "Bybit", url: "https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=BTCUSDT&period=5min&limit=500", summarize: (d) => span(arr(obj(obj(d).result).list).map((r) => num(obj(r).timestamp))) },
  // ---- OKX ----
  { id: "okx-open-interest", group: "OKX", url: "https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP", summarize: (d) => ({ code: String(obj(d).code ?? ""), rows: arr(obj(d).data).length }) },
  { id: "okx-long-short", group: "OKX", url: "https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=BTC&period=5m", summarize: (d) => span(arr(obj(d).data).map((r) => num(arr(r)[0]))) },
  { id: "okx-taker-volume", group: "OKX", url: "https://www.okx.com/api/v5/rubik/stat/taker-volume?ccy=BTC&instType=CONTRACTS&period=5m", summarize: (d) => span(arr(obj(d).data).map((r) => num(arr(r)[0]))) },
  { id: "okx-oi-volume-history", group: "OKX", url: "https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-volume?ccy=BTC&period=1D", summarize: (d) => span(arr(obj(d).data).map((r) => num(arr(r)[0]))) },
  {
    id: "okx-liquidations",
    group: "OKX",
    url: "https://www.okx.com/api/v5/public/liquidation-orders?instType=SWAP&uly=BTC-USDT&state=filled",
    summarize: (d) => span(arr(obj(arr(obj(d).data)[0]).details).map((r) => num(obj(r).ts))),
  },
  { id: "okx-funding-history", group: "OKX", url: "https://www.okx.com/api/v5/public/funding-rate-history?instId=BTC-USDT-SWAP&limit=100", summarize: (d) => span(arr(obj(d).data).map((r) => num(obj(r).fundingTime))) },
  // ---- Coinbase ----
  { id: "coinbase-ticker", group: "Coinbase", url: "https://api.exchange.coinbase.com/products/BTC-USD/ticker", summarize: (d) => ({ price: num(obj(d).price), time: String(obj(d).time ?? "") }) },
  { id: "coinbase-candles", group: "Coinbase", url: "https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=300", summarize: (d) => span(arr(d).map((r) => (num(arr(r)[0]) ?? 0) * 1000)) },
  // ---- Hyperliquid ----
  { id: "hyperliquid-l2book", group: "Hyperliquid", url: HL, method: "POST", body: { type: "l2Book", coin: "BTC" }, summarize: (d) => ({ levels: arr(obj(d).levels).map((l) => arr(l).length).join("/"), time: iso(num(obj(d).time)) }) },
  {
    id: "hyperliquid-funding-history",
    group: "Hyperliquid",
    url: HL,
    method: "POST",
    body: { type: "fundingHistory", coin: "BTC", startTime: 1_672_531_200_000 },
    summarize: (d) => span(arr(d).map((r) => num(obj(r).time))),
  },
  { id: "hyperliquid-predicted-fundings", group: "Hyperliquid", url: HL, method: "POST", body: { type: "predictedFundings" }, summarize: (d) => ({ coins: arr(d).length }) },
  // ---- Aggregators ----
  { id: "coingecko-global", group: "Aggregators", url: "https://api.coingecko.com/api/v3/global", summarize: (d) => ({ btcDominance: num(obj(obj(obj(d).data).market_cap_percentage).btc), updated: iso((num(obj(obj(d).data).updated_at) ?? 0) * 1000) }) },
  { id: "coingecko-market-chart-365d", group: "Aggregators", url: "https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=365", summarize: (d) => span(arr(obj(d).market_caps).map((r) => num(arr(r)[0]))) },
  { id: "coinglass-liquidations", group: "Aggregators", url: "https://open-api-v4.coinglass.com/api/futures/liquidation/history?exchange=Binance&symbol=BTCUSDT&interval=1h" },
  { id: "defillama-stablecoins", group: "Aggregators", url: "https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=1", summarize: (d) => span(arr(d).map((r) => (num(obj(r).date) ?? 0) * 1000)) },
  { id: "defillama-chains", group: "Aggregators", url: "https://api.llama.fi/v2/chains", summarize: (d) => ({ chains: arr(d).length }) },
  { id: "defillama-dex-volume", group: "Aggregators", url: "https://api.llama.fi/overview/dexs?excludeTotalDataChartBreakdown=true", summarize: (d) => ({ total24h: num(obj(d).total24h), points: arr(obj(d).totalDataChart).length }) },
  { id: "defillama-emissions", group: "Aggregators", url: "https://api.llama.fi/emissions" },
  { id: "dexscreener-search", group: "Aggregators", url: "https://api.dexscreener.com/latest/dex/search?q=SOL%20USDC", summarize: (d) => ({ pairs: arr(obj(d).pairs).length }) },
  // ---- On-chain ----
  { id: "mempool-fees", group: "On-chain", url: "https://mempool.space/api/v1/fees/recommended" },
  { id: "mempool-hashrate-1y", group: "On-chain", url: "https://mempool.space/api/v1/mining/hashrate/1y", summarize: (d) => span(arr(obj(d).hashrates).map((r) => (num(obj(r).timestamp) ?? 0) * 1000)) },
  { id: "blockchain-info-tx-count", group: "On-chain", url: "https://api.blockchain.info/charts/n-transactions?timespan=1year&format=json", summarize: (d) => span(arr(obj(d).values).map((r) => (num(obj(r).x) ?? 0) * 1000)) },
  { id: "solana-rpc-performance", group: "On-chain", url: "https://api.mainnet-beta.solana.com", method: "POST", body: { jsonrpc: "2.0", id: 1, method: "getRecentPerformanceSamples", params: [5] }, summarize: (d) => ({ samples: arr(obj(d).result).length }) },
  { id: "ethereum-rpc-block", group: "On-chain", url: "https://ethereum-rpc.publicnode.com", method: "POST", body: { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }, summarize: (d) => ({ block: num(obj(d).result) ?? String(obj(d).result ?? "") }) },
  { id: "etherscan-no-key", group: "On-chain", url: "https://api.etherscan.io/v2/api?chainid=1&module=stats&action=ethprice", summarize: (d) => ({ status: String(obj(d).status ?? ""), message: String(obj(d).message ?? ""), result: String(obj(d).result ?? "").slice(0, 60) }) },
  // ---- Macro / sentiment ----
  { id: "fred-dollar-index-csv", group: "Macro", url: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DTWEXBGS", summarize: (_d, text) => csvSpan(text) },
  { id: "fred-us10y-csv", group: "Macro", url: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10", summarize: (_d, text) => csvSpan(text) },
  { id: "fear-greed-index", group: "Macro", url: "https://api.alternative.me/fng/?limit=0", summarize: (d) => span(arr(obj(d).data).map((r) => (num(obj(r).timestamp) ?? 0) * 1000)) },
  // ---- News ----
  { id: "cryptopanic-no-key", group: "News", url: "https://cryptopanic.com/api/developer/v2/posts/?public=true" },
  { id: "coindesk-rss", group: "News", url: "https://www.coindesk.com/arc/outboundfeeds/rss/", summarize: (_d, text) => rssSummary(text) },
  { id: "cointelegraph-rss", group: "News", url: "https://cointelegraph.com/rss", summarize: (_d, text) => rssSummary(text) },
];

function csvSpan(text: string): Summary {
  const rows = text.trim().split("\n").slice(1).map((l) => l.split(","));
  const valid = rows.filter((r) => r[1] && r[1] !== "." && r[1] !== "");
  return { rows: valid.length, first: valid[0]?.[0] ?? null, last: valid[valid.length - 1]?.[0] ?? null, lastValue: valid[valid.length - 1]?.[1] ?? null };
}
function rssSummary(text: string): Summary {
  const items = text.match(/<item>/g)?.length ?? 0;
  const dates = [...text.matchAll(/<pubDate>([^<]+)<\/pubDate>/g)].map((m) => Date.parse(m[1] ?? ""));
  return { items, ...span(dates) };
}

/** HTTP 200 with an error envelope (CoinGlass "401", Etherscan "NOTOK", OKX/Bybit codes). */
function bodyError(data: unknown): string | null {
  const o = obj(data);
  if (typeof o.code === "string" && o.code !== "0" && o.code !== "") return `code ${o.code}: ${String(o.msg ?? "")}`;
  if (typeof o.retCode === "number" && o.retCode !== 0) return `retCode ${o.retCode}: ${String(o.retMsg ?? "")}`;
  if (o.status === "0" && o.message === "NOTOK") return `NOTOK: ${String(o.result ?? "")}`;
  if (o.error && typeof o.error === "object") return `error: ${JSON.stringify(o.error).slice(0, 120)}`;
  return null;
}

async function run(p: Probe) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const res = await fetch(p.url, {
      method: p.method ?? (p.body ? "POST" : "GET"),
      headers: { accept: "application/json, text/csv, application/xml;q=0.9, */*;q=0.8", "user-agent": "polybot-source-probe/1.0", ...(p.body ? { "content-type": "application/json" } : {}) },
      body: p.body ? JSON.stringify(p.body) : undefined,
      signal: ctrl.signal,
    });
    const text = p.method === "HEAD" ? "" : await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // CSV / XML / HTML
    }
    let summary: Summary = {};
    if (res.ok && p.summarize) {
      try {
        summary = p.summarize(data, text);
      } catch (err) {
        summary = { summarizeError: String(err) };
      }
    }
    const apiError = res.ok ? bodyError(data) : null;
    if (!res.ok || apiError) summary = { body: (apiError ?? text).replace(/\s+/g, " ").slice(0, 160) };
    if (p.method === "HEAD") summary = { contentLength: num(res.headers.get("content-length")), lastModified: res.headers.get("last-modified") };
    return { id: p.id, group: p.group, ok: res.ok && !apiError, status: res.status, ms: Date.now() - started, bytes: text.length, summary };
  } catch (err) {
    return { id: p.id, group: p.group, ok: false, status: null, ms: Date.now() - started, bytes: 0, summary: { error: (err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? "")}` : String(err)).slice(0, 200) } };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const results = [];
  for (const p of PROBES) results.push(await run(p)); // sequential: polite to every host
  const report = { probedAt: new Date().toISOString(), runner: process.env.GITHUB_ACTIONS ? "github-actions" : "local", results };
  const outIdx = process.argv.indexOf("--out");
  if (outIdx > 0 && process.argv[outIdx + 1]) writeFileSync(process.argv[outIdx + 1] as string, JSON.stringify(report, null, 2));
  for (const r of results) console.log(`${r.ok ? "OK " : "ERR"} ${String(r.status ?? "---").padEnd(4)} ${String(r.ms).padStart(5)}ms ${r.group.padEnd(12)} ${r.id.padEnd(36)} ${JSON.stringify(r.summary)}`);
}

void main();
