import { useCallback, useEffect, useState } from "react";
import { TabBar, type Tab } from "./components/TabBar";
import { useAppData } from "./hooks/useAppData";
import { useBackButton } from "./hooks/useBackButton";
import { useSettings } from "./hooks/useSettings";
import { t } from "./i18n";
import { haptic } from "./services/telegram";
import { InfoScreen } from "./screens/InfoScreen";
import { ProfileScreen, type InfoPage } from "./screens/ProfileScreen";
import { SignalDetail } from "./screens/SignalDetail";
import { SignalsScreen } from "./screens/SignalsScreen";
import { SmartMoneyScreen } from "./screens/SmartMoneyScreen";
import { WalletScreen } from "./screens/WalletScreen";
import type { Signal } from "./types";

type Route = { kind: "wallet"; address: string } | { kind: "signal"; signal: Signal } | { kind: "info"; page: InfoPage };

export default function App() {
  const { data, loading, failed, reload } = useAppData();
  const { settings, update, favorites, toggleFavorite } = useSettings();
  const [tab, setTab] = useState<Tab>("signals");
  const [stack, setStack] = useState<Route[]>([]);

  const push = useCallback((r: Route) => {
    haptic();
    setStack((s) => [...s, r]);
  }, []);
  const pop = useCallback(() => setStack((s) => s.slice(0, -1)), []);
  useBackButton(stack.length > 0 ? pop : null);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [stack.length, tab]);

  const openWallet = useCallback((address: string) => push({ kind: "wallet", address }), [push]);
  const openSignal = useCallback((signal: Signal) => push({ kind: "signal", signal }), [push]);
  const current = stack[stack.length - 1];

  let content;
  if (current?.kind === "wallet") {
    content = (
      <WalletScreen
        address={current.address}
        data={data}
        isFavorite={favorites.includes(current.address)}
        onToggleFavorite={() => {
          haptic("select");
          toggleFavorite(current.address);
        }}
        onOpenWallet={openWallet}
        onOpenSignal={openSignal}
      />
    );
  } else if (current?.kind === "signal") {
    content = <SignalDetail signal={current.signal} onOpenWallet={openWallet} />;
  } else if (current?.kind === "info") {
    content = <InfoScreen page={current.page} data={data} />;
  } else if (tab === "signals") {
    content = <SignalsScreen data={data} loading={loading} failed={failed} settings={settings} reload={reload} onOpenWallet={openWallet} onOpenSignal={openSignal} />;
  } else if (tab === "wallets") {
    content = <SmartMoneyScreen data={data} loading={loading} favorites={favorites} onOpenWallet={openWallet} />;
  } else {
    content = <ProfileScreen data={data} settings={settings} update={update} favorites={favorites} onOpenWallet={openWallet} onOpenPage={(page) => push({ kind: "info", page })} />;
  }

  return (
    <div className="pt-safe min-h-screen">
      <main className="mx-auto max-w-xl px-4 pb-28 pt-4">
        {stack.length > 0 && (
          <button onClick={pop} className="mb-3 text-[14px] font-medium text-muted [.tg_&]:hidden">
            {t.nav.back}
          </button>
        )}
        {content}
      </main>
      <TabBar
        tab={tab}
        onChange={(t) => {
          haptic("select");
          setStack([]);
          setTab(t);
        }}
      />
    </div>
  );
}
