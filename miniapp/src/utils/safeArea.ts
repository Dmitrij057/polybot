/** Height of Telegram's floating Close / menu buttons in fullscreen mode, used if the client does not report it. */
export const FULLSCREEN_CONTROLS_FALLBACK = 48;

/** Top inset for the app's content: device inset (notch / status bar) + Telegram's own controls. */
export function safeTop({ device, content, fullscreen }: { device: number; content: number; fullscreen: boolean }): number {
  const controls = content > 0 ? content : fullscreen ? FULLSCREEN_CONTROLS_FALLBACK : 0;
  return device + controls;
}
