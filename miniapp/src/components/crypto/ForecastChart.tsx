import { useId } from "react";
import type { HorizonForecast, KeyLevel } from "../../types/crypto-forecast";
import { priceUsd } from "../../utils/cryptoFormat";

const W = 340;
const H = 180;
const PAD = { l: 4, r: 52, t: 10, b: 10 };

/** Price line with the 80% forecast cone to the target time and nearby key levels. */
export function ForecastChart({ points, forecast, levels }: { points: Array<[number, number]>; forecast: HorizonForecast; levels: KeyLevel[] }) {
  const gid = useId();
  const range = forecast.range;
  const pts = points.filter(([t]) => t <= forecast.origin);
  if (pts.length < 2 || !range) return null;
  const t0 = (pts[0] as [number, number])[0];
  const t1 = Math.max(forecast.target, forecast.origin);
  const prices = pts.map(([, p]) => p);
  let lo = Math.min(...prices, range.lo);
  let hi = Math.max(...prices, range.hi);
  const pad = (hi - lo) * 0.08 || hi * 0.001;
  lo -= pad;
  hi += pad;
  const visible = levels.filter((l) => l.price > lo && l.price < hi);
  // Hide labels that would overlap the previous one (lines stay).
  const labelled = new Set<KeyLevel>();
  let lastY = -Infinity;
  for (const l of [...visible].sort((a, b) => b.price - a.price)) {
    const yy = PAD.t + ((hi - l.price) / (hi - lo)) * (H - PAD.t - PAD.b);
    if (yy - lastY >= 11) {
      labelled.add(l);
      lastY = yy;
    }
  }
  const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0)) * (W - PAD.l - PAD.r);
  const y = (p: number) => PAD.t + ((hi - p) / (hi - lo)) * (H - PAD.t - PAD.b);
  const line = pts.map(([t, p], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(p).toFixed(1)}`).join(" ");
  const ox = x(forecast.origin);
  const oy = y(forecast.price);
  const tx = x(t1);
  const last = pts[pts.length - 1] as [number, number];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="price chart">
      <defs>
        <linearGradient id={`${gid}-cone`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.05" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.22" />
        </linearGradient>
      </defs>
      {visible.map((l) => (
        <g key={`${l.source}-${l.price}`} className={l.kind === "resistance" ? "text-no" : "text-yes"}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(l.price)} y2={y(l.price)} stroke="currentColor" strokeOpacity="0.35" strokeDasharray="3 4" strokeWidth="1" />
          {labelled.has(l) && <text x={W - PAD.r + 4} y={y(l.price) + 3} className="num" fontSize="9" fill="currentColor" fillOpacity="0.75">
            {priceUsd(l.price)}
          </text>}
        </g>
      ))}
      <g className="text-mint">
        <polygon points={`${ox},${oy} ${tx},${y(range.hi)} ${tx},${y(range.lo)}`} fill={`url(#${gid}-cone)`} stroke="currentColor" strokeOpacity="0.4" strokeWidth="1" />
        <line x1={ox} y1={oy} x2={tx} y2={y(range.mid)} stroke="currentColor" strokeOpacity="0.7" strokeDasharray="4 3" strokeWidth="1.2" />
      </g>
      <path d={line} fill="none" className="text-ink" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <circle cx={x(last[0])} cy={y(last[1])} r="2.8" className="text-phosphor" fill="currentColor" />
      <line x1={ox} x2={ox} y1={PAD.t} y2={H - PAD.b} className="text-muted" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1" />
    </svg>
  );
}
