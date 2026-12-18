import { describe, expect, it, vi } from "vitest";
import { defaultState } from "../src/storage.js";
import { escapeHtml, formatSignalMessage, formatUsd, handleCommands, signalButtons, TelegramClient, TelegramNotifier } from "../src/telegram.js";
import type { Signal } from "../src/types.js";
import { COND, NOW_SEC, W } from "./fixtures/mocks.js";

const sig: Signal = {
  id: "sig_abc",
  kind: "CONSENSUS",
  createdAt: NOW_SEC,
  tradeKey: "k",
  txHash: "0x1",
  wallet: W.a,
  walletName: "AlphaWhale",
  walletCategory: "ELITE",
  walletScore: 91,
  walletStats: { realizedPnl: 245_000, winRate: 0.72, closedMarkets: 186, roi: 0.21, leaderboardPnl: 260_000 },
  market: { conditionId: COND, marketId: "1", question: "Will Bitcoin reach $150,000? <test> & co", slug: "btc", eventSlug: "btc-150k", category: "Crypto", endDate: null, url: "https://polymarket.com/event/btc-150k" },
  outcome: "Yes",
  outcomeIndex: 0,
  tokenId: "1001",
  side: "BUY",
  entryPrice: 0.64,
  sizeShares: 19531.25,
  usd: 12_500,
  tradeTimestamp: NOW_SEC,
  context: { midpoint: 0.645, bestBid: 0.64, bestAsk: 0.65, spread: 0.01, liquidityUsd: 50_000 },
  score: 87,
  tier: "VERY_STRONG",
  components: {},
  consensus: {
    groupKey: `${COND}:i0`,
    conditionId: COND,
    outcomeIndex: 0,
    outcome: "Yes",
    participants: [
      { wallet: W.a, name: "AlphaWhale", category: "ELITE", walletScore: 91, usd: 12_500, trades: 1, avgPrice: 0.64, firstTs: NOW_SEC, lastTs: NOW_SEC },
      { wallet: W.b, name: null, category: "EXPERT", walletScore: 80, usd: 8_200, trades: 1, avgPrice: 0.63, firstTs: NOW_SEC, lastTs: NOW_SEC },
      { wallet: W.c, name: null, category: "EXPERT", walletScore: 77, usd: 15_000, trades: 1, avgPrice: 0.645, firstTs: NOW_SEC, lastTs: NOW_SEC },
    ],
    uniqueWallets: 3,
    combinedUsd: 35_700,
    avgWalletScore: 82.7,
    spanSec: 1800,
    opposing: { uniqueWallets: 0, combinedUsd: 0, qualitySum: 0 },
    score: 68,
    level: "STRONG",
    components: {},
  },
  relatedTradeKeys: [],
  notified: false,
};

describe("telegram message formatting", () => {
  it("renders all key fields from real values", () => {
    const html = formatSignalMessage(sig);
    expect(html).toContain("КОНСЕНСУС УМНЫХ ДЕНЕГ");
    expect(html).toContain("Исход:</b> YES");
    expect(html).toContain("Цена входа:</b> 0,64");
    expect(html).toContain("Объём сделки:</b> $12\u00a0500");
    expect(html).toContain("Категория: Элитный");
    expect(html).toContain("Оценка кошелька: 91/100");
    expect(html).toContain("Реализованный PnL: +$245\u00a0000");
    expect(html).toContain("Доля выигрышей: 72%");
    expect(html).toContain("Закрытых рынков: 186");
    expect(html).toContain("Оценка сигнала: 87/100");
    expect(html).toContain("Консенсус: сильный");
    expect(html).toContain("Умных кошельков: 3");
    expect(html).toContain("Общий объём: $35\u00a0700");
    expect(html).toContain("Не является инвестиционной рекомендацией");
    expect(html).not.toMatch(/Direction|Wallet Score|Not investment advice/);
  });

  it("escapes HTML in market titles", () => {
    expect(escapeHtml("<b>&\"")).toBe("&lt;b&gt;&amp;&quot;");
    expect(formatSignalMessage(sig)).toContain("&lt;test&gt; &amp; co");
  });

  it("formats USD amounts", () => {
    expect(formatUsd(1_250_000)).toBe("$1,25\u00a0млн");
    expect(formatUsd(-2500, true)).toBe("-$2\u00a0500");
    expect(formatUsd(245_000, true)).toBe("+$245\u00a0000");
  });

  it("uses url buttons in channels and web_app buttons in private chats", () => {
    const ch = signalButtons(sig, "https://user.github.io/app/", true)[0]!;
    expect(ch[0]?.url).toBe("https://polymarket.com/event/btc-150k");
    expect(ch[1]?.url).toBe("https://user.github.io/app/");
    const dm = signalButtons(sig, "https://user.github.io/app/", false)[0]!;
    expect(dm[1]?.web_app?.url).toBe("https://user.github.io/app/");
  });
});

describe("telegram delivery", () => {
  function fakeFetch(responses: Array<{ status: number; body: unknown }>) {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      const r = responses.shift() ?? { status: 200, body: { ok: true, result: {} } };
      return new Response(JSON.stringify(r.body), { status: r.status });
    });
    return { fn: fn as unknown as typeof fetch, calls };
  }

  it("sends to channel and DM recipients, with retry on 429", async () => {
    const { fn, calls } = fakeFetch([
      { status: 429, body: { ok: false, parameters: { retry_after: 1 } } },
      { status: 200, body: { ok: true, result: {} } },
      { status: 200, body: { ok: true, result: {} } },
    ]);
    const client = new TelegramClient("TOKEN", fn, async () => undefined);
    const n = new TelegramNotifier(client, { channelId: "@channel", dmChatIds: [], miniAppUrl: "https://x.github.io/app/" });
    n.setDmRecipients(["111"]);
    const res = await n.sendSignal(sig);
    expect(res).toEqual({ delivered: 2, failed: 0 });
    expect(calls).toHaveLength(3);
    expect(calls[1]?.body.chat_id).toBe("@channel");
    expect(calls[1]?.body.parse_mode).toBe("HTML");
    expect(calls[2]?.body.chat_id).toBe("111");
  });

  it("answers /start, /help and /status and advances the update offset", async () => {
    const { fn, calls } = fakeFetch([
      {
        status: 200,
        body: {
          ok: true,
          result: [
            { update_id: 10, message: { chat: { id: 5, type: "private" }, text: "/start" } },
            { update_id: 11, message: { chat: { id: 5, type: "private" }, text: "/status" } },
            { update_id: 12, message: { chat: { id: -100, type: "channel" }, text: "/start" } },
          ],
        },
      },
    ]);
    const client = new TelegramClient("TOKEN", fn, async () => undefined);
    const notifier = new TelegramNotifier(client, { channelId: "", dmChatIds: [], miniAppUrl: "https://x.github.io/app/" });
    const state = defaultState();
    const handled = await handleCommands(client, notifier, state, { trackedWallets: 300, qualifiedWallets: 120, signals24h: 7, lastSuccessAt: null, baselineCompleted: true }, { miniAppUrl: "https://x.github.io/app/", allowSubscribers: true });
    expect(handled).toBe(2);
    expect(state.telegram.updateOffset).toBe(13);
    expect(state.telegram.subscribers).toEqual(["5"]);
    expect(String(calls[1]?.body.text)).toContain("Личные уведомления <b>включены</b>");
    expect(String(calls[2]?.body.text)).toContain("Кошельков в отслеживании: 300");
    expect(String(calls[2]?.body.text)).toContain("Сигналов за 24 ч: 7");
  });
});
