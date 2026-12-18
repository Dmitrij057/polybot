import { ru, type Messages } from "./ru";

/**
 * Active dictionary. Only Russian exists today; to add English, create `en.ts`
 * typed as `Messages` and choose the dictionary here (e.g. from Telegram's
 * `language_code`).
 */
export const t: Messages = ru;

/** Translates a wallet-score note from the worker; unknown notes are shown as is. */
export function translateReason(reason: string): string {
  for (const r of t.reasons) {
    const m = reason.match(r.re);
    if (m) return r.ru(m);
  }
  return reason;
}

export { count, plural } from "./plural";
