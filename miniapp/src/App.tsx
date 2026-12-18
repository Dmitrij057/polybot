import { MotionConfig, motion } from "motion/react";
import { ChevronLeft } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppHeader } from "./components/AppHeader";
import { BottomNav, type Tab } from "./components/BottomNav";
import { MatrixCanvas } from "./components/MatrixCanvas";
import { SignalDetailsSheet } from "./components/SignalDetailsSheet";
import { useAppData } from "./hooks/useAppData";
import { useBackButton } from "./hooks/useBackButton";
import { useSettings } from "./hooks/useSettings";
import { t } from "./i18n";
import { haptic, inTelegram } from "./services/telegram";
import { InfoScreen } from "./screens/InfoScreen";
import { ProfileScreen, type InfoPage } from "./screens/ProfileScreen";
import { SignalsScreen } from "./screens/SignalsScreen";
import { SmartMoneyScreen } from "./screens/SmartMoneyScreen";
import { WalletScreen } from "./screens/WalletScreen";
import type { Signal } from "./types";

type Route = { kind: "wallet"; address: string } | { kind: "signal"; signal: Signal } | { kind: "info"; page: InfoPage };

/** Is the resolved colour scheme dark? (Matrix rain is a dark-theme effect only.) */
function useDarkScheme(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme !== "light");
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(document.documentElement.dataset.theme !== "light"));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

export default function App() {
  const { data, loading, failed, reload } = useAppData();
  const { settings, update, favorites, toggleFavorite } = useSettings();
  const [tab, setTab] = useState<Tab>("signals");
  const [stack, setStack] = useState<Route[]>([]);
  const dark = useDarkScheme();

  const push = useCallback((r: Route) => {
    haptic();
    setStack((s) => [...s, r]);
  }, []);
  const pop = useCallback(() => setStack((s) => s.slice(0, -1)), []);
  useBackButton(stack.length > 0 ? pop : null);

  // A signal opens as a sheet over the screen beneath it; every other route is a full screen.
  const top = stack[stack.length - 1];
  const sheetSignal = top?.kind === "signal" ? top.signal : null;
  const base = [...stack].reverse().find((r) => r.kind !== "signal") as Exclude<Route, { kind: "signal" }> | undefined;
  const baseKey = base ? (base.kind === "wallet" ? `wallet:${base.address}` : `info:${base.page}`) : `tab:${tab}`;

  // Remember scroll per screen: returning to the feed lands where the user left it.
  const scrollMemory = useRef(new Map<string, number>());
  const lastKey = useRef(baseKey);
  useLayoutEffect(() => {
    if (lastKey.current === baseKey) return;
    scrollMemory.current.set(lastKey.current, window.scrollY);
    lastKey.current = baseKey;
    window.scrollTo({ top: scrollMemory.current.get(baseKey) ?? 0 });
  }, [baseKey]);

  const openWallet = useCallback((address: string) => push({ kind: "wallet", address }), [push]);
  const openSignal = useCallback((signal: Signal) => push({ kind: "signal", signal }), [push]);
  const openProfile = useCallback(() => {
    haptic("select");
    setStack([]);
    setTab("profile");
  }, []);

  let content;
  if (base?.kind === "wallet") {
    content = (
      <WalletScreen
        address={base.address}
        data={data}
        isFavorite={favorites.includes(base.address)}
        onToggleFavorite={() => {
          haptic("select");
          toggleFavorite(base.address);
        }}
        onOpenWallet={openWallet}
        onOpenSignal={openSignal}
      />
    );
  } else if (base?.kind === "info") {
    content = <InfoScreen page={base.page} data={data} />;
  } else if (tab === "signals") {
    content = <SignalsScreen data={data} loading={loading} failed={failed} settings={settings} reload={reload} onOpenWallet={openWallet} onOpenSignal={openSignal} />;
  } else if (tab === "wallets") {
    content = <SmartMoneyScreen data={data} loading={loading} favorites={favorites} onOpenWallet={openWallet} />;
  } else {
    content = <ProfileScreen data={data} settings={settings} update={update} favorites={favorites} onOpenWallet={openWallet} onOpenPage={(page) => push({ kind: "info", page })} />;
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="app-backdrop" aria-hidden />
      <MatrixCanvas enabled={settings.ambient && dark} />
      <div className="pt-safe relative z-10 min-h-dvh">
        <div className="sticky top-[calc(var(--safe-top,0px)+env(safe-area-inset-top,0px))] z-20 mx-auto max-w-xl px-4 pt-2">
          <AppHeader loading={loading} failed={failed} updatedAt={data.updatedAt} onOpenProfile={openProfile} />
        </div>
        <main className="pb-nav mx-auto max-w-xl px-4 pt-4">
          {base && !inTelegram() && (
            <button onClick={pop} className="mb-3 inline-flex min-h-9 items-center gap-1 rounded-full pr-3 text-[14px] font-medium text-muted hover:text-ink">
              <ChevronLeft size={18} aria-hidden /> {t.nav.back.replace(/^‹\s*/, "")}
            </button>
          )}
          <motion.div key={baseKey} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 260, damping: 30 }}>
            {content}
          </motion.div>
        </main>
      </div>
      <BottomNav
        tab={tab}
        onChange={(next) => {
          haptic("select");
          setStack([]);
          setTab(next);
        }}
      />
      <SignalDetailsSheet signal={sheetSignal} onClose={pop} onOpenWallet={openWallet} />
    </MotionConfig>
  );
}
