import { MotionConfig, motion } from "motion/react";
import { ChevronLeft } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppHeader } from "./components/AppHeader";
import { BottomNav, type Tab } from "./components/BottomNav";
import { MatrixCanvas } from "./components/MatrixCanvas";
import { SignalDetailsSheet } from "./components/SignalDetailsSheet";
import { useAppData } from "./hooks/useAppData";
import { useCryptoData } from "./hooks/useCryptoData";
import { useBackButton } from "./hooks/useBackButton";
import { useSettings } from "./hooks/useSettings";
import { t } from "./i18n";
import { haptic, inTelegram } from "./services/telegram";
import type { CryptoView } from "./screens/CryptoScreen";
import { Skeleton } from "./components/States";
import { InfoScreen } from "./screens/InfoScreen";
import { ProfileScreen, type InfoPage } from "./screens/ProfileScreen";
import { SignalsScreen } from "./screens/SignalsScreen";
import { SmartMoneyScreen } from "./screens/SmartMoneyScreen";
import { WalletScreen } from "./screens/WalletScreen";
import type { Signal } from "./types";
import { useTickers } from "./hooks/useLiveMarket";

/** Polymarket is paused: its tabs are hidden (code kept). Set to true to bring them back. */
const POLYMARKET_ENABLED = false;
const VISIBLE_TABS: readonly Tab[] = POLYMARKET_ENABLED ? ["signals", "wallets", "crypto", "profile"] : ["crypto", "profile"];

// The Crypto section is a separate chunk: Polymarket users never download it.
const CryptoScreen = lazy(() => import("./screens/CryptoScreen").then((m) => ({ default: m.CryptoScreen })));
const CryptoSignalScreen = lazy(() => import("./screens/CryptoSignalScreen").then((m) => ({ default: m.CryptoSignalScreen })));
const CryptoWalletScreen = lazy(() => import("./screens/CryptoWalletScreen").then((m) => ({ default: m.CryptoWalletScreen })));
const CryptoForecastScreen = lazy(() => import("./screens/CryptoForecastScreen").then((m) => ({ default: m.CryptoForecastScreen })));
const LiveCryptoScreen = lazy(() => import("./screens/LiveCryptoScreen").then((m) => ({ default: m.LiveCryptoScreen })));
const CryptoContextScreen = lazy(() => import("./screens/CryptoContextScreen").then((m) => ({ default: m.CryptoContextScreen })));

type Route =
  | { kind: "wallet"; address: string }
  | { kind: "signal"; signal: Signal }
  | { kind: "info"; page: InfoPage }
  | { kind: "cryptoSignal"; id: string }
  | { kind: "cryptoWallet"; address: string }
  | { kind: "cryptoForecast"; asset: string }
  | { kind: "cryptoContext" };

function routeKey(r: Exclude<Route, { kind: "signal" }>): string {
  switch (r.kind) {
    case "wallet":
      return `wallet:${r.address}`;
    case "info":
      return `info:${r.page}`;
    case "cryptoSignal":
      return `crypto-signal:${r.id}`;
    case "cryptoWallet":
      return `crypto-wallet:${r.address}`;
    case "cryptoForecast":
      return `crypto-forecast:${r.asset}`;
    case "cryptoContext":
      return "crypto-context";
  }
}

/** Is the resolved colour scheme dark? (Picks the palette of the background rain.) */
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
  const [tab, setTab] = useState<Tab>(POLYMARKET_ENABLED ? "signals" : "crypto");
  const [stack, setStack] = useState<Route[]>([]);
  const [cryptoView, setCryptoView] = useState<CryptoView>("forecast");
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
  const baseKey = base ? routeKey(base) : `tab:${tab}`;
  const tickers = useTickers();
  const crypto = useCryptoData(tab === "crypto" || (base !== undefined && base.kind.startsWith("crypto")));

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
  } else if (base?.kind === "cryptoSignal") {
    content = <CryptoSignalScreen id={base.id} data={crypto.data} />;
  } else if (base?.kind === "cryptoWallet") {
    content = <CryptoWalletScreen address={base.address} data={crypto.data} />;
  } else if (base?.kind === "cryptoForecast") {
    content = <CryptoForecastScreen asset={base.asset} data={crypto.data} />;
  } else if (base?.kind === "cryptoContext") {
    content = <CryptoContextScreen data={crypto.data} />;
  } else if (tab === "crypto" && !POLYMARKET_ENABLED) {
    content = <LiveCryptoScreen tickers={tickers} forecast={crypto.data.forecast} />;
  } else if (tab === "crypto") {
    content = (
      <CryptoScreen
        data={crypto.data}
        loading={crypto.loading}
        view={cryptoView}
        onView={setCryptoView}
        reload={() => void crypto.reload()}
        onOpenSignal={(s) => push({ kind: "cryptoSignal", id: s.id })}
        onOpenWallet={(address) => push({ kind: "cryptoWallet", address })}
        onOpenForecast={(asset) => push({ kind: "cryptoForecast", asset })}
        onOpenContext={() => push({ kind: "cryptoContext" })}
      />
    );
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
      <MatrixCanvas enabled={settings.ambient} dark={dark} />
      <div className="pt-safe relative z-10 min-h-dvh">
        <div className="sticky top-[max(var(--safe-top,0px),env(safe-area-inset-top,0px))] z-20 mx-auto max-w-xl px-4 pt-2">
          {POLYMARKET_ENABLED ? (
            <AppHeader loading={loading} failed={failed} updatedAt={data.updatedAt} onOpenProfile={openProfile} />
          ) : (
            <AppHeader loading={tickers.fetchedAt === null && !tickers.error} failed={tickers.error !== null && tickers.fetchedAt === null} updatedAt={tickers.fetchedAt} onOpenProfile={openProfile} />
          )}
        </div>
        <main className="pb-nav mx-auto max-w-xl px-4 pt-4">
          {base && !inTelegram() && (
            <button onClick={pop} className="mb-3 inline-flex min-h-9 items-center gap-1 rounded-full pr-3 text-[14px] font-medium text-muted hover:text-ink">
              <ChevronLeft size={18} aria-hidden /> {t.nav.back.replace(/^‹\s*/, "")}
            </button>
          )}
          <motion.div key={baseKey} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 260, damping: 30 }}>
            <Suspense fallback={<Skeleton rows={3} height="h-40" />}>{content}</Suspense>
          </motion.div>
        </main>
      </div>
      <BottomNav
        tabs={VISIBLE_TABS}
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
