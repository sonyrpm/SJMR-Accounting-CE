// Sales / purchase form layout choice, for this PC and this browser or window only (no company setting, no migration).
// Default = the new calmer layout. "Classic" brings the old crowded layout back.
import { useEffect, useState } from "react";

export const FORM_CLASSIC_KEY = "sjmr.form-classic";
export const FORM_LAYOUT_EVENT = "sjmr-form-layout";

type Store = Pick<Storage, "getItem" | "setItem">;

/** The browser storage, or null where it is blocked (reading `window.localStorage` itself can throw). */
export function browserStore(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readFormClassic(store: Store | null | undefined): boolean {
  try {
    return store?.getItem(FORM_CLASSIC_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeFormClassic(store: Store | null | undefined, classic: boolean): void {
  try {
    store?.setItem(FORM_CLASSIC_KEY, classic ? "1" : "0");
  } catch {
    // Storage can be blocked; the choice then lasts until the window closes (the event below still tells every open form).
  }
}

/** Number of "More details" fields that hold a value, shown beside the closed section so nothing is hidden by surprise. */
export function filledCount(values: Array<string | number | null | undefined>): number {
  return values.filter((v) => String(v ?? "").trim() !== "").length;
}

/** True while the classic layout is chosen. Follows the Settings switch at once. */
export function useFormClassic(): boolean {
  const [classic, setClassic] = useState(() => readFormClassic(browserStore()));
  useEffect(() => {
    const sync = () => setClassic(readFormClassic(browserStore()));
    window.addEventListener(FORM_LAYOUT_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(FORM_LAYOUT_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return classic;
}
