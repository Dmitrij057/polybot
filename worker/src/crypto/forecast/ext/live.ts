import type { StorageAdapter } from "../../../storage.js";
import type { HttpClient } from "../../../utils/http.js";
import { errorMessage } from "../../../utils/logger.js";
import type { ExtLive } from "../engine.js";
import type { ModelsFile } from "../model-file.js";
import { EXT_VERSION, LAYERS, loadLayerSeries, type LayerId } from "./layers.js";
import { makeSeries, type PitSeries } from "./pit.js";
import type { SmartWallet } from "./smartmoney.js";
import { smartMoneySeries } from "./smartmoney.js";

/**
 * Live inputs of the additional layers. Only layers used by a deployed multi-source
 * model are fetched (none → no requests at all). Derived series are trimmed to the
 * recent window the features read and cached in `crypto-ext-live` with a TTL per layer.
 */

const MIN = 60_000;
const D = 86_400_000;
export const LIVE_TTL_MS: Record<LayerId, number> = {
  derivatives: 30 * MIN,
  orderflow: 0,
  smartmoney: 60 * MIN,
  onchain: 6 * 60 * MIN,
  macro: 6 * 60 * MIN,
  derivatives_rt: 0,
};
/** Derived points kept per series: the features never look further back than 14 days. */
const KEEP_MS = 16 * D;

interface StoredSeries {
  id: string;
  source: string;
  p: Array<[number, number, number]>;
}

export interface ExtLiveFile {
  version: 1;
  extVersion: string;
  layers: Partial<Record<LayerId, Record<string, { updatedAt: number; series: Record<string, StoredSeries>; errors: string[] }>>>;
}

export const emptyExtLive = (): ExtLiveFile => ({ version: 1, extVersion: EXT_VERSION, layers: {} });

export function validateExtLive(raw: unknown): ExtLiveFile | null {
  const o = raw as ExtLiveFile | null;
  return o && o.version === 1 && o.extVersion === EXT_VERSION && typeof o.layers === "object" ? o : null;
}

/** Layers the deployed models need (deployable only). */
export function neededLayers(models: ModelsFile | null): LayerId[] {
  const out = new Set<LayerId>();
  for (const m of Object.values(models?.models ?? {})) {
    if (!m.ext || m.ext.extVersion !== EXT_VERSION) continue;
    for (const l of m.ext.layers) if (LAYERS[l as LayerId]?.deployable && l !== "orderflow") out.add(l as LayerId);
  }
  return [...out];
}

export interface ExtLiveDeps {
  http: HttpClient;
  storage: StorageAdapter;
  models: ModelsFile | null;
  assets: string[];
  now: number;
  deadline: number;
  persist: boolean;
  /** Reviewed Smart Money wallets with their fills (only when the smartmoney layer is deployed). */
  smartWallets?: () => Promise<SmartWallet[]>;
}

export async function loadExtLive(deps: ExtLiveDeps): Promise<{ live: ExtLive; refreshed: string[]; errors: string[] }> {
  const live: ExtLive = { series: {}, errors: {} };
  const layers = neededLayers(deps.models);
  if (layers.length === 0) return { live, refreshed: [], errors: [] };
  const { value: file } = await deps.storage.load("crypto-ext-live", validateExtLive, emptyExtLive);
  const refreshed: string[] = [];
  const errors: string[] = [];
  for (const l of layers) {
    const byAsset = (file.layers[l] ??= {});
    for (const a of deps.assets) {
      const cur = byAsset[a];
      if ((!cur || deps.now - cur.updatedAt >= LIVE_TTL_MS[l]) && Date.now() < deps.deadline) {
        try {
          const lc = { http: deps.http, archive: { cacheDir: null, now: deps.now, concurrency: 4 }, from: deps.now - 31 * D, to: deps.now };
          const sm = l === "smartmoney" && deps.smartWallets ? smartMoneySeries(await deps.smartWallets(), a, deps.now - 3 * D, deps.now) : undefined;
          const r = await loadLayerSeries(l, a, lc, sm ? { smartMoney: sm } : undefined);
          const series: Record<string, StoredSeries> = {};
          for (const [k, s] of Object.entries(r.series)) series[k] = { id: s.id, source: s.source, p: s.points.filter((p) => p.t >= deps.now - KEEP_MS).map((p) => [p.t, p.a, p.v]) };
          byAsset[a] = { updatedAt: deps.now, series, errors: r.errors };
          refreshed.push(`${l}:${a}`);
        } catch (err) {
          errors.push(`слой ${l} ${a}: ${errorMessage(err)}`);
        }
      }
      const entry = byAsset[a];
      if (!entry) continue;
      const target = (live.series[a] ??= {});
      for (const [k, s] of Object.entries(entry.series)) target[k] = makeSeries(s.id, s.source, s.p.map(([t, at, v]) => ({ t, a: at, v }))) as PitSeries;
      if (entry.errors.length) (live.errors[a] ??= {})[l] = entry.errors;
    }
  }
  if (deps.persist && refreshed.length) await deps.storage.save("crypto-ext-live", file);
  return { live, refreshed, errors };
}
