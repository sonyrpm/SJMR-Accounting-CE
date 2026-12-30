import { useCallback, useEffect, useRef, useState } from "react";
import { clampSaveDelay, isElectronUi, useUiPrefs } from "@/lib/ui-prefs";

/** Electron only: keep Save disabled after the green confirmation for the configured seconds. */
export function useSaveGate() {
  // Fix 689: the delay is this user's own choice when saved, otherwise the company value (published by the app shell)
  const { saveDelaySec } = useUiPrefs();
  const [hold, setHold] = useState(false);
  const timer = useRef(0);
  const release = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = 0;
    setHold(false);
  }, []);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  const afterSuccess = useCallback(() => {
    if (!isElectronUi()) return;
    const sec = clampSaveDelay(saveDelaySec ?? 10);
    setHold(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      setHold(false);
    }, sec * 1000);
  }, [saveDelaySec]);
  const afterError = useCallback(() => {
    release();
  }, [release]);
  return { hold, afterSuccess, afterError, release };
}
