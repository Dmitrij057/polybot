import { useEffect } from "react";
import { inTelegram, WebApp } from "../services/telegram";

/** Shows Telegram's native BackButton while `onBack` is set. */
export function useBackButton(onBack: (() => void) | null): void {
  useEffect(() => {
    if (!inTelegram()) return;
    if (!onBack) {
      WebApp.BackButton.hide();
      return;
    }
    WebApp.BackButton.show();
    WebApp.BackButton.onClick(onBack);
    return () => {
      WebApp.BackButton.offClick(onBack);
      WebApp.BackButton.hide();
    };
  }, [onBack]);
}
