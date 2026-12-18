import { useRef } from "react";
import type { Signal } from "../types";
import { t } from "../i18n";
import { SignalDetail } from "../screens/SignalDetail";
import { BottomSheet } from "./BottomSheet";

/** Signal details as a bottom sheet over the screen it was opened from. */
export function SignalDetailsSheet({ signal, onClose, onOpenWallet }: { signal: Signal | null; onClose: () => void; onOpenWallet: (a: string) => void }) {
  // Keep the last signal so the content stays in place while the sheet slides out.
  const last = useRef<Signal | null>(signal);
  if (signal) last.current = signal;
  return (
    <BottomSheet open={signal !== null} onClose={onClose} title={t.sheet.signalDetails} hideTitle>
      {last.current && <SignalDetail signal={last.current} onOpenWallet={onOpenWallet} />}
    </BottomSheet>
  );
}
