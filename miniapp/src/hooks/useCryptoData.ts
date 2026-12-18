import { useCallback, useEffect, useState } from "react";
import { loadCryptoData } from "../services/cryptoData";
import type { CryptoData } from "../types/crypto";

const EMPTY: CryptoData = { forecast: null, market: null, signals: [], signalsUpdatedAt: null, smartMoney: null, disabled: false };

/** Crypto files are loaded lazily: only once the Crypto section has been opened. */
export function useCryptoData(active: boolean) {
  const [data, setData] = useState<CryptoData>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setData(await loadCryptoData());
    setLoaded(true);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!active) return;
    if (!loaded) void reload();
    const id = window.setInterval(() => void reload(), 5 * 60_000);
    return () => window.clearInterval(id);
  }, [active, loaded, reload]);

  return { data, loading: loading || (active && !loaded), reload };
}
