import { t } from "./i18n/index.js";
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

/** Russian decimal formatting: 0.64 → "0,64". */
const dec = (v: number, digits: number): string => v.toFixed(digits).replace(".", ",");
/** Russian digit grouping with a non-breaking space: 12500 → "12 500". */
const int = (v: number): string => Math.round(v).toLocaleString(t.locale);

export function formatUsd(value: number, signed = false): string {
  const abs = Math.abs(value);
  const body = abs >= 1_000_000 ? `$${dec(abs / 1_000_000, 2)}\u00a0${t.million}` : `$${int(abs)}`;
  if (value < 0) return `-${body}`;
  return signed ? `+${body}` : body;
}

export const formatPct = (v: number | null, digits = 0): string => (v === null ? t.na : `${dec(v * 100, digits)}%`);
export const formatPrice = (v: number | null): string => (v === null ? t.na : dec(v, 2));

export function walletLabel(name: string | null, address: string): string {
  return name && !/^0x[0-9a-f]{40}$/i.test(name) ? `${name} (${shortAddress(address)})` : shortAddress(address);
}

export function polymarketUrl(m: { eventSlug: string | null; slug: string | null; conditionId: string }): string {
  if (m.eventSlug && m.slug && m.eventSlug !== m.slug) return `https://polymarket.com/event/${m.eventSlug}/${m.slug}`;
  if (m.eventSlug) return `https://polymarket.com/event/${m.eventSlug}`;
  if (m.slug) return `https://polymarket.com/market/${m.slug}`;
  return `https://polymarket.com/markets?conditionId=${m.conditionId}`;
}

