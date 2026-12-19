import { useState } from "react";
import { Chips } from "../components/Chips";
import { ForecastChart } from "../components/crypto/ForecastChart";
import { BasisTag, ProbBar } from "../components/crypto/ProbBar";
import { Empty, SectionTitle, Stat } from "../components/States";
import { useForecastValidation } from "../hooks/useForecastValidation";
import { t } from "../i18n";
import type { CryptoData } from "../types/crypto";
import type { AssetForecast, ForecastFile, HorizonForecast, HorizonId, ValidationSeries } from "../types/crypto-forecast";
import { dec } from "../utils/format";
import { dateTime, duration, forecastExpired, fundingPct, pctRaw, priceUsd, signedPctRaw, usdBig } from "../utils/cryptoFormat";

const F = () => t.crypto.forecast;
const block = "rounded-[20px] border border-line bg-raised/60 p-4";
const HORIZONS: HorizonId[] = ["5m", "15m", "1h", "4h", "24h", "7d"];
const share = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "—" : `${dec(x * 100, d)}%`);
const num = (x: number | null | undefined, d = 3) => (x === null || x === undefined ? "—" : dec(x, d));

/** Forecast details of one asset: horizons, chart, factors, accuracy, levels, structure and context. */
export function CryptoForecastScreen({ asset, data }: { asset: string; data: CryptoData }) {
  const file = data.forecast;
  const a = file?.assets.find((x) => x.asset === asset);
  const [h, setH] = useState<HorizonId>("1h");
  if (!file || !a) return <Empty title={F().noForecast} />;
  const f = a.forecasts.find((x) => x.horizon === h) ?? a.forecasts[0];
  return (
    <div className="space-y-3">
      <header className="px-1">
        <p className="text-[12px] text-muted">{F().title}</p>
        <div className="mt-1 flex items-end justify-between gap-3">
          <h1 className="text-[30px] font-semibold leading-none tracking-[-0.035em]">{a.asset}</h1>
          <div className="text-right">
            <div className="num text-[22px] font-semibold leading-none">{priceUsd(a.price)}</div>
            <div className={`num mt-1 text-[12.5px] ${(a.change24hPct ?? 0) >= 0 ? "text-yes" : "text-no"}`}>{signedPctRaw(a.change24hPct)} · 24ч</div>
          </div>
        </div>
        {a.dataQuality.issues.length > 0 && (
          <ul className={`mt-2.5 space-y-0.5 text-[12px] ${a.dataQuality.status === "insufficient" ? "text-no" : "text-warn"}`}>
            {a.dataQuality.issues.map((i) => (
              <li key={i}>• {i}</li>
            ))}
          </ul>
        )}
      </header>

      <Chips label={F().title} options={HORIZONS.map((v) => ({ value: v, label: F().horizon[v] ?? v }))} value={h} onChange={setH} />

      {f && <ForecastCard f={f} />}
      {f && <ChartCard a={a} f={f} />}
      {f && <FactorsCard f={f} />}
      {f && <AnalysisCard f={f} />}
      {f && <AccuracyCard asset={a.asset} horizon={f.horizon} />}
      <LevelsCard a={a} />
      <StructureCard a={a} />
      <AssetContextCard asset={a.asset} file={file} />
    </div>
  );
}

