import type { CryptoData, CryptoMarketFile, CryptoSignal, CryptoSmartMoneyFile } from "../types/crypto";

const BASE = `${import.meta.env.BASE_URL}data/`;

async function getJson<T>(name: string): Promise<T | null> {
  try {
    const res = await fetch(`${BASE}${name}?t=${Math.floor(Date.now() / 60000)}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Loads the crypto files. Missing files (module not enabled yet) degrade to an empty, "disabled" state. */
export async function loadCryptoData(): Promise<CryptoData> {
  const [market, signals, smartMoney] = await Promise.all([
    getJson<CryptoMarketFile>("crypto-market.json"),
    getJson<{ updatedAt: number | null; signals: CryptoSignal[] }>("crypto-signals.json"),
    getJson<CryptoSmartMoneyFile>("crypto-smart-money.json"),
  ]);
  return {
    market: market && Array.isArray(market.assets) ? market : null,
    signals: Array.isArray(signals?.signals) ? signals.signals : [],
    signalsUpdatedAt: signals?.updatedAt ?? null,
    smartMoney: smartMoney && Array.isArray(smartMoney.wallets) ? smartMoney : null,
    disabled: !market && !signals && !smartMoney,
  };
}
