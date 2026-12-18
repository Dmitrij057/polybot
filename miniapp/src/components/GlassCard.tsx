import { motion, type HTMLMotionProps } from "motion/react";
import { forwardRef } from "react";

type Radius = "hero" | "card" | "inset";
const RADIUS: Record<Radius, string> = { hero: "rounded-[28px]", card: "rounded-[20px]", inset: "rounded-[14px]" };

interface Props extends HTMLMotionProps<"div"> {
  radius?: Radius;
  /** Emerald edge light: reserved for data that earned it (very strong signal, elite wallet). */
  glow?: boolean;
}

/** Translucent dark surface with blur, hairline emerald border and an inner top light. */
export const GlassCard = forwardRef<HTMLDivElement, Props>(function GlassCard({ radius = "card", glow, className = "", ...rest }, ref) {
  return <motion.div ref={ref} className={`glass ${RADIUS[radius]} ${glow ? "edge-glow" : ""} ${className}`} {...rest} />;
});

/** Shared entrance for list items: short rise + fade, staggered for the first screenful only. */
export const reveal = (index: number) => ({
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  transition: { type: "spring" as const, stiffness: 260, damping: 30, delay: Math.min(index, 8) * 0.04 },
});
