import { promises as fs } from "node:fs";
import path from "node:path";
import type { LoadResult, StorageAdapter } from "../storage.js";
import { safeJsonParse } from "../utils/json.js";
import type { CryptoConfig } from "./config.js";
import type { CryptoSignalsFile, CryptoState, CryptoWalletsFile, WatchedWallet } from "./types.js";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function defaultCryptoState(): CryptoState {
  return { version: 1, lastRunAt: null, lastSuccessAt: null, oiSnapshots: {}, sources: {}, consensusSeen: {}, statsCursor: 0, counters: { runs: 0, signalsCreated: 0 } };
}
export const defaultCryptoSignals = (): CryptoSignalsFile => ({ updatedAt: null, signals: [] });
export const defaultCryptoWallets = (): CryptoWalletsFile => ({ updatedAt: null, wallets: {}, events: [] });

/** Forward compatible: unknown/missing fields fall back to defaults instead of wiping the file. */
export function validateCryptoState(raw: unknown): CryptoState | null {
  if (!isObj(raw) || raw.version !== 1) return null;
  const d = defaultCryptoState();
  const counters = isObj(raw.counters) ? raw.counters : {};
  return {
    ...d,
    lastRunAt: numOrNull(raw.lastRunAt),
    lastSuccessAt: numOrNull(raw.lastSuccessAt),
    oiSnapshots: isObj(raw.oiSnapshots) ? (raw.oiSnapshots as CryptoState["oiSnapshots"]) : {},
    sources: isObj(raw.sources) ? (raw.sources as CryptoState["sources"]) : {},
    consensusSeen: isObj(raw.consensusSeen) ? (raw.consensusSeen as CryptoState["consensusSeen"]) : {},
    statsCursor: numOrNull(raw.statsCursor) ?? 0,
    counters: { runs: numOrNull(counters.runs) ?? 0, signalsCreated: numOrNull(counters.signalsCreated) ?? 0 },
  };
}
export function validateCryptoSignals(raw: unknown): CryptoSignalsFile | null {
  return isObj(raw) && Array.isArray(raw.signals) ? { updatedAt: numOrNull(raw.updatedAt), signals: raw.signals as CryptoSignalsFile["signals"] } : null;
}
export function validateCryptoWallets(raw: unknown): CryptoWalletsFile | null {
  return isObj(raw) && isObj(raw.wallets)
    ? { updatedAt: numOrNull(raw.updatedAt), wallets: raw.wallets as CryptoWalletsFile["wallets"], events: Array.isArray(raw.events) ? (raw.events as CryptoWalletsFile["events"]) : [] }
    : null;
}

export interface CryptoBundle {
  state: CryptoState;
  signals: CryptoSignalsFile;
  wallets: CryptoWalletsFile;
}

export async function loadCrypto(storage: StorageAdapter): Promise<{ data: CryptoBundle; sources: Record<string, LoadResult<unknown>["source"]> }> {
  const [state, signals, wallets] = await Promise.all([
    storage.load("crypto-state", validateCryptoState, defaultCryptoState),
    storage.load("crypto-signals", validateCryptoSignals, defaultCryptoSignals),
    storage.load("crypto-wallets", validateCryptoWallets, defaultCryptoWallets),
  ]);
  return {
    data: { state: state.value, signals: signals.value, wallets: wallets.value },
    sources: { "crypto-state": state.source, "crypto-signals": signals.source, "crypto-wallets": wallets.source },
  };
}

export async function saveCrypto(storage: StorageAdapter, data: CryptoBundle): Promise<void> {
  // Signals first (history matters most), state last: a crash re-runs the step instead of skipping it.
  await storage.save("crypto-signals", data.signals);
  await storage.save("crypto-wallets", data.wallets);
  await storage.save("crypto-state", data.state);
}

/* ------------------------------------------------------------------ */
/* Watchlist                                                           */
/* ------------------------------------------------------------------ */

export const isEvmAddress = (a: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(a);

/**
 * Parses the watchlist file: { "wallets": [{ "address": "0x…", "label": "…", "group": "…", "note": "…" }] }.
 * Invalid entries are skipped (reported), never guessed.
 */
export function parseWatchlist(raw: unknown): { wallets: WatchedWallet[]; invalid: string[] } {
  const invalid: string[] = [];
  const out = new Map<string, WatchedWallet>();
  const list = isObj(raw) && Array.isArray(raw.wallets) ? raw.wallets : Array.isArray(raw) ? raw : [];
  for (const item of list) {
    const address = typeof item === "string" ? item : isObj(item) && typeof item.address === "string" ? item.address : null;
    if (!address || !isEvmAddress(address.trim())) {
      invalid.push(String(address ?? JSON.stringify(item)).slice(0, 60));
      continue;
    }
    const a = address.trim().toLowerCase();
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null);
    out.set(a, { address: a, label: isObj(item) ? str(item.label) : null, group: isObj(item) ? str(item.group)?.toLowerCase() ?? null : null, note: isObj(item) ? str(item.note) : null });
  }
  return { wallets: [...out.values()], invalid };
}

/** Watchlist = file (data/<CRYPTO_WATCHLIST_FILE>) ∪ CRYPTO_WATCH_WALLETS. File entries win (they carry labels). */
export async function loadWatchlist(dataDir: string, cfg: CryptoConfig): Promise<{ wallets: WatchedWallet[]; invalid: string[] }> {
  let fromFile: { wallets: WatchedWallet[]; invalid: string[] } = { wallets: [], invalid: [] };
  try {
    const text = await fs.readFile(path.join(dataDir, path.basename(cfg.CRYPTO_WATCHLIST_FILE)), "utf8");
    const parsed = safeJsonParse(text);
    if (parsed.ok) fromFile = parseWatchlist(parsed.value);
    else fromFile.invalid.push(`${cfg.CRYPTO_WATCHLIST_FILE}: invalid JSON`);
  } catch {
    // no file → only env
  }
  const fromEnv = parseWatchlist(cfg.CRYPTO_WATCH_WALLETS.split(",").map((s) => s.trim()).filter(Boolean));
  const map = new Map(fromEnv.wallets.map((w) => [w.address, w]));
  for (const w of fromFile.wallets) map.set(w.address, w);
  return { wallets: [...map.values()].slice(0, cfg.SM_MAX_WALLETS), invalid: [...fromFile.invalid, ...fromEnv.invalid] };
}
