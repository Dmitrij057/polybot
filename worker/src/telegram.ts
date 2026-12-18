import type { Signal, WorkerState } from "./types.js";
import { shortAddress } from "./utils/address.js";
import { sleep } from "./utils/concurrency.js";
import { createLogger, errorMessage } from "./utils/logger.js";

const log = createLogger("telegram");

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function formatUsd(value: number, signed = false): string {
  const abs = Math.abs(value);
  const body =
    abs >= 1_000_000 ? `$${(abs / 1_000_000).toFixed(2)}M` : abs >= 10_000 ? `$${Math.round(abs).toLocaleString("en-US")}` : `$${abs.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (value < 0) return `-${body}`;
  return signed ? `+${body}` : body;
}

export const formatPct = (v: number | null, digits = 0): string => (v === null ? "n/a" : `${(v * 100).toFixed(digits)}%`);
export const formatPrice = (v: number | null): string => (v === null ? "n/a" : v.toFixed(2));

const LEVEL_LABEL: Record<string, string> = { NONE: "—", EMERGING: "EMERGING", STRONG: "STRONG", VERY_STRONG: "VERY STRONG" };
const TIER_LABEL: Record<string, string> = { MODERATE: "Moderate", STRONG: "Strong", VERY_STRONG: "Very Strong" };

export function walletLabel(name: string | null, address: string): string {
  return name && !/^0x[0-9a-f]{40}$/i.test(name) ? `${name} (${shortAddress(address)})` : shortAddress(address);
}

export function polymarketUrl(m: { eventSlug: string | null; slug: string | null; conditionId: string }): string {
  if (m.eventSlug && m.slug && m.eventSlug !== m.slug) return `https://polymarket.com/event/${m.eventSlug}/${m.slug}`;
  if (m.eventSlug) return `https://polymarket.com/event/${m.eventSlug}`;
  if (m.slug) return `https://polymarket.com/market/${m.slug}`;
  return `https://polymarket.com/markets?conditionId=${m.conditionId}`;
}

/** HTML message for a signal. Every number comes from API data or deterministic scoring. */
export function formatSignalMessage(s: Signal): string {
  const lines: string[] = [];
  const header = s.kind === "CONSENSUS" ? "🧠 <b>SMART MONEY CONSENSUS</b>" : "🐋 <b>SMART MONEY ALERT</b>";
  lines.push(header, "");
  lines.push(`<b>Market:</b> ${escapeHtml(s.market.question)}`);
  lines.push(`<b>Category:</b> ${escapeHtml(s.market.category)}`, "");
  lines.push(`<b>Direction:</b> ${escapeHtml((s.outcome ?? "?").toUpperCase())}`);
  lines.push(`<b>Entry Price:</b> ${formatPrice(s.entryPrice)}`);
  lines.push(`<b>Trade Volume:</b> ${formatUsd(s.usd)}`);
  if (s.context.midpoint !== null) {
    const spread = s.context.spread !== null ? ` · spread ${(s.context.spread * 100).toFixed(1)}¢` : "";
    lines.push(`<b>Now:</b> ${formatPrice(s.context.midpoint)}${spread}`);
  }
  lines.push("", "<b>WALLET INTELLIGENCE</b>");
  lines.push(`Wallet: <a href="https://polymarket.com/profile/${s.wallet}">${escapeHtml(walletLabel(s.walletName, s.wallet))}</a>`);
  lines.push(`Category: ${s.walletCategory}`);
  lines.push(`Wallet Score: ${Math.round(s.walletScore)}/100`);
  lines.push(`Realized PnL: ${formatUsd(s.walletStats.realizedPnl, true)}`);
  lines.push(`Win Rate: ${formatPct(s.walletStats.winRate)}`);
  lines.push(`Closed Markets: ${s.walletStats.closedMarkets}`);
  lines.push("", "<b>SIGNAL ANALYSIS</b>");
  lines.push(`Signal Score: ${Math.round(s.score)}/100 (${TIER_LABEL[s.tier] ?? s.tier})`);
  const c = s.consensus;
  if (c && c.level !== "NONE") {
    lines.push(`Consensus: ${LEVEL_LABEL[c.level]} (${Math.round(c.score)}/100)`);
    lines.push(`Smart Wallets: ${c.uniqueWallets}`);
    lines.push(`Combined Volume: ${formatUsd(c.combinedUsd)}`);
    if (c.opposing.uniqueWallets > 0) lines.push(`Opposing Wallets: ${c.opposing.uniqueWallets} (${formatUsd(c.opposing.combinedUsd)})`);
    if (s.kind === "CONSENSUS") {
      for (const p of c.participants.slice(0, 5)) {
        lines.push(`• ${escapeHtml(walletLabel(p.name, p.wallet))} — ${formatUsd(p.usd)} @ ${formatPrice(p.avgPrice)} [${p.category}]`);
      }
    }
  } else {
    lines.push("Consensus: none");
  }
  lines.push("", "<i>Signal-only analytics. Not investment advice.</i>");
  return lines.join("\n");
}

