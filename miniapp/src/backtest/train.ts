/** Refits the signal's weights on all history → src/live/model.json. Usage: npm run train -w miniapp (every half year; see README). */
import { writeFile } from "node:fs/promises";
import { sampleMarket, targetBars } from "../live/backtest";
import { MODEL_TFS, type ModelFile } from "../live/signal";
import { TF_MS } from "../live/types";
import { walkForward } from "./fit";
import { loadMarket } from "./load";

const SINCE = Date.UTC(2021, 0, 1);
const FIRST_VERSION = Date.UTC(2022, 6, 1);
/** Shrinks the weights towards zero, per row: chosen with the factors on 2022–2025. */
const LAMBDA = 0.05;

/** 1 January and 1 July of every year since the first version. */
function halfYears(nowMs: number): number[] {
  const out: number[] = [];
  for (let y = 2022; ; y++) {
    for (const m of [0, 6]) {
      const t = Date.UTC(y, m, 1);
      if (t > nowMs) return out;
      if (t >= FIRST_VERSION) out.push(t);
    }
  }
}

async function main() {
  const now = Date.now();
  const starts = halfYears(now);
  const model: ModelFile = { id: new Date(now).toISOString().slice(0, 10), versions: {} };
  for (const tf of MODEL_TFS) {
    const errors: Record<string, string> = {};
    const series = await loadMarket(tf, SINCE, now, errors);
    // Weights fitted on a different set of coins than the app shows would be a silent change of the model.
    if (Object.keys(errors).length) throw new Error(`${tf}: ${JSON.stringify(errors)}`);
    const bars = targetBars(tf);
    const rows = sampleMarket(tf, series, Math.max(1, Math.floor(bars / 4)), SINCE, now).map((s) => ({ t: s.t + TF_MS[tf], x: s.readings.map((r) => r.x), up: s.r > 0 }));
    model.versions[tf] = walkForward(rows, starts, bars * TF_MS[tf], LAMBDA).map((v) => ({
      from: v.from,
      bias: Number(v.bias.toFixed(5)),
      w: Object.fromEntries(Object.entries(v.w).map(([k, x]) => [k, Number(x.toFixed(5))])) as typeof v.w,
    }));
    console.log(`${tf}: ${rows.length} rows, last weights ${JSON.stringify(model.versions[tf]?.at(-1))}`);
  }
  await writeFile(new URL("../live/model.json", import.meta.url), JSON.stringify(model, null, 1) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
