import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { mapLimit, sleep } from "../../../utils/concurrency.js";
import { createLogger, errorMessage } from "../../../utils/logger.js";

/**
 * Binance public data archive (data.binance.vision): daily / monthly ZIP files with
 * one CSV each. Files are uploaded the day after the period ends, which is why
 * every value read from here gets an explicit availability time (see sources.ts).
 */

const log = createLogger("crypto-archive");
export const BINANCE_ARCHIVE_URL = "https://data.binance.vision";

/** Extracts the first file of a ZIP archive (stored or deflated). */
export function unzipFirst(buf: Uint8Array): string {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.readUInt32LE(0) !== 0x04034b50) throw new Error("not a zip archive");
  const method = b.readUInt16LE(8);
  let compSize = b.readUInt32LE(18);
  const nameLen = b.readUInt16LE(26);
  const extraLen = b.readUInt16LE(28);
  const start = 30 + nameLen + extraLen;
  const flags = b.readUInt16LE(6);
  if (flags & 0x08 || compSize === 0) {
    // Sizes are in the data descriptor: read them from the central directory.
    const eocd = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error("zip: no end of central directory");
    const cdOffset = b.readUInt32LE(eocd + 16);
    compSize = b.readUInt32LE(cdOffset + 20);
  }
  const data = b.subarray(start, start + compSize);
  if (method === 0) return data.toString("utf8");
  if (method === 8) return inflateRawSync(data).toString("utf8");
  throw new Error(`zip: unsupported method ${method}`);
}

export type ArchiveFetch = (url: string) => Promise<Uint8Array | null>;

/** GET with retries; 404 → null (the file does not exist). */
export const defaultArchiveFetch: ArchiveFetch = async (url) => {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": "polybot-crypto-research/1.0" }, signal: AbortSignal.timeout(30_000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      if (attempt >= 4) throw new Error(`${url}: ${errorMessage(err)}`);
      await sleep(1000 * 2 ** attempt);
    }
  }
};

export interface ArchiveOptions {
  cacheDir: string | null;
  fetch?: ArchiveFetch;
  concurrency?: number;
  now: number;
}

/**
 * CSV text of one archive file, cached on disk. Missing files are cached as
 * missing only when they are old enough (≥ 3 days) to be sure they will not appear.
 */
export async function archiveCsv(rel: string, opts: ArchiveOptions, periodEnd: number): Promise<string | null> {
  const file = opts.cacheDir ? path.join(opts.cacheDir, "binance-archive", rel.replace(/\.zip$/, ".csv")) : null;
  const missing = file ? `${file}.missing` : null;
  if (file && existsSync(file)) return readFileSync(file, "utf8");
  if (missing && existsSync(missing)) return null;
  const buf = await (opts.fetch ?? defaultArchiveFetch)(`${BINANCE_ARCHIVE_URL}/${rel}`);
  if (!buf) {
    if (missing && opts.now - periodEnd > 3 * 86_400_000) {
      mkdirSync(path.dirname(missing), { recursive: true });
      writeFileSync(missing, "");
    }
    return null;
  }
  const csv = unzipFirst(buf);
  if (file) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, csv);
  }
  return csv;
}

export const DAY = 86_400_000;
export const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
export const isoMonth = (t: number) => new Date(t).toISOString().slice(0, 7);

/** Downloads daily files for [from, to) in parallel; returns [dayStart, csv] for the existing ones. */
export async function dailyFiles(relOf: (day: string) => string, from: number, to: number, opts: ArchiveOptions): Promise<Array<[number, string]>> {
  const days: number[] = [];
  for (let d = Math.floor(from / DAY) * DAY; d < to; d += DAY) days.push(d);
  let done = 0;
  const out = await mapLimit(days, opts.concurrency ?? 8, async (d) => {
    const csv = await archiveCsv(relOf(isoDay(d)), opts, d + DAY);
    if (++done % 250 === 0) log.info(`archive ${relOf("…")}: ${done}/${days.length}`);
    return csv === null ? null : ([d, csv] as [number, string]);
  });
  return out.filter((x): x is [number, string] => x !== null);
}

/** Monthly files for [from, to); the current (incomplete) month is skipped. */
export async function monthlyFiles(relOf: (month: string) => string, from: number, to: number, opts: ArchiveOptions): Promise<Array<[number, string]>> {
  const months: number[] = [];
  const d = new Date(from);
  let cur = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  while (cur < to) {
    months.push(cur);
    const x = new Date(cur);
    cur = Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 1);
  }
  const out = await mapLimit(months, opts.concurrency ?? 6, async (m) => {
    const x = new Date(m);
    const end = Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 1);
    if (end > opts.now) return null;
    const csv = await archiveCsv(relOf(isoMonth(m)), opts, end);
    return csv === null ? null : ([m, csv] as [number, string]);
  });
  return out.filter((x): x is [number, string] => x !== null);
}

/** CSV rows without the header line (Binance archives have a header since 2022, older files none). */
export function csvRows(csv: string): string[][] {
  return csv
    .trim()
    .split("\n")
    .map((l) => l.trim().split(","))
    .filter((r) => r.length > 1 && /^[\d.\-]/.test(r[0] ?? "") && !/[a-z]/i.test(r[0] ?? "x"));
}

/** Parses "2026-12-17 03:05:00" (UTC) or epoch ms/µs. */
export function parseTime(s: string): number {
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n > 1e14 ? Math.floor(n / 1000) : n;
  }
  return Date.parse(`${s.replace(" ", "T")}Z`);
}