export interface InlineButton {
  text: string;
  url?: string;
  web_app?: { url: string };
}

export function signalButtons(s: Signal, miniAppUrl: string, forChannel: boolean): InlineButton[][] {
  const row: InlineButton[] = [{ text: "Open on Polymarket", url: s.market.url }];
  if (miniAppUrl) {
    // web_app buttons are only allowed in private chats; channels get a plain link.
    row.push(forChannel || miniAppUrl.startsWith("https://t.me/") ? { text: "Open Mini App", url: miniAppUrl } : { text: "Open Mini App", web_app: { url: miniAppUrl } });
  }
  return [row];
}

/* ------------------------------------------------------------------ */
/* Notification provider + Telegram Bot API client                     */
/* ------------------------------------------------------------------ */

export interface NotificationProvider {
  sendSignal(signal: Signal): Promise<{ delivered: number; failed: number }>;
  sendText(chatId: string, html: string, buttons?: InlineButton[][]): Promise<boolean>;
  /** Personal-notification recipients (users must have pressed /start first). */
  setDmRecipients?(chatIds: string[]): void;
}

export interface TelegramUpdate {
  update_id: number;
  message?: { chat: { id: number; type: string }; text?: string; from?: { id: number } };
}

export class TelegramClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly sleepImpl: (ms: number) => Promise<void> = sleep,
  ) {}

  /** Calls a Bot API method with retry on 429 (retry_after) and 5xx. The token is never logged. */
  async call<T>(method: string, payload: Record<string, unknown>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(20_000),
        });
      } catch (err) {
        if (attempt >= 3) throw new Error(`telegram ${method}: network error ${errorMessage(err)}`);
        await this.sleepImpl(1000 * 2 ** attempt);
        continue;
      }
      const body = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } } | null;
      if (res.ok && body?.ok) return body.result as T;
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        const wait = (body?.parameters?.retry_after ?? 2 ** attempt) * 1000;
        await this.sleepImpl(Math.min(wait, 30_000));
        continue;
      }
      throw new Error(`telegram ${method} failed: HTTP ${res.status} ${body?.description ?? ""}`.trim());
    }
  }

  sendMessage(chatId: string, html: string, buttons?: InlineButton[][]) {
    return this.call("sendMessage", {
      chat_id: chatId,
      text: html,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(buttons && buttons.length > 0 ? { reply_markup: { inline_keyboard: buttons } } : {}),
    });
  }

  getUpdates(offset: number): Promise<TelegramUpdate[]> {
    return this.call<TelegramUpdate[]>("getUpdates", { offset, timeout: 0, allowed_updates: ["message"] });
  }
}

export interface TelegramNotifierOptions {
  channelId: string;
  dmChatIds: string[];
  miniAppUrl: string;
}

export class TelegramNotifier implements NotificationProvider {
  constructor(
    private readonly client: TelegramClient,
    private readonly opts: TelegramNotifierOptions,
  ) {}

  setDmRecipients(chatIds: string[]): void {
    this.opts.dmChatIds = [...new Set(chatIds)];
  }

  async sendSignal(signal: Signal): Promise<{ delivered: number; failed: number }> {
    const text = formatSignalMessage(signal);
    let delivered = 0;
    let failed = 0;
    const targets = [
      ...(this.opts.channelId ? [{ chat: this.opts.channelId, channel: true }] : []),
      ...this.opts.dmChatIds.map((chat) => ({ chat, channel: false })),
    ];
    for (const t of targets) {
      try {
        await this.client.sendMessage(t.chat, text, signalButtons(signal, this.opts.miniAppUrl, t.channel));
        delivered++;
      } catch (err) {
        failed++;
        // 403 = user blocked the bot or never pressed /start: expected for DMs.
        log.warn(`send to ${t.channel ? "channel" : "dm"} failed: ${errorMessage(err)}`);
      }
    }
    return { delivered, failed };
  }