function ForecastCard({ f }: { f: HorizonForecast }) {
  const now = Date.now();
  const left = f.target - now;
  return (
    <section className={block}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">{F().horizon[f.horizon]}</h2>
        {f.p && <BasisTag basis={f.basis} />}
      </div>
      {!f.p ? (
        <p className="mt-3 text-[13px] text-warn">
          {F().status[f.status] ?? ""}
          {f.statusReason ? `: ${f.statusReason}` : ""}
        </p>
      ) : (
        <>
          <div className="mt-3">
            <ProbBar p={f.p} size="lg" />
          </div>
          <p className="mt-2.5 text-[11.5px] leading-snug text-muted">{F().basisHint[f.basis]}</p>
          <div className="mt-3.5 grid grid-cols-2 gap-x-3 gap-y-3.5 border-t border-line pt-3.5">
            <Stat label={F().range80} value={f.range ? `${priceUsd(f.range.lo)} – ${priceUsd(f.range.hi)}` : "—"} hint={f.range ? `${F().median} ${priceUsd(f.range.mid)}` : undefined} />
            <Stat label={F().expectedVol} value={pctRaw(f.sigmaHPct)} hint={f.flatBandPct !== null ? F().flatBand(pctRaw(f.flatBandPct)) : undefined} />
            <Stat label={F().issued} value={dateTime(f.origin)} text hint={`${F().target}: ${dateTime(f.target)}`} />
            <Stat label={F().regimeLabel} value={f.regime ? F().regime[f.regime] : "—"} text hint={`${F().next}: ${dateTime(f.nextIssueAt)}`} />
          </div>
          {left > 0 && left < 0.25 * (f.target - f.origin) && <p className="mt-3 text-[12px] text-warn">{F().stale(duration(left))}</p>}
          {forecastExpired(f, now) && <p className="mt-3 text-[12px] text-warn">{F().horizonPassed(dateTime(f.target))}</p>}
          {!f.onTime && left > 0 && <p className="mt-1.5 text-[11.5px] text-muted">{F().late}</p>}
        </>
      )}
    </section>
  );
}

function ChartCard({ a, f }: { a: AssetForecast; f: HorizonForecast }) {
  const span: Record<HorizonId, { src: "5m" | "1h"; ms: number }> = {
    "5m": { src: "5m", ms: 3 * 3_600_000 },
    "15m": { src: "5m", ms: 8 * 3_600_000 },
    "1h": { src: "5m", ms: 24 * 3_600_000 },
    "4h": { src: "1h", ms: 48 * 3_600_000 },
    "24h": { src: "1h", ms: 7 * 86_400_000 },
    "7d": { src: "1h", ms: 7 * 86_400_000 },
  };
  const s = span[f.horizon];
  const series = s.src === "5m" ? a.chart5m : a.chart1h;
  const pts = series.filter(([t]) => t >= f.origin - s.ms);
  if (!f.range || pts.length < 2) return null;
  return (
    <section className={block}>
      <SectionTitle>{F().chartTitle}</SectionTitle>
      <div className="mt-2">
        <ForecastChart points={pts} forecast={f} levels={a.levels} />
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-muted">{F().chartHint}</p>
    </section>
  );
}

function FactorsCard({ f }: { f: HorizonForecast }) {
  if (!f.p) return null;
  const up = (f.factors ?? []).filter((x) => x.contribution > 0).slice(0, 5);
  const down = (f.factors ?? []).filter((x) => x.contribution < 0).slice(0, 5);
  const max = Math.max(0.01, ...(f.factors ?? []).map((x) => Math.abs(x.contribution)));
  const list = (items: typeof up, tone: "yes" | "no") =>
    items.length === 0 ? (
      <p className="text-[12px] text-muted">{F().factorsNone}</p>
    ) : (
      <ul className="space-y-2">
        {items.map((x) => (
          <li key={x.id}>
            <div className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="truncate">{F().factor[x.id] ?? x.id}</span>
              <span className={`num shrink-0 ${tone === "yes" ? "text-yes" : "text-no"}`}>{`${x.contribution > 0 ? "+" : "−"}${dec(Math.abs(x.contribution), 3)}`}</span>
            </div>
            <span className="mt-1 block h-1 overflow-hidden rounded-full bg-line">
              <span className={`block h-full rounded-full ${tone === "yes" ? "bg-yes/70" : "bg-no/70"}`} style={{ width: `${(Math.abs(x.contribution) / max) * 100}%` }} />
            </span>
          </li>
        ))}
      </ul>
    );
  return (
    <section className={block}>
      <SectionTitle>{F().factorsTitle}</SectionTitle>
      {f.basis === "baseline" || !f.factors ? (
        <p className="mt-2 text-[12.5px] leading-relaxed text-muted">{F().factorsBaseline}</p>
      ) : (
        <>
          <div className="mt-3 space-y-4">
            <div>
              <h3 className="mb-2 text-[12px] font-semibold text-yes">{F().factorsUp}</h3>
              {list(up, "yes")}
            </div>
            <div>
              <h3 className="mb-2 text-[12px] font-semibold text-no">{F().factorsDown}</h3>
              {list(down, "no")}
            </div>
          </div>
          <p className="mt-3 text-[11px] leading-snug text-muted">{F().factorsNote}</p>
        </>
      )}
    </section>
  );
}

