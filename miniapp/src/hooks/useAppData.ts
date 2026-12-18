import { useCallback, useEffect, useState } from "react";
import { loadAppData } from "../services/data";
import type { AppData } from "../types";

const EMPTY: AppData = { signals: [], wallets: [], walletDetails: {}, performance: null, status: null, updatedAt: null };

export function useAppData() {
  const [data, setData] = useState<AppData>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    const d = await loadAppData();
    setData(d);
    setFailed(d.status === null && d.signals.length === 0 && d.wallets.length === 0);
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
    const id = window.setInterval(() => void reload(), 5 * 60_000);
    return () => window.clearInterval(id);
  }, [reload]);

  return { data, loading, failed, reload };
}
