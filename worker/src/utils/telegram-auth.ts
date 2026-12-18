import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Server-side verification of Telegram Mini App initData (HMAC-SHA256).
 * Use this in a backend (Cloudflare Worker / VPS) before trusting a user id,
 * e.g. for Telegram Stars subscriptions. Never run this in the browser:
 * the bot token must stay secret.
 *
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export interface VerifiedInitData {
  ok: boolean;
  reason?: "missing_hash" | "bad_signature" | "expired";
  user?: { id: number; first_name?: string; username?: string };
  authDate?: number;
}

export function verifyInitData(initData: string, botToken: string, maxAgeSec = 86400, nowSec = Math.floor(Date.now() / 1000)): VerifiedInitData {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return { ok: false, reason: "missing_hash" };
  params.delete("hash");
  const dataCheck = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(dataCheck).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "bad_signature" };
  const authDate = Number(params.get("auth_date") ?? 0);
  if (!Number.isFinite(authDate) || nowSec - authDate > maxAgeSec) return { ok: false, reason: "expired", authDate };
  let user: VerifiedInitData["user"];
  try {
    const raw = params.get("user");
    user = raw ? (JSON.parse(raw) as VerifiedInitData["user"]) : undefined;
  } catch {
    user = undefined;
  }
  return { ok: true, authDate, ...(user ? { user } : {}) };
}
