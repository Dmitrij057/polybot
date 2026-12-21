import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Runs `fn` now and then `intervalMs` after each run finishes, only while the page is visible.
 * Runs never overlap; coming back to the app triggers one immediate run (no burst of missed ticks).
 */
export function usePolling(fn: () => Promise<void>, intervalMs: number, deps: unknown[]): { refresh: () => void } {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const runRef = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    let running = false;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (alive && !document.hidden) timer = window.setTimeout(run, intervalMs);
    };
    async function run() {
      if (!alive || running || document.hidden) return;
      running = true;
      window.clearTimeout(timer);
      try {
        await fnRef.current();
      } finally {
        running = false;
        schedule();
      }
    }
    runRef.current = () => void run();
    const onVisibility = () => {
      if (document.hidden) window.clearTimeout(timer);
      else void run();
    };
    document.addEventListener("visibilitychange", onVisibility);
    void run();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps]);

  return { refresh: useCallback(() => runRef.current(), []) };
}

/** Current time, re-rendered every `ms` (for "updated N seconds ago"). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}
