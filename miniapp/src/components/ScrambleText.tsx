import { useEffect, useState } from "react";

const BITS = "01";

/**
 * Decodes text from binary noise once on mount (left to right, ~700 ms).
 * Screen readers get the final text immediately; reduced motion skips the effect.
 */
export function ScrambleText({ text, className, durationMs = 700 }: { text: string; className?: string; durationMs?: number }) {
  const [out, setOut] = useState(text);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setOut(text);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / durationMs);
      const revealed = Math.floor(p * text.length);
      let s = text.slice(0, revealed);
      for (let i = revealed; i < text.length; i++) {
        const ch = text[i] ?? "";
        s += ch === " " ? " " : BITS[Math.floor(Math.random() * 2)];
      }
      setOut(s);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, durationMs]);

  return (
    <span className={className} aria-label={text}>
      <span aria-hidden>{out}</span>
    </span>
  );
}
