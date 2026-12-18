import monoUrl from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url";

/**
 * "Polybot Figures": JetBrains Mono restricted to digits and numeric symbols.
 * `.num` text falls back to Inter for everything else, so Russian units
 * ("тыс.", "млн", "п. п.") and spaces keep Inter's proportions while the
 * figures stay tabular and technical.
 */
export function registerFigureFont(): void {
  if (typeof FontFace === "undefined" || !document.fonts) return;
  try {
    const face = new FontFace("Polybot Figures", `url(${monoUrl}) format("woff2")`, {
      weight: "100 800",
      style: "normal",
      display: "swap",
      // ! " # $ % & ' ( ) * + , - . / 0-9 : ; < = > ? @   ¢   ×   −
      unicodeRange: "U+0021-0040, U+00A2, U+00D7, U+2212",
    });
    document.fonts.add(face);
    void face.load();
  } catch {
    /* fonts API unavailable: Inter tabular figures are used */
  }
}
