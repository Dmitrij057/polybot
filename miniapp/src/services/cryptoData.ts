import type { CryptoData, CryptoMarketFile, CryptoSignal, CryptoSmartMoneyFile } from "../types/crypto";
import type { ForecastFile, ValidationFile } from "../types/crypto-forecast";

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
  const [forecast, market, signals, smartMoney] = await Promise.all([
    getJson<ForecastFile>("crypto-forecast.json"),
    getJson<CryptoMarketFile>("crypto-market.json"),
    getJson<{ updatedAt: number | null; signals: CryptoSignal[] }>("crypto-signals.json"),
    getJson<CryptoSmartMoneyFile>("crypto-smart-money.json"),
  ]);
  return {
    forecast: forecast && Array.isArray(forecast.assets) ? forecast : null,
    market: market && Array.isArray(market.assets) ? market : null,
    signals: Array.isArray(signals?.signals) ? signals.signals : [],
    signalsUpdatedAt: signals?.updatedAt ?? null,
    smartMoney: smartMoney && Array.isArray(smartMoney.wallets) ? smartMoney : null,
    disabled: !forecast && !market && !signals && !smartMoney,
  };
}

let validationCache: { at: number; value: ValidationFile | null } | null = null;

/** Forecast accuracy statistics: loaded only when a forecast detail screen opens (cached for 5 minutes). */
export async function loadForecastValidation(): Promise<ValidationFile | null> {
  if (validationCache && Date.now() - validationCache.at < 5 * 60_000) return validationCache.value;
  const v = await getJson<ValidationFile>("crypto-forecast-validation.json");
  const value = v && Array.isArray(v.series) ? v : null;
  validationCache = { at: Date.now(), value };
  return value;
}
