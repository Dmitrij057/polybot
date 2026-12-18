import WebApp from "@twa-dev/sdk";
import { inTelegram } from "./telegram";

/**
 * Key-value storage: Telegram CloudStorage (synced across the user's devices)
 * with a localStorage fallback when the app is opened outside Telegram or the
 * client does not support CloudStorage.
 */
function cloudAvailable(): boolean {
  return inTelegram() && Boolean(WebApp.CloudStorage) && WebApp.isVersionAtLeast("6.9");
}

export async function getItem(key: string): Promise<string | null> {
  if (cloudAvailable()) {
    const value = await new Promise<string | null>((resolve) => {
      try {
        WebApp.CloudStorage.getItem(key, (err, v) => resolve(err ? null : (v ?? null)));
      } catch {
        resolve(null);
      }
    });
    if (value !== null && value !== "") return value;
  }
  try {
    return localStorage.getItem(`psm:${key}`);
  } catch {
    return null;
  }
}

export async function setItem(key: string, value: string): Promise<void> {
  try {
    localStorage.setItem(`psm:${key}`, value);
  } catch {
    /* private mode */
  }
  if (cloudAvailable()) {
    await new Promise<void>((resolve) => {
      try {
        WebApp.CloudStorage.setItem(key, value, () => resolve());
      } catch {
        resolve();
      }
    });
  }
}

export async function getJsonItem<T>(key: string, fallback: T): Promise<T> {
  const raw = await getItem(key);
  if (!raw) return fallback;
  try {
    return { ...fallback, ...(JSON.parse(raw) as T) };
  } catch {
    return fallback;
  }
}

export async function getJsonArray(key: string): Promise<string[]> {
  const raw = await getItem(key);
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
