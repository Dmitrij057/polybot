import { useEffect, useState } from "react";
import { loadForecastValidation } from "../services/cryptoData";
import type { ValidationFile } from "../types/crypto-forecast";

export function useForecastValidation() {
  const [state, setState] = useState<{ loading: boolean; data: ValidationFile | null }>({ loading: true, data: null });
  useEffect(() => {
    let alive = true;
    void loadForecastValidation().then((data) => alive && setState({ loading: false, data }));
    return () => {
      alive = false;
    };
  }, []);
  return state;
}
