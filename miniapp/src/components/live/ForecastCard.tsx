import type { ForecastFile } from "../../types/crypto-forecast";
import { formatPrice } from "../../live/format";
import { liveRu as L } from "../../i18n/live-ru";

const pc = (v: number | undefined) => `${Math.round((v ?? 0) * 100)}%`;

/** Server ML forecast (BTC/ETH/SOL only): just the horizons that have not expired yet. */
export function ForecastCard({ file, coin, now }: { file: ForecastFile | null; coin: string; now: number }) {
  const asset = file?.assets.find((a) => a.asset === coin);
  const rows = asset?.forecasts.filter((f) => f.status === "ok" && f.p && f.target > now) ?? [];
  if (!file || rows.length === 0) return null;
  const at = new Date(file.generatedAt).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <section className="glass rounded-[22px] p-4">
      <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{L.forecast.title}</h2>
      <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{L.forecast.note(at)}</p>
      <table className="mt-3 w-full text-[13px]">
        <thead className="text-[11.5px] text-muted">
          <tr>
            <th className="pb-1.5 text-left font-normal" />
            <th className="pb-1.5 text-right font-normal">{L.forecast.down}</th>
            <th className="pb-1.5 text-right font-normal">{L.forecast.flat}</th>
            <th className="pb-1.5 text-right font-normal">{L.forecast.up}</th>
            <th className="pb-1.5 text-right font-normal">{L.forecast.range}</th>
          </tr>
        </thead>
        <tbody className="num">
          {rows.map((f) => {
            const p = f.p as [number, number, number];
            const top = p[0] >= p[1] && p[0] >= p[2] ? 0 : p[2] >= p[1] ? 2 : 1;
            const cell = (i: 0 | 1 | 2, tone: string) => <td className={`py-1.5 text-right ${top === i ? `font-semibold ${tone}` : "text-muted"}`}>{pc(p[i])}</td>;
            return (
              <tr key={f.horizon} className="border-t border-line">
                <td className="py-1.5 font-sans">{L.forecast.horizon[f.horizon] ?? f.horizon}</td>
                {cell(0, "text-no")}
                {cell(1, "text-ink")}
                {cell(2, "text-yes")}
                <td className="py-1.5 text-right text-[11.5px] text-muted">{f.range ? `${formatPrice(f.range.lo)}–${formatPrice(f.range.hi)}` : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
