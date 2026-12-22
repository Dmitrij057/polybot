/**
 * Continues the journal of live signals: new ones are written down, finished ones get their result.
 * Usage: npm run journal -w miniapp -- --log ../data/signal-journal.jsonl --out public/data/signal-journal.json
 */
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { advance, emptyJournal, journalFile, loadFrom, type Closed, type JournalState } from "../live/journal";
import { MODEL, SETUP_IDS, SETUPS } from "../live/signal";
import { tape, type Tapes } from "../live/tape";
import { arg } from "./args";
import { loadMarket } from "./load";

/** The exchange publishes a finished candle a moment after its end. */
const LAG_MS = 60_000;

async function read(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

async function main() {
  const logPath = arg("--log", "../data/signal-journal.jsonl");
  const outPath = arg("--out", "public/data/signal-journal.json");
  const now = Date.now() - LAG_MS;
  const saved = await read(outPath);
  // A damaged file stops the run here: starting over would silently erase the record.
  let state: JournalState = saved === null ? emptyJournal(now) : pick(JSON.parse(saved) as JournalState);
  const all = ((await read(logPath)) ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Closed);
  const fresh: Closed[] = [];
  for (const id of SETUP_IDS) {
    const errors: Record<string, string> = {};
    const tapes: Tapes = {};
    for (const tf of SETUPS[id].tfs) tapes[tf] = tape(tf, await loadMarket(tf, loadFrom(state, id, tf, now), now, errors));
    // The indicators compare the coins with each other; with some missing the signals would differ from the app's. The next run catches up.
    if (Object.keys(errors).length) {
      console.error(`${id}: skipped, ${JSON.stringify(errors)}`);
      continue;
    }
    const r = advance(state, id, tapes, now, MODEL);
    state = r.state;
    fresh.push(...r.closed);
  }
  if (fresh.length) await appendFile(logPath, fresh.map((c) => JSON.stringify(c) + "\n").join(""));
  await writeFile(outPath, JSON.stringify(journalFile(state, [...all, ...fresh], now)) + "\n");
  console.log(`${fresh.length} signal(s) closed, ${state.open.length} open, ${all.length + fresh.length} in the log.`);
}

const pick = ({ since, checkedTo, open }: JournalState): JournalState => ({ since, checkedTo, open });

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