/** "19.12.2026 01:00 UTC" */
export function formatUtc(iso: string | null): string | null {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms).toISOString();
  return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)} ${d.slice(11, 16)} UTC`;
}

/**
 * Outcome as shown everywhere: the readable description from the presentation, or the raw
 * name with a note when its meaning is not certain. Signals stored before presentations
 * existed keep the raw outcome.
 */
export function outcomeText(s: Pick<Signal, "outcome" | "presentation">): string {
  const p = s.presentation;
  if (!p) return (s.outcome ?? "?").toUpperCase();
  return p.outcomeCertain ? p.outcomeLabel : `${p.outcomeLabel} (${t.signal.outcomeUncertain})`;
}

/** Market lines: sports → match, sport · league, start + status; other markets → question + category. */
function marketLines(s: Signal): string[] {
  const m = t.signal;
  const p = s.presentation;
  const sportText = p ? [p.sport ?? (p.league ? t.marketCategory.Sports : null), p.league].filter(Boolean).join(" · ") : "";
  if (!p || (!sportText && !p.eventTitle)) {
    return [`<b>${m.market}:</b> ${escapeHtml(s.market.question)}`, `<b>${m.category}:</b> ${escapeHtml(t.marketCategory[s.market.category] ?? s.market.category)}`];
  }
  const out = [`<b>${m.market}:</b> ${escapeHtml(p.eventTitle ?? s.market.question)}`];
  out.push(sportText ? `<b>${m.sport}:</b> ${escapeHtml(sportText)}` : `<b>${m.category}:</b> ${escapeHtml(t.marketCategory[s.market.category] ?? s.market.category)}`);
  const start = formatUtc(p.startTime);
  const status = p.status ? m.eventStatus[p.status] : null;
  const score = p.status === "ended" || p.status === "live" ? p.score : null;
  const when = [start, status ? `${status}${score ? ` (${score})` : ""}` : null].filter(Boolean).join(" · ");
  if (when) out.push(`<b>${m.start}:</b> ${escapeHtml(when)}`);
  return out;
}

/** HTML message for a signal. Every number comes from API data or deterministic scoring. */
export function formatSignalMessage(s: Signal): string {
  const m = t.signal;
  const lines: string[] = [];
  lines.push(s.kind === "CONSENSUS" ? m.headerConsensus : m.headerTrade, "");
  lines.push(...marketLines(s), "");
  lines.push(`<b>${m.outcome}:</b> ${escapeHtml(outcomeText(s))}`);
  lines.push(`<b>${m.entryPrice}:</b> ${formatPrice(s.entryPrice)}`);
  lines.push(`<b>${m.tradeVolume}:</b> ${formatUsd(s.usd)}`);
  if (s.context.midpoint !== null) {
    const spread = s.context.spread !== null ? ` · ${m.spread} ${dec(s.context.spread * 100, 1)}¢` : "";
    lines.push(`<b>${m.now}:</b> ${formatPrice(s.context.midpoint)}${spread}`);
  }
  lines.push("", m.walletSection);
  lines.push(`${m.wallet}: <a href="https://polymarket.com/profile/${s.wallet}">${escapeHtml(walletLabel(s.walletName, s.wallet))}</a>`);
  lines.push(`${m.walletCategory}: ${t.walletCategory[s.walletCategory] ?? s.walletCategory}`);
  lines.push(`${m.walletScore}: ${Math.round(s.walletScore)}/100`);
  lines.push(`${m.realizedPnl}: ${formatUsd(s.walletStats.realizedPnl, true)}`);
  lines.push(`${m.winRate}: ${formatPct(s.walletStats.winRate)}`);
  lines.push(`${m.closedMarkets}: ${s.walletStats.closedMarkets}`);
  lines.push("", m.analysisSection);
  lines.push(`${m.signalScore}: ${Math.round(s.score)}/100 (${t.tier[s.tier] ?? s.tier})`);
  const c = s.consensus;
  if (c && c.level !== "NONE") {
    lines.push(`${m.consensus}: ${t.consensusLevel[c.level]} (${Math.round(c.score)}/100)`);
    lines.push(`${m.smartWallets}: ${c.uniqueWallets}`);
    lines.push(`${m.combinedVolume}: ${formatUsd(c.combinedUsd)}`);
    if (c.opposing.uniqueWallets > 0) lines.push(`${m.opposing}: ${m.opposingValue(c.opposing.uniqueWallets, formatUsd(c.opposing.combinedUsd))}`);
    if (s.kind === "CONSENSUS") {
      for (const p of c.participants.slice(0, 5)) {
        lines.push(`• ${escapeHtml(walletLabel(p.name, p.wallet))} — ${formatUsd(p.usd)} ${m.at} ${formatPrice(p.avgPrice)} [${t.walletCategory[p.category] ?? p.category}]`);
      }
    }
  } else {
    lines.push(m.consensusNone);
  }
  lines.push("", m.footer);
  return lines.join("\n");
}

export interface InlineButton {
  text: string;
  url?: string;
  web_app?: { url: string };
}

export function signalButtons(s: Signal, miniAppUrl: string, forChannel: boolean): InlineButton[][] {
  const row: InlineButton[] = [{ text: t.buttons.polymarket, url: s.market.url }];
  if (miniAppUrl) {
    // web_app buttons are only allowed in private chats; channels get a plain link.
    row.push(forChannel || miniAppUrl.startsWith("https://t.me/") ? { text: t.buttons.miniApp, url: miniAppUrl } : { text: t.buttons.miniApp, web_app: { url: miniAppUrl } });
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
  return t
    .help(miniAppConfigured)
    .filter((l, i, arr) => !(l === "" && arr[i - 1] === ""))
    .join("\n");
}

export function statusText(s: StatusInfo): string {
  const iso = s.lastSuccessAt ? new Date(s.lastSuccessAt).toISOString() : null;
  // 18.12.2026 07:58 UTC
  const last = iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)} ${iso.slice(11, 16)} UTC` : null;
  return [
    t.status.title,
    t.status.baseline(s.baselineCompleted),
    t.status.lastSuccess(last),
    t.status.tracked(s.trackedWallets),
    t.status.qualified(s.qualifiedWallets),
    t.status.signals24h(s.signals24h),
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
    const appButton = opts.miniAppUrl ? [[{ text: t.buttons.miniApp, ...(opts.miniAppUrl.startsWith("https://t.me/") ? { url: opts.miniAppUrl } : { web_app: { url: opts.miniAppUrl } }) }]] : undefined;
    if (command === "/start") {
      let extra = "";
      if (opts.allowSubscribers) {
        if (!state.telegram.subscribers.includes(chatId)) state.telegram.subscribers.push(chatId);
        extra = t.startSubscribed;
      }
      await notifier.sendText(chatId, helpText(Boolean(opts.miniAppUrl)) + extra, appButton);
      handled++;
    } else if (command === "/stop") {
      state.telegram.subscribers = state.telegram.subscribers.filter((c) => c !== chatId);
      await notifier.sendText(chatId, t.stopped);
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
