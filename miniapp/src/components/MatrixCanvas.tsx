import { useEffect, useRef } from "react";

/**
 * Ambient "digital depth": sparse columns of 0 and 1 falling at three depths.
 * One canvas, one requestAnimationFrame loop, ~30 fps cap, DPR capped at 1.5.
 * The rain only covers the top of the viewport (CSS mask fades it out) so it
 * never sits behind dense data. Paused when the tab is hidden; a single static
 * frame is drawn when the user prefers reduced motion.
 */

interface Layer {
  size: number;
  speed: number; // glyph rows per second
  alpha: number;
  spacing: number;
  cols: Column[];
}
interface Column {
  x: number;
  y: number;
  speed: number;
  len: number;
  glyphs: string[];
}

const LAYERS = [
  { size: 9, speed: 2.2, alpha: 0.12, spacing: 20 },
  { size: 12, speed: 3.4, alpha: 0.18, spacing: 28 },
  { size: 15, speed: 5.0, alpha: 0.26, spacing: 42 },
] as const;

const FRAME_MS = 1000 / 30;

/** Glyph colours per theme: phosphor on black, deep emerald on the pale mint paper of the light theme. */
const PALETTE = {
  dark: { head: "190, 255, 225", tail: "0, 255, 135", headBoost: 2.2, alphaScale: 1 },
  light: { head: "4, 120, 87", tail: "5, 150, 105", headBoost: 1.8, alphaScale: 1.45 },
} as const;
const glyph = () => (Math.random() < 0.5 ? "0" : "1");

export function MatrixCanvas({ enabled, dark }: { enabled: boolean; dark: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!enabled || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const pal = dark ? PALETTE.dark : PALETTE.light;
    let w = 0;
    let h = 0;
    let layers: Layer[] = [];
    let raf = 0;
    let last = 0;
    let acc = 0;
    let slowFrames = 0;
    let activeLayers: number = LAYERS.length;

    const spawn = (layer: Omit<Layer, "cols">, x: number, initial: boolean): Column => {
      const len = 6 + Math.floor(Math.random() * 11);
      return {
        x,
        y: initial ? Math.random() * h * 1.2 - h * 0.4 : -Math.random() * h * 0.5,
        speed: layer.speed * (0.6 + Math.random() * 0.8),
        len,
        glyphs: Array.from({ length: len }, glyph),
      };
    };

    const setup = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = window.innerWidth;
      h = Math.round(window.innerHeight * 0.8);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      layers = LAYERS.map((l) => {
        const count = Math.ceil(w / l.spacing);
        const cols: Column[] = [];
        for (let i = 0; i < count; i++) {
          // Not every slot gets a column: sparse rain reads as depth, not noise.
          if (Math.random() < 0.2) continue;
          cols.push(spawn(l, i * l.spacing + l.spacing / 2 + (Math.random() - 0.5) * 6, true));
        }
        return { ...l, cols };
      });
    };

    const draw = (dt: number) => {
      ctx.clearRect(0, 0, w, h);
      for (let li = 0; li < activeLayers; li++) {
        const layer = layers[li];
        if (!layer) continue;
        const lineH = layer.size * 1.15;
        ctx.font = `${layer.size}px "Polybot Figures", ui-monospace, monospace`;
        for (const c of layer.cols) {
          c.y += c.speed * lineH * dt;
          if (c.y - c.len * lineH > h) Object.assign(c, spawn(layer, c.x, false));
          if (Math.random() < 0.02) c.glyphs[Math.floor(Math.random() * c.len)] = glyph();
          for (let k = 0; k < c.len; k++) {
            const gy = c.y - k * lineH;
            if (gy < -lineH || gy > h) continue;
            const fade = 1 - k / c.len;
            const a = layer.alpha * pal.alphaScale;
            ctx.fillStyle = k === 0 ? `rgba(${pal.head}, ${Math.min(1, a * pal.headBoost)})` : `rgba(${pal.tail}, ${a * fade * fade})`;
            ctx.fillText(c.glyphs[k] ?? "0", c.x, gy);
          }
        }
      }
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!last) last = now;
      const delta = now - last;
      last = now;
      acc += delta;
      if (acc < FRAME_MS) return;
      const dt = Math.min(acc, 100) / 1000;
      acc = 0;
      const t0 = performance.now();
      draw(dt);
      // Adapt to weak devices: if drawing keeps eating the frame budget, drop the far layer(s).
      if (performance.now() - t0 > 8) {
        if (++slowFrames > 30 && activeLayers > 1) {
          activeLayers--;
          slowFrames = 0;
        }
      } else slowFrames = Math.max(0, slowFrames - 1);
    };

    const start = () => {
      cancelAnimationFrame(raf);
      last = 0;
      if (reduced.matches) {
        draw(0);
        return;
      }
      raf = requestAnimationFrame(loop);
    };
    const stop = () => cancelAnimationFrame(raf);

    let resizeTimer = 0;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        setup();
        start();
      }, 150);
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    setup();
    start();
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    reduced.addEventListener("change", start);
    return () => {
      stop();
      window.clearTimeout(resizeTimer);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      reduced.removeEventListener("change", start);
      ctx.clearRect(0, 0, w, h);
    };
  }, [enabled, dark]);

  if (!enabled) return null;
  return <canvas ref={ref} className="matrix-canvas" aria-hidden />;
}
