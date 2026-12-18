import { animate, useReducedMotion } from "motion/react";
import { useLayoutEffect, useRef } from "react";

/**
 * Counts from the previous value to the new one when real data changes.
 * The span owns its text node (React renders no children), so the animation
 * writes straight to the DOM without a React re-render per frame.
 */
export function AnimatedNumber({ value, format, className }: { value: number; format: (v: number) => string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const prev = useRef<number | null>(null);
  const reduced = useReducedMotion();

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const from = prev.current ?? 0;
    prev.current = value;
    if (reduced || from === value) {
      node.textContent = format(value);
      return;
    }
    node.textContent = format(from);
    const controls = animate(from, value, {
      duration: 0.9,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => {
        node.textContent = format(v);
      },
      onComplete: () => {
        node.textContent = format(value);
      },
    });
    return () => controls.stop();
  }, [value, format, reduced]);

  return <span ref={ref} className={className} aria-label={format(value)} />;
}
