import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type {
  GlobalBacklogSegment,
  GlobalFeedStats,
  LeaderboardFile,
  PerformanceFile,
  SignalsFile,
  SportsRefCache,
  WalletsFile,
  WorkerState,
} from "./types.js";
import { safeJsonParse } from "./utils/json.js";
import { createLogger, errorMessage } from "./utils/logger.js";

const log = createLogger("storage");
const execFileAsync = promisify(execFile);

export type DataFileName = "state" | "signals" | "leaderboard" | "wallets" | "performance";
export const DATA_FILES: readonly DataFileName[] = ["state", "signals", "leaderboard", "wallets", "performance"];
/** Files of the crypto module: separate from the Polymarket files, never overwrite them. */
export type CryptoDataFileName = "crypto-state" | "crypto-signals" | "crypto-wallets" | "crypto-forecasts" | "crypto-context" | "crypto-ext-live";
export type StorageKey = DataFileName | CryptoDataFileName;

export interface LoadResult<T> {
  value: T;
  /** Where the value came from: primary file, backup, git history or defaults. */
  source: "primary" | "backup" | "git" | "default";
}

/** Persistence abstraction: JSON files in the repo (default) or Supabase. */
export interface StorageAdapter {
  readonly kind: string;
  load<T>(name: StorageKey, validate: (raw: unknown) => T | null, fallback: () => T): Promise<LoadResult<T>>;
  save(name: StorageKey, value: unknown): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Atomic file helpers                                                 */
/* ------------------------------------------------------------------ */

export async function atomicWriteJson(file: string, value: unknown): Promise<void> {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  // Make sure what we write can be read back before touching the real file.
  JSON.parse(json);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const handle = await fs.open(tmp, "w");
  try {
    await handle.writeFile(json, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, file);
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* JSON file storage (GitHub repository)                               */
/* ------------------------------------------------------------------ */

export interface JsonFileStorageOptions {
  /** Try previous committed versions from git history when both file and backup are corrupt. */
  gitRecovery?: boolean;
}

export class JsonFileStorage implements StorageAdapter {
  readonly kind = "json-files";

  constructor(
    private readonly dir: string,
    private readonly opts: JsonFileStorageOptions = {},
  ) {}

  fileOf(name: StorageKey): string {
    return path.join(this.dir, `${name}.json`);
  }

  private backupOf(name: StorageKey): string {
    return path.join(this.dir, ".backup", `${name}.json.bak`);
  }

  async load<T>(name: StorageKey, validate: (raw: unknown) => T | null, fallback: () => T): Promise<LoadResult<T>> {
    const attempt = (text: string | null): T | null => {
      if (text === null || text.trim() === "") return null;
      const parsed = safeJsonParse(text);
      return parsed.ok ? validate(parsed.value) : null;
    };

    const primaryText = await readText(this.fileOf(name));
    const primary = attempt(primaryText);
    if (primary !== null) return { value: primary, source: "primary" };
    if (primaryText !== null) log.warn(`${name}.json is corrupt or invalid, trying backup`);

    const backup = attempt(await readText(this.backupOf(name)));
    if (backup !== null) {
      log.warn(`${name}.json restored from local backup`);
      return { value: backup, source: "backup" };
    }

    if (this.opts.gitRecovery && primaryText !== null) {
      const fromGit = await this.recoverFromGit(name, attempt);
      if (fromGit !== null) {
        log.warn(`${name}.json restored from git history`);
        return { value: fromGit, source: "git" };
      }
    }
    if (primaryText !== null) log.error(`${name}.json could not be recovered; starting from defaults`);
    return { value: fallback(), source: "default" };
  }

  private async recoverFromGit<T>(name: StorageKey, attempt: (text: string | null) => T | null): Promise<T | null> {
    const file = this.fileOf(name);
    try {
      const cwd = path.dirname(file);
      const { stdout: root } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd });
      const rel = path.relative(root.trim(), file);
      const { stdout } = await execFileAsync("git", ["log", "-n", "10", "--format=%H", "--", rel], { cwd: root.trim() });
      for (const sha of stdout.split("\n").map((s) => s.trim()).filter(Boolean)) {
        try {
          const { stdout: content } = await execFileAsync("git", ["show", `${sha}:${rel}`], {
            cwd: root.trim(),
            maxBuffer: 64 * 1024 * 1024,
          });
          const value = attempt(content);
          if (value !== null) return value;
        } catch {
          // try the next commit
        }
      }
    } catch (err) {
      log.debug(`git recovery unavailable: ${errorMessage(err)}`);
    }
    return null;
  }

  async save(name: StorageKey, value: unknown): Promise<void> {
    const file = this.fileOf(name);
    // Keep the previous valid version as a local backup before replacing it.
    const current = await readText(file);
    if (current !== null && safeJsonParse(current).ok) {
      await fs.mkdir(path.dirname(this.backupOf(name)), { recursive: true });
      await fs.writeFile(this.backupOf(name), current, "utf8");
    }
    await atomicWriteJson(file, value);
  }
}

/* ------------------------------------------------------------------ */
/* Supabase storage (optional). Table schema (SQL):                    */
/*   create table psm_state (key text primary key, value jsonb not null,*/
/*     updated_at timestamptz not null default now());                 */
/* Uses the PostgREST endpoint; the key never leaves the worker.       */
/* ------------------------------------------------------------------ */

export class SupabaseStorage implements StorageAdapter {
  readonly kind = "supabase";

