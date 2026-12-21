import WebApp from "@twa-dev/sdk";
import { safeTop } from "../utils/safeArea";

/** True when running inside Telegram (initData is present). */
export const inTelegram = (): boolean => typeof window !== "undefined" && Boolean(WebApp.initData);

/** Initializes the Mini App: ready(), expand(), theme and safe-area variables. */
export function initTelegram(): void {
  if (!inTelegram()) {
    // Outside Telegram the app defaults to the dark terminal theme.
    document.documentElement.dataset.theme = "dark";
    return;
  }
  WebApp.ready();
  WebApp.expand();
  applyTheme();
  applySafeArea();
  WebApp.onEvent("themeChanged", () => applyTheme(themePreference));
  WebApp.onEvent("safeAreaChanged", applySafeArea);
  WebApp.onEvent("contentSafeAreaChanged", applySafeArea);
  WebApp.onEvent("viewportChanged", applySafeArea);
  (WebApp.onEvent as (e: string, cb: () => void) => void)("fullscreenChanged", applySafeArea);
  // Some clients report the insets only after the first frames: re-read them a little later.
  window.setTimeout(applySafeArea, 300);
  window.setTimeout(applySafeArea, 1200);
}

let themePreference: "dark" | "light" | "system" = "system";

/** Maps Telegram themeParams onto CSS variables (light theme support). */
export function applyTheme(forced?: "dark" | "light" | "system"): void {
  if (forced) themePreference = forced;
  const root = document.documentElement;
  const tgScheme = inTelegram() ? WebApp.colorScheme : null;
  const scheme = themePreference === "system" ? (tgScheme ?? "dark") : themePreference;
  root.dataset.theme = scheme;
  const p: Partial<typeof WebApp.themeParams> = inTelegram() ? WebApp.themeParams : {};
  const set = (name: string, value: string | undefined) => {
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  };
  // Use Telegram colours only in light mode; dark mode keeps the terminal palette.
  const useTg = scheme === "light" && (!forced || forced === "system");
  set("--tg-bg", useTg ? p.bg_color : undefined);
  set("--tg-surface", useTg ? p.secondary_bg_color : undefined);
  set("--tg-text", useTg ? p.text_color : undefined);
  set("--tg-muted", useTg ? p.hint_color : undefined);
  set("--tg-link", useTg ? p.link_color : undefined);
  if (inTelegram()) {
    try {
      const bg = getComputedStyle(root).getPropertyValue("--c-bg").trim();
      if (bg.startsWith("#")) {
        WebApp.setHeaderColor(bg as `#${string}`);
        WebApp.setBackgroundColor(bg as `#${string}`);
      }
    } catch {
      /* older clients */
    }
  }
}

function applySafeArea(): void {
  const root = document.documentElement;
  const sa = WebApp as unknown as { safeAreaInset?: Record<string, number>; contentSafeAreaInset?: Record<string, number>; isFullscreen?: boolean };
  const top = safeTop({ device: sa.safeAreaInset?.top ?? 0, content: sa.contentSafeAreaInset?.top ?? 0, fullscreen: Boolean(sa.isFullscreen) });
  const bottom = (sa.safeAreaInset?.bottom ?? 0) + (sa.contentSafeAreaInset?.bottom ?? 0);
  root.style.setProperty("--safe-top", `${top}px`);
  root.style.setProperty("--safe-bottom", `${bottom}px`);
}

export function openExternal(url: string): void {
  if (inTelegram()) WebApp.openLink(url);
  else window.open(url, "_blank", "noopener");
}

export function haptic(kind: "light" | "select" = "light"): void {
  if (!inTelegram()) return;
  try {
    if (kind === "select") WebApp.HapticFeedback.selectionChanged();
    else WebApp.HapticFeedback.impactOccurred("light");
  } catch {
    /* not supported */
  }
}

export { WebApp };