/** Collapsed by default: modules, sources, missing inputs, effect of the extra layers, verified quality. */
function AnalysisCard({ f }: { f: HorizonForecast }) {
  const [open, setOpen] = useState(false);
  const an = f.analysis;
  const ms = f.quality.multiSource ?? null;
  if (!an || !f.p) return null;
  const used = an.modules.filter((m) => m.use === "used");
  const pp = (x: number) => `${x >= 0 ? "+" : "−"}${dec(Math.abs(x) * 100, 1)} п.п.`;
  return (
    <section className={block}>
      <SectionTitle
        aside={
          <button type="button" className="text-[12px] text-phosphor" onClick={() => setOpen((v) => !v)}>
            {open ? F().analysisHide : F().analysisShow}
          </button>
        }
      >
        {F().analysisTitle}
      </SectionTitle>
      <p className="mt-1.5 text-[12.5px] text-muted">
        {F().analysisEngine[an.engine]}
        {an.layers.length > 0 && `: ${an.layers.map((l) => F().analysisModule[l] ?? l).join(", ")}`}
      </p>
      {open && (
        <div className="mt-3 space-y-3 text-[12.5px]">
          <div>
            <h3 className="mb-1.5 text-[12px] font-semibold text-muted">{F().analysisModules}</h3>
            <ul className="space-y-1">
              {an.modules.map((m) => {
                const v = ms?.layers.find((l) => l.id === m.id);
                return (
                  <li key={m.id} className="flex items-baseline justify-between gap-2">
                    <span className="truncate">{F().analysisModule[m.id] ?? m.id}</span>
                    <span className={`shrink-0 text-[11.5px] ${m.use === "used" ? "text-yes" : "text-muted"}`}>
                      {m.use === "used" || m.use === "research_only" || !v ? F().analysisUse[m.use] : F().analysisVerdict[v.verdict]}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          <div>
            <h3 className="mb-1.5 text-[12px] font-semibold text-muted">{F().analysisSources}</h3>
            <ul className="space-y-0.5 text-[12px] leading-snug">
              {used.map((m) => (
                <li key={m.id}>• {F().analysisSourceOf[m.id]}</li>
              ))}
            </ul>
          </div>
          {an.missing.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-[12px] font-semibold text-warn">{F().analysisMissing}</h3>
              <ul className="space-y-0.5 text-[12px] leading-snug text-warn">
                {an.missing.slice(0, 6).map((x) => (
                  <li key={x}>• {x}</li>
                ))}
              </ul>
            </div>
          )}
          {an.engine === "multi_source" && an.pCore && (
            <div>
              <h3 className="mb-1.5 text-[12px] font-semibold text-muted">{F().analysisDelta}</h3>
              <div className="grid grid-cols-3 gap-2">
                <Stat label={F().outcome.up} value={pp((f.p[2] ?? 0) - (an.pCore[2] ?? 0))} />
                <Stat label={F().outcome.flat} value={pp((f.p[1] ?? 0) - (an.pCore[1] ?? 0))} />
                <Stat label={F().outcome.down} value={pp((f.p[0] ?? 0) - (an.pCore[0] ?? 0))} />
              </div>
              <p className="mt-1 text-[11px] text-muted">{F().analysisDeltaNote}</p>
            </div>
          )}
          <div>
            <h3 className="mb-1.5 text-[12px] font-semibold text-muted">{F().analysisQuality}</h3>
            {ms?.decision === "multi_source" && ms.combined ? (
              <>
                <p>{F().analysisQualityCombined(dec(ms.combined.gain, 4), ms.combined.pAdj === null ? "—" : dec(ms.combined.pAdj, 3))}</p>
                <p className="mt-0.5 text-muted">
                  {F().analysisDirection}: {share(ms.combined.directionalAccuracy)} / {share(ms.combined.baseDirectionalAccuracy)} (n = {ms.combined.n})
                </p>
              </>
            ) : (
              <p className="text-muted">{F().analysisQualityNone}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function AccuracyCard({ asset, horizon }: { asset: string; horizon: HorizonId }) {
  const v = useForecastValidation();
  if (v.loading) return <section className={`${block} text-[13px] text-muted`}>{F().loadingValidation}</section>;
  const s: ValidationSeries | undefined = v.data?.series.find((x) => x.asset === asset && x.horizon === horizon);
  if (!s) return <section className={`${block} text-[13px] text-muted`}>{F().validationFailed}</section>;
  const o = s.backtest?.oos ?? null;
  const live = s.live?.all ?? null;
  return (
    <section className={`${block} space-y-4`}>
      <SectionTitle>{F().accuracyTitle}</SectionTitle>
      {s.backtest && (
        <p className="text-[12.5px] leading-relaxed">
          <span className="text-muted">{F().decision}: </span>
          <BasisTag basis={s.backtest.decision} /> <span className="text-muted">{s.backtest.decisionReason}</span>
        </p>
      )}
      {o && (
        <div>
          <h3 className="text-[13.5px] font-semibold">{F().backtestTitle}</h3>
          <p className="mt-0.5 text-[11.5px] text-muted">{F().backtestNote(dateTime(o.from), dateTime(o.to), o.model.n)}</p>
          <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3.5">
            <Stat label={F().dirAcc} value={share(o.model.directionalAccuracy)} hint={F().dirAccHint} />
            <Stat label={F().coverage} value={share(o.model.rangeCoverage)} hint={F().coverageHint} />
            <Stat label={F().logLoss} value={`${num(o.model.logLoss)} / ${num(o.baseline.logLoss)}`} hint={`${F().gain} ${num(o.logLossGain, 4)} · ${F().pValue(num(o.pValue))}`} />
            <Stat label={F().dirGain} value={num(o.direction.gain, 4)} hint={F().pValue(num(o.direction.pValue))} />
          </div>
          {Object.keys(o.byRegime).length > 0 && (
            <div className="mt-3.5">
              <h4 className="text-[12px] font-semibold text-muted">{F().byRegimeTitle}</h4>
              <ul className="mt-1.5 space-y-1 text-[12px]">
                {Object.entries(o.byRegime).map(([g, r]) => (
                  <li key={g} className="num flex justify-between gap-2">
                    <span className="truncate">{F().regime[g]} · {r.n}</span>
                    <span className={r.model.logLoss <= r.baseline.logLoss ? "text-yes" : "text-no"}>
                      {num(r.model.logLoss)} / {num(r.baseline.logLoss)} · {share(r.model.directionalAccuracy)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {o.trading.length > 0 && (
            <div className="mt-3.5">
              <h4 className="text-[12px] font-semibold text-muted">{F().tradingTitle}</h4>
              <ul className="mt-1.5 space-y-1 text-[12px]">
                {o.trading.map((tr) => (
                  <li key={tr.margin} className={tr.totalNetPct >= 0 ? "text-yes" : "text-no"}>
                    {F().tradingRow(dec(tr.margin, 1), tr.trades, share(tr.hitRate, 0), signedPctRaw(tr.totalNetPct, 1))}
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-[11px] leading-snug text-muted">{F().tradingNote}</p>
            </div>
          )}
        </div>
      )}
      <div className="border-t border-line pt-3.5">
        <h3 className="text-[13.5px] font-semibold">{F().liveTitle}</h3>
        {!live || live.n === 0 ? (
          <p className="mt-1 text-[12.5px] text-muted">
            {F().liveNone} {s.pending > 0 ? F().liveNote(0, s.pending) : ""}
          </p>
        ) : (
          <>
            <p className="mt-0.5 text-[11.5px] text-muted">{F().liveNote(live.n, s.pending)}</p>
            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3.5">
              <Stat label={F().dirAcc} value={share(live.directionalAccuracy)} hint={`n = ${live.directionalN}`} />
              <Stat label={F().coverage} value={share(live.rangeCoverage)} hint={F().coverageHint} />
              <Stat label={F().logLoss} value={`${num(live.logLoss)} / ${num(live.logLossBase)}`} />
              <Stat label={F().brier} value={`${num(live.brier)} / ${num(live.brierBase)}`} />
            </div>
            {live.calibration.length > 0 && (
              <div className="mt-3.5">
                <h4 className="text-[12px] font-semibold text-muted">{F().calibrationTitle}</h4>
                <table className="num mt-1.5 w-full text-[12px]">
                  <thead className="text-muted">
                    <tr>
                      {F().calibrationHead.map((c) => (
                        <th key={c} className="text-left font-normal">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {live.calibration.map((b) => (
                      <tr key={b.from}>
                        <td>{share(b.predicted, 0)}</td>
                        <td>{share(b.observed, 0)}</td>
                        <td>{b.n}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
      <div className="border-t border-line pt-3.5">
        <h3 className="text-[13.5px] font-semibold">{F().recentTitle}</h3>
        {s.recent.length === 0 ? (
          <p className="mt-1 text-[12.5px] text-muted">{F().recentEmpty}</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {[...s.recent].reverse().slice(0, 15).map((r) => {
              const top = r.p[0] >= r.p[1] && r.p[0] >= r.p[2] ? 0 : r.p[2] >= r.p[1] ? 2 : 1;
              const hit = r.outcome ? r.outcome.y === top : null;
              return (
                <li key={r.origin} className="num flex items-center justify-between gap-2 text-[12px]">
                  <span className="text-muted">{dateTime(r.origin)}</span>
                  <span>
                    {F().outcomeShort[top]} {Math.round((r.p[top] as number) * 100)}%
                  </span>
                  <span className="text-muted">{r.outcome ? signedPctRaw(r.outcome.r * 100) : "—"}</span>
                  <span className={hit === null ? "text-muted" : hit ? "text-yes" : "text-no"}>{r.expired ? F().expired : hit ? F().hit : F().miss}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function LevelsCard({ a }: { a: AssetForecast }) {
  if (a.levels.length === 0) return null;
  return (
    <section className={block}>
      <SectionTitle>{F().levelsTitle}</SectionTitle>
      <ul className="mt-2.5 space-y-1.5">
        {a.levels.map((l) => (
          <li key={`${l.source}-${l.price}`} className="flex items-center justify-between gap-3 text-[13px]">
            <span className="min-w-0">
              <span className={l.kind === "resistance" ? "text-no" : "text-yes"}>{F().levelKind[l.kind]}</span>
              <span className="text-muted"> · {F().levelSource[l.source] ?? l.source}</span>
            </span>
            <span className="num shrink-0">
              {priceUsd(l.price)} <span className="text-muted">({signedPctRaw(l.distancePct)})</span>
            </span>
          </li>
        ))}
      </ul>
      {a.volumeProfile7d && <p className="mt-2.5 text-[11.5px] text-muted">{F().vp(priceUsd(a.volumeProfile7d.poc), priceUsd(a.volumeProfile7d.valueAreaLow), priceUsd(a.volumeProfile7d.valueAreaHigh))}</p>}
    </section>
  );
}

function StructureCard({ a }: { a: AssetForecast }) {
  if (a.timeframes.length === 0) return null;
  return (
    <section className={block}>
      <SectionTitle>{F().structureTitle}</SectionTitle>
      <div className="mt-2.5 space-y-3.5">
        {a.timeframes.map((tf) => (
          <div key={tf.tf} className="border-t border-line pt-3 first:border-0 first:pt-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold">{F().tf[tf.tf]}</span>
              <span className={`text-[12px] font-medium ${tf.structure.trend === "bullish" ? "text-yes" : tf.structure.trend === "bearish" ? "text-no" : "text-muted"}`}>{F().trend[tf.structure.trend]}</span>
            </div>
            {tf.structure.event && <p className="mt-1 text-[12px] text-mint">{F().event[tf.structure.event]}</p>}
            <div className="num mt-2 grid grid-cols-4 gap-2 text-[12px]">
              <MiniStat label={F().rsi} value={tf.rsi14 === null ? "—" : dec(tf.rsi14, 0)} />
              <MiniStat label={F().macd} value={signedPctRaw(tf.macdHistPct, 2)} />
              <MiniStat label={F().bollinger} value={tf.bollingerPos === null ? "—" : `${Math.round(tf.bollingerPos * 100)}%`} />
              <MiniStat label={F().atr} value={pctRaw(tf.atrPct)} />
            </div>
            <p className="num mt-1.5 text-[11.5px] text-muted">
              {F().ema}: {priceUsd(tf.ema20)} / {priceUsd(tf.ema50)}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

const MiniStat = ({ label, value }: { label: string; value: string }) => (
  <div className="min-w-0">
    <div className="truncate text-[10.5px] text-muted">{label}</div>
    <div className="mt-0.5 font-semibold">{value}</div>
  </div>
);

function AssetContextCard({ asset, file }: { asset: string; file: ForecastFile }) {
  const d = file.context.derivatives[asset];
  const of = file.context.orderflow[asset];
  const cv = file.context.crossVenue[asset];
  if (!d && !of && !cv) return null;
  return (
    <section className={`${block} space-y-4`}>
      <div>
        <SectionTitle>{F().contextTitle}</SectionTitle>
        <p className="mt-0.5 text-[11.5px] text-muted">{F().contextNote}</p>
      </div>
      {d?.okx && (
        <div>
          <h3 className="text-[13px] font-semibold">{F().okx}</h3>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">
            <Stat label={F().oi} value={usdBig(d.okx.oiUsd)} hint={F().oiChange(signedPctRaw(d.okx.oiChange1hPct), signedPctRaw(d.okx.oiChange4hPct))} />
            <Stat label={F().funding8h} value={fundingPct(d.okx.funding8h)} />
            <Stat label={F().longShort} value={d.okx.longShortRatio === null ? "—" : dec(d.okx.longShortRatio, 2)} />
            <Stat label={F().takerBuy} value={share(d.okx.takerBuyShare1h)} />
            {d.okx.liquidations1h && <Stat label={F().liquidations} value={usdBig(d.okx.liquidations1h.longUsd + d.okx.liquidations1h.shortUsd)} hint={F().liqValue(usdBig(d.okx.liquidations1h.longUsd), usdBig(d.okx.liquidations1h.shortUsd))} />}
          </div>
        </div>
      )}
      {d?.hyperliquid && (
        <div>
          <h3 className="text-[13px] font-semibold">{F().hyperliquid}</h3>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">
            <Stat label={F().oi} value={usdBig(d.hyperliquid.oiUsd)} />
            <Stat label={F().funding1h} value={fundingPct(d.hyperliquid.funding1h)} />
            <Stat label={F().premium} value={d.hyperliquid.premium === null ? "—" : signedPctRaw(d.hyperliquid.premium * 100, 3)} />
          </div>
        </div>
      )}
      {of && (
        <div>
          <h3 className="text-[13px] font-semibold">{F().orderflowTitle}</h3>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">
            <Stat label={F().bookImbalance} value={signedPctRaw(of.imbalance1 * 100, 0)} tone={of.imbalance1 >= 0 ? "yes" : "no"} hint={`${usdBig(of.bidUsd1)} / ${usdBig(of.askUsd1)}`} />
            <Stat label={F().spread} value={of.spreadBps < 0.01 ? "< 0,01 bps" : `${dec(of.spreadBps, 2)} bps`} />
            <Stat label={F().buyShare(duration(of.trades.windowSec * 1000))} value={share(of.trades.buyShare, 0)} />
            <Stat label={F().largeTrades(usdBig(of.trades.largeThresholdUsd))} value={String(of.trades.largeCount)} hint={of.trades.largeCount ? `${usdBig(of.trades.largeBuyUsd)} / ${usdBig(of.trades.largeSellUsd)}` : undefined} />
            <Stat label={F().cvd} value={usdBig(of.cvd1hUsd, true)} tone={(of.cvd1hUsd ?? 0) >= 0 ? "yes" : "no"} />
          </div>
          {of.absorption && <p className="mt-2 text-[12px] text-mint">{F().absorption[of.absorption]}</p>}
          <p className="mt-2 text-[11px] text-muted">{F().bookNote}</p>
        </div>
      )}
      {cv && (
        <div>
          <h3 className="text-[13px] font-semibold">{F().crossTitle}</h3>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">
            <Stat label={F().coinbasePremium} value={cv.coinbasePremiumBps === null ? "—" : `${dec(cv.coinbasePremiumBps, 1)} bps`} />
            <Stat label={F().divergence} value={pctRaw(cv.maxDivergencePct, 3)} />
          </div>
        </div>
      )}
    </section>
  );
}
