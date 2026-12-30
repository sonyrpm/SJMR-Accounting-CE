import { useEffect, useState } from "react";
import { searchHasChild, stripChildQuery, withChildQuery } from "@/lib/doc-open";

export { searchHasChild, stripChildQuery, withChildQuery } from "@/lib/doc-open";
import { isIphone } from "@/lib/iphone";

export type UiPrefs = {
  openNewWindowBrowser: boolean;
  openNewWindowElectron: boolean;
  scrollBrowser: boolean;
  scrollElectron: boolean;
  hscrollBrowser: boolean;
  hscrollElectron: boolean;
  saveDelaySec: number;
};

export const DEFAULT_UI_PREFS: UiPrefs = {
  openNewWindowBrowser: false,
  openNewWindowElectron: false,
  scrollBrowser: false,
  scrollElectron: false,
  hscrollBrowser: false,
  hscrollElectron: false,
  saveDelaySec: 10,
};

export function clampSaveDelay(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 10;
  return Math.min(60, Math.max(1, n));
}

type OfficeWindow = { openWindow?: unknown };

export function isElectronUi(): boolean {
  if (typeof window === "undefined") return false;
  const office = (window as Window & { sjmrOffice?: OfficeWindow }).sjmrOffice;
  return typeof office?.openWindow === "function";
}

let prefs: UiPrefs = { ...DEFAULT_UI_PREFS };
let prefsReady = false;
const listeners = new Set<() => void>();

export function currentUiPrefs(): UiPrefs {
  return prefs;
}

export function uiPrefsReady(): boolean {
  return prefsReady;
}

export function markUiPrefsReady(next: boolean) {
  prefsReady = next;
}

export function resetUiPrefs() {
  prefs = { ...DEFAULT_UI_PREFS };
  prefsReady = false;
  if (typeof document !== "undefined") {
    document.documentElement.classList.remove("sjmr-vscroll", "sjmr-hscroll");
  }
  listeners.forEach((fn) => fn());
}

export function wantsNewWindow(next: UiPrefs = prefs): boolean {
  if (isIphone()) return false; // a second window has no way back when SJMR runs from its icon
  return isElectronUi() ? next.openNewWindowElectron !== false : next.openNewWindowBrowser !== false;
}

export function wantsVerticalScroll(next: UiPrefs = prefs): boolean {
  return isElectronUi() ? Boolean(next.scrollElectron) : Boolean(next.scrollBrowser);
}

export function wantsHorizontalScroll(next: UiPrefs = prefs): boolean {
  return isElectronUi() ? Boolean(next.hscrollElectron) : Boolean(next.hscrollBrowser);
}

export function publishUiPrefs(next: UiPrefs) {
  prefs = next;
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("sjmr-vscroll", wantsVerticalScroll(next));
    document.documentElement.classList.toggle("sjmr-hscroll", wantsHorizontalScroll(next));
  }
  listeners.forEach((fn) => fn());
}

export function prefsFromSettings(row: {
  ui_new_window_browser?: boolean | null;
  ui_new_window_electron?: boolean | null;
  ui_scroll_browser?: boolean | null;
  ui_scroll_electron?: boolean | null;
  ui_hscroll_browser?: boolean | null;
  ui_hscroll_electron?: boolean | null;
  ui_save_delay_sec?: number | null;
} | null | undefined): UiPrefs {
  if (!row) return { ...DEFAULT_UI_PREFS };
  return {
    openNewWindowBrowser: row.ui_new_window_browser === true,
    openNewWindowElectron: row.ui_new_window_electron === true,
    scrollBrowser: Boolean(row.ui_scroll_browser),
    scrollElectron: Boolean(row.ui_scroll_electron),
    hscrollBrowser: Boolean(row.ui_hscroll_browser),
    hscrollElectron: Boolean(row.ui_hscroll_electron),
    saveDelaySec: clampSaveDelay(row.ui_save_delay_sec ?? 10),
  };
}

export function useUiPrefs(): UiPrefs {
  const [snap, setSnap] = useState(prefs);
  useEffect(() => {
    const pull = () => setSnap({ ...currentUiPrefs() });
    listeners.add(pull);
    pull();
    return () => {
      listeners.delete(pull);
    };
  }, []);
  return snap;
}

const CHILD_KEY = "sjmr-child-window";
let childSurface = false;

export function noteChildWindow() {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem(CHILD_KEY);
  } catch {
    /* storage blocked */
  }
}

/** In-memory only. sessionStorage is copied into pop-ups and must not decide the layout. */
export function stickyChildSurface(): boolean {
  return childSurface;
}

export function resetChildSurfaceForTests() {
  childSurface = false;
}

/** A window that opened as a child stays form-only after a save or List drops the query. */
export function noteChildSurfaceFromLocation(desktopChild: boolean, search: string): boolean {
  if (desktopChild || searchHasChild(search)) childSurface = true;
  return childSurface;
}

/** Electron window registry role. A copied session flag is not enough, and the role grants no permission. */
export function desktopRole(): "main" | "child" | "browser" {
  if (typeof window === "undefined") return "browser";
  const role = (window as Window & { sjmrOffice?: { role?: string } }).sjmrOffice?.role;
  if (role === "child" || role === "main") return role;
  return "browser";
}

export function isDesktopChild(): boolean {
  return desktopRole() === "child";
}

/** Child layout is the desktop window role, ?child=1, or a child surface already seen in this window. */
export function isChildWindow(): boolean {
  if (typeof window === "undefined") return false;
  return noteChildSurfaceFromLocation(isDesktopChild(), window.location.search);
}

/** Keep this window on the form after navigation. A main window never gains ?child=1. */
export function locationKeepingChild(path: string): string {
  if (typeof window === "undefined" || !isChildWindow()) return stripChildQuery(path);
  return withChildQuery(path);
}

export function isHistoryFormLocation(pathname: string, search: string): boolean {
  const path = String(pathname || "").replace(/\/+$/, "") || "/";
  if (path !== "/invoices" && path !== "/receipts") return false;
  const q = String(search || "").replace(/^\?/, "");
  return new URLSearchParams(q).get("view") === "history";
}

export function isFormOnlyLocation(pathname: string, search: string, desktopChild = false): boolean {
  void pathname;
  return desktopChild || searchHasChild(search);
}

/** Keep `?child=1` when a route's validateSearch would otherwise drop it. */
export function childSearchFlag(raw: unknown): "1" | undefined {
  return String(raw ?? "") === "1" ? "1" : undefined;
}

export function isTxnDetailPath(pathname: string): boolean {
  return /^\/(invoices|receipts|purchases|vendor-payments|credit-notes|debit-notes|quotations|proformas|delivery-notes|purchase-orders|payroll)\/.+/.test(
    pathname,
  );
}
