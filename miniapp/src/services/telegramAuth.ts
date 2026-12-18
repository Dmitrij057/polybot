import WebApp from "@twa-dev/sdk";

/**
 * Telegram Mini App authentication.
 *
 * IMPORTANT: anything checked in the browser can be forged. The client only
 * forwards the raw `initData` string; the *server* must verify it with
 * HMAC-SHA256 before trusting the user id (required before any paid
 * subscription / Telegram Stars feature).
 *
 * Server-side algorithm (implemented in worker/src/utils/telegram-auth.ts):
 *   secret_key  = HMAC_SHA256(key = "WebAppData", message = BOT_TOKEN)
 *   data_check  = all initData fields except `hash`, sorted by key, joined as "key=value" with "\n"
 *   valid       = hex(HMAC_SHA256(key = secret_key, message = data_check)) === hash
 *   fresh       = now - auth_date < max age (e.g. 24h)
 */

/** Raw initData to send to a backend in an `Authorization: tma <initData>` header. */
export function getRawInitData(): string | null {
  return WebApp.initData ? WebApp.initData : null;
}

/** UNVERIFIED user info for display only (never for access control). */
export function getUnsafeUser(): { id: number; firstName: string; lastName?: string; username?: string; photoUrl?: string } | null {
  const u = WebApp.initDataUnsafe?.user as
    | { id: number; first_name: string; last_name?: string; username?: string; photo_url?: string }
    | undefined;
  if (!u) return null;
  return {
    id: u.id,
    firstName: u.first_name,
    ...(u.last_name ? { lastName: u.last_name } : {}),
    ...(u.username ? { username: u.username } : {}),
    ...(u.photo_url ? { photoUrl: u.photo_url } : {}),
  };
}

/** Example request to a future backend that verifies initData server-side. */
export async function authorizedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const initData = getRawInitData();
  const headers = new Headers(init.headers);
  if (initData) headers.set("Authorization", `tma ${initData}`);
  return fetch(url, { ...init, headers });
}
