import { useCallback, useEffect, useState } from "react";
import { getJsonArray, getJsonItem, setItem } from "../services/storage";
import { applyTheme } from "../services/telegram";

export interface Settings {
  minVolume: number;
  minScore: number;
  notifications: boolean;
  theme: "system" | "dark" | "light";
  /** Ambient Matrix background (still respects prefers-reduced-motion). */
  ambient: boolean;
}

export const DEFAULT_SETTINGS: Settings = { minVolume: 0, minScore: 0, notifications: true, theme: "system", ambient: true };

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [favorites, setFavorites] = useState<string[]>([]);

  useEffect(() => {
    void getJsonItem("settings", DEFAULT_SETTINGS).then((s) => {
      setSettings(s);
      applyTheme(s.theme);
    });
    void getJsonArray("favorites").then(setFavorites);
  }, []);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void setItem("settings", JSON.stringify(next));
      if (patch.theme) applyTheme(patch.theme);
      return next;
    });
  }, []);

  const toggleFavorite = useCallback((address: string) => {
    setFavorites((prev) => {
      const next = prev.includes(address) ? prev.filter((a) => a !== address) : [...prev, address];
      void setItem("favorites", JSON.stringify(next));
      return next;
    });
  }, []);

  return { settings, update, favorites, toggleFavorite };
}