  constructor(
    private readonly url: string,
    private readonly key: string,
    private readonly table: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private headers(): Record<string, string> {
    return { apikey: this.key, authorization: `Bearer ${this.key}`, "content-type": "application/json" };
  }

  async load<T>(name: StorageKey, validate: (raw: unknown) => T | null, fallback: () => T): Promise<LoadResult<T>> {
    try {
      const res = await this.fetchImpl(
        `${this.url.replace(/\/$/, "")}/rest/v1/${encodeURIComponent(this.table)}?key=eq.${encodeURIComponent(name)}&select=value`,
        { headers: this.headers() },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = (await res.json()) as Array<{ value: unknown }>;
      const value = rows[0] ? validate(rows[0].value) : null;
      if (value !== null) return { value, source: "primary" };
    } catch (err) {
      log.error(`supabase load ${name} failed: ${errorMessage(err)}`);
      throw err; // do not silently reset remote state on transient errors
    }
    return { value: fallback(), source: "default" };
  }

  async save(name: StorageKey, value: unknown): Promise<void> {
    const res = await this.fetchImpl(`${this.url.replace(/\/$/, "")}/rest/v1/${encodeURIComponent(this.table)}`, {
      method: "POST",
      headers: { ...this.headers(), prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key: name, value, updated_at: new Date().toISOString() }),
    });
    if (!res.ok) throw new Error(`supabase save ${name} failed: HTTP ${res.status}`);
  }
}

/* ------------------------------------------------------------------ */
/* Defaults + structural validation                                    */
/* ------------------------------------------------------------------ */

export function defaultState(): WorkerState {
  return {
    version: 1,
    baselineCompleted: false,
    baselineAt: null,
    lastRunAt: null,
    lastSuccessAt: null,
    checkpoints: { globalTradesTs: null, globalBacklog: [], leaderboardAt: null, walletActivity: {} },
    globalFeedStats: null,
    sportsRef: { leagues: {}, leaguesFetchedAt: null, teams: {} },
    processedTrades: {},
    sentSignals: {},
    consensusAlerts: {},
    recentTrades: [],
    marketCache: {},
    telegram: { updateOffset: 0, subscribers: [], adminAlertAt: null },
    walletRefreshCursor: 0,
    activitySweepCursor: 0,
    errors: [],
    counters: { runs: 0, signalsCreated: 0, alertsSent: 0, tradesSeen: 0 },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const isBacklogSegment = (v: unknown): v is GlobalBacklogSegment =>
  isObj(v) &&
  typeof v.cursor === "string" &&
  v.cursor !== "" &&
  numOrNull(v.untilTs) !== null &&
  numOrNull(v.readToTs) !== null &&
  numOrNull(v.createdAt) !== null &&
  typeof v.silent === "boolean";

function validateSportsRef(raw: unknown): SportsRefCache {
  const out: SportsRefCache = { leagues: {}, leaguesFetchedAt: null, teams: {} };
  if (!isObj(raw)) return out;
  out.leaguesFetchedAt = numOrNull(raw.leaguesFetchedAt);
  if (isObj(raw.leagues)) {
    for (const [id, v] of Object.entries(raw.leagues)) {
      if (Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string" && (typeof v[2] === "string" || v[2] === null)) out.leagues[id] = [v[0], v[1], v[2]];
    }
  }
  if (isObj(raw.teams)) {
    for (const [code, v] of Object.entries(raw.teams)) {
      if (!isObj(v) || numOrNull(v.fetchedAt) === null || !isObj(v.names)) continue;
      const names: Record<string, string> = {};
      for (const [k, n] of Object.entries(v.names)) if (typeof n === "string") names[k] = n;
      out.teams[code] = { fetchedAt: v.fetchedAt as number, names };
    }
  }
  return out;
}

/** Validates state and fills missing fields with defaults (forward compatible). */
export function validateState(raw: unknown): WorkerState | null {
  if (!isObj(raw) || raw.version !== 1 || typeof raw.baselineCompleted !== "boolean") return null;
  const d = defaultState();
  const cp = isObj(raw.checkpoints) ? raw.checkpoints : {};
  const tg = isObj(raw.telegram) ? raw.telegram : {};
  const counters = isObj(raw.counters) ? raw.counters : {};
  return {
    ...d,
    baselineCompleted: raw.baselineCompleted,
    baselineAt: numOrNull(raw.baselineAt),
    lastRunAt: numOrNull(raw.lastRunAt),
    lastSuccessAt: numOrNull(raw.lastSuccessAt),
    checkpoints: {
      globalTradesTs: numOrNull(cp.globalTradesTs),
      globalBacklog: Array.isArray(cp.globalBacklog) ? cp.globalBacklog.filter(isBacklogSegment) : [],
      leaderboardAt: numOrNull(cp.leaderboardAt),
      walletActivity: isObj(cp.walletActivity) ? (cp.walletActivity as Record<string, number>) : {},
    },
    globalFeedStats: isObj(raw.globalFeedStats) ? (raw.globalFeedStats as unknown as GlobalFeedStats) : null,
    sportsRef: validateSportsRef(raw.sportsRef),
    processedTrades: isObj(raw.processedTrades) ? (raw.processedTrades as Record<string, number>) : {},
    sentSignals: isObj(raw.sentSignals) ? (raw.sentSignals as Record<string, number>) : {},
    consensusAlerts: isObj(raw.consensusAlerts) ? (raw.consensusAlerts as WorkerState["consensusAlerts"]) : {},
    recentTrades: Array.isArray(raw.recentTrades) ? (raw.recentTrades as WorkerState["recentTrades"]) : [],
    marketCache: isObj(raw.marketCache) ? (raw.marketCache as WorkerState["marketCache"]) : {},
    telegram: {
      updateOffset: numOrNull(tg.updateOffset) ?? 0,
      subscribers: Array.isArray(tg.subscribers) ? tg.subscribers.filter((s): s is string => typeof s === "string") : [],
      adminAlertAt: numOrNull(tg.adminAlertAt),
    },
    walletRefreshCursor: numOrNull(raw.walletRefreshCursor) ?? 0,
    activitySweepCursor: numOrNull(raw.activitySweepCursor) ?? 0,
    errors: Array.isArray(raw.errors) ? (raw.errors as WorkerState["errors"]).slice(-20) : [],
    counters: {
      runs: numOrNull(counters.runs) ?? 0,
      signalsCreated: numOrNull(counters.signalsCreated) ?? 0,
      alertsSent: numOrNull(counters.alertsSent) ?? 0,
      tradesSeen: numOrNull(counters.tradesSeen) ?? 0,
    },
  };
}

export const defaultSignals = (): SignalsFile => ({ updatedAt: null, signals: [] });
export const defaultLeaderboard = (): LeaderboardFile => ({ updatedAt: null, entries: [] });
export const defaultWallets = (): WalletsFile => ({ updatedAt: null, wallets: {} });
export const defaultPerformance = (): PerformanceFile => ({ updatedAt: null, records: [], summary: null });

export function validateSignals(raw: unknown): SignalsFile | null {
  return isObj(raw) && Array.isArray(raw.signals) ? { updatedAt: numOrNull(raw.updatedAt), signals: raw.signals as SignalsFile["signals"] } : null;
}
export function validateLeaderboard(raw: unknown): LeaderboardFile | null {
  return isObj(raw) && Array.isArray(raw.entries) ? { updatedAt: numOrNull(raw.updatedAt), entries: raw.entries as LeaderboardFile["entries"] } : null;
}
export function validateWallets(raw: unknown): WalletsFile | null {
  return isObj(raw) && isObj(raw.wallets) ? { updatedAt: numOrNull(raw.updatedAt), wallets: raw.wallets as WalletsFile["wallets"] } : null;
}
export function validatePerformance(raw: unknown): PerformanceFile | null {
  return isObj(raw) && Array.isArray(raw.records)
    ? { updatedAt: numOrNull(raw.updatedAt), records: raw.records as PerformanceFile["records"], summary: (raw.summary ?? null) as PerformanceFile["summary"] }
    : null;
}

export interface DataBundle {
  state: WorkerState;
  signals: SignalsFile;
  leaderboard: LeaderboardFile;
  wallets: WalletsFile;
  performance: PerformanceFile;
}

/** Loads every file independently: one corrupt file never wipes the others. */
export async function loadAll(storage: StorageAdapter): Promise<{ data: DataBundle; sources: Record<DataFileName, LoadResult<unknown>["source"]> }> {
  const [state, signals, leaderboard, wallets, performance] = await Promise.all([
    storage.load("state", validateState, defaultState),
    storage.load("signals", validateSignals, defaultSignals),
    storage.load("leaderboard", validateLeaderboard, defaultLeaderboard),
    storage.load("wallets", validateWallets, defaultWallets),
    storage.load("performance", validatePerformance, defaultPerformance),
  ]);
  return {
    data: { state: state.value, signals: signals.value, leaderboard: leaderboard.value, wallets: wallets.value, performance: performance.value },
    sources: { state: state.source, signals: signals.source, leaderboard: leaderboard.source, wallets: wallets.source, performance: performance.source },
  };
}

export async function saveAll(storage: StorageAdapter, data: DataBundle): Promise<void> {
  // Sequential on purpose: a failure leaves already written files intact.
  await storage.save("signals", data.signals);
  await storage.save("leaderboard", data.leaderboard);
  await storage.save("wallets", data.wallets);
  await storage.save("performance", data.performance);
  await storage.save("state", data.state);
}