  async sendText(chatId: string, html: string, buttons?: InlineButton[][]): Promise<boolean> {
    try {
      await this.client.sendMessage(chatId, html, buttons);
      return true;
    } catch (err) {
      log.warn(`sendText failed: ${errorMessage(err)}`);
      return false;
    }
  }
}

/** Console notifier used in --dry-run mode: prints what would be sent. */
export class ConsoleNotifier implements NotificationProvider {
  readonly sent: Signal[] = [];
  async sendSignal(signal: Signal) {
    this.sent.push(signal);
    console.log(`\n----- [DRY RUN] would send -----\n${formatSignalMessage(signal).replace(/<[^>]+>/g, "")}\n--------------------------------`);
    return { delivered: 1, failed: 0 };
  }
  async sendText(chatId: string, html: string) {
    console.log(`[DRY RUN] message to ${chatId}: ${html.replace(/<[^>]+>/g, "")}`);
    return true;
  }
}

/* ------------------------------------------------------------------ */
/* Commands (/start /help /status). The worker is a cron job, so it     */
/* polls getUpdates on every run: replies arrive within one interval.  */
/* ------------------------------------------------------------------ */

export interface StatusInfo {
  trackedWallets: number;
  qualifiedWallets: number;
  signals24h: number;
  lastSuccessAt: number | null;
  baselineCompleted: boolean;
}

export function helpText(miniAppConfigured: boolean): string {
  return [
    "<b>Polymarket Smart Money Signals</b>",
    "",
    "The bot follows profitable Polymarket wallets and posts high-quality trades and multi-wallet consensus.",
    "",
    "/start — subscribe / open the app",
    "/status — engine status",
    "/help — this help",
    "/stop — stop personal notifications",
    "",
    miniAppConfigured ? "Use the button below to open the Mini App." : "",
    "<i>Signal-only analytics based on public data. Not investment advice.</i>",
  ]
    .filter((l, i, arr) => !(l === "" && arr[i - 1] === ""))
    .join("\n");
}

export function statusText(s: StatusInfo): string {
  const last = s.lastSuccessAt ? new Date(s.lastSuccessAt).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "never";
  return [
    "<b>Engine status</b>",
    `Baseline: ${s.baselineCompleted ? "done" : "pending"}`,
    `Last successful run: ${last}`,
    `Tracked wallets: ${s.trackedWallets}`,
    `Qualified smart wallets: ${s.qualifiedWallets}`,
    `Signals (24h): ${s.signals24h}`,
  ].join("\n");
}

export async function handleCommands(
  client: TelegramClient,
  notifier: NotificationProvider,
  state: WorkerState,
  status: StatusInfo,
  opts: { miniAppUrl: string; allowSubscribers: boolean },
): Promise<number> {
  const updates = await client.getUpdates(state.telegram.updateOffset);
  let handled = 0;
  for (const u of updates) {
    state.telegram.updateOffset = Math.max(state.telegram.updateOffset, u.update_id + 1);
    const msg = u.message;
    if (!msg?.text || msg.chat.type !== "private") continue;
    const chatId = String(msg.chat.id);
    const command = msg.text.trim().split(/\s+/)[0]?.split("@")[0]?.toLowerCase();
    const appButton = opts.miniAppUrl ? [[{ text: "Open Mini App", ...(opts.miniAppUrl.startsWith("https://t.me/") ? { url: opts.miniAppUrl } : { web_app: { url: opts.miniAppUrl } }) }]] : undefined;
    if (command === "/start") {
      let extra = "";
      if (opts.allowSubscribers) {
        if (!state.telegram.subscribers.includes(chatId)) state.telegram.subscribers.push(chatId);
        extra = "\n\nPersonal notifications are <b>on</b>. Send /stop to turn them off.";
      }
      await notifier.sendText(chatId, helpText(Boolean(opts.miniAppUrl)) + extra, appButton);
      handled++;
    } else if (command === "/stop") {
      state.telegram.subscribers = state.telegram.subscribers.filter((c) => c !== chatId);
      await notifier.sendText(chatId, "Personal notifications are off. Send /start to turn them back on.");
      handled++;
    } else if (command === "/help") {
      await notifier.sendText(chatId, helpText(Boolean(opts.miniAppUrl)), appButton);
      handled++;
    } else if (command === "/status") {
      await notifier.sendText(chatId, statusText(status));
      handled++;
    }
  }
  return handled;
}
