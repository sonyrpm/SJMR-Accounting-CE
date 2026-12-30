import { appWindowKey, decideDocumentOpen } from "@/lib/doc-open";
import { askDiscard, bypassNextNavigationGuard, skipNextUnloadPrompt } from "@/lib/unsaved";
import { isElectronUi, isChildWindow, isDesktopChild, uiPrefsReady, wantsNewWindow } from "@/lib/ui-prefs";
import { isIphone, onHomeScreen } from "@/lib/iphone";

export type OfficeWindow = {
  openWindow?: (payload: { path: string; key: string; title?: string }) => Promise<unknown>;
  confirmClose?: () => Promise<unknown>;
  onCloseRequested?: (cb: () => void) => () => void;
};

function officeApi(): OfficeWindow | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { sjmrOffice?: OfficeWindow }).sjmrOffice;
}

type ClickLike = {
  preventDefault: () => void;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  button: number;
};

type OpenOptions = { preserve?: boolean; separate?: boolean };

let navigateImpl: ((href: string) => void) | null = null;
const messageListeners = new Set<(message: string) => void>();

export function registerAppNavigator(fn: (href: string) => void) {
  navigateImpl = fn;
  return () => {
    if (navigateImpl === fn) navigateImpl = null;
  };
}

export function subscribeOpenMessage(fn: (message: string) => void) {
  messageListeners.add(fn);
  return () => messageListeners.delete(fn);
}

function reportOpenMessage(message: string) {
  if (!message) return;
  for (const fn of messageListeners) fn(message);
}

function readOptions(forceOrOpts?: boolean | OpenOptions): OpenOptions {
  if (forceOrOpts && typeof forceOrOpts === "object") return forceOrOpts;
  return {};
}

export function currentLocationIsChild(): boolean {
  return isChildWindow();
}

function go(href: string) {
  if (navigateImpl) {
    navigateImpl(href);
    return;
  }
  window.location.assign(href);
}

/** Open the screen in a child window, or navigate this window. Empty string means that happened. */
export async function openAppPath(path: string, rawKey: string, title?: string, forceOrOpts?: boolean | OpenOptions): Promise<string> {
  const key = appWindowKey(rawKey);
  const opts = readOptions(forceOrOpts);
  const decision = decideDocumentOpen({
    ready: uiPrefsReady(),
    separate: (opts.separate === true && !(isIphone() && onHomeScreen())) || wantsNewWindow(),
    inChild: currentLocationIsChild(),
    path,
  });
  if (decision.action === "wait") return "Window settings are still loading. Try again.";
  if (decision.action === "navigate") {
    if (!opts.preserve) {
      const ok = await askDiscard("leave");
      if (!ok) return "";
      skipNextUnloadPrompt();
    }
    bypassNextNavigationGuard();
    go(decision.href);
    return "";
  }
  const office = officeApi();
  if (office?.openWindow) {
    return office.openWindow({ path: decision.href, key, title }).then(
      () => "",
      (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, "") : "Could not open this transaction."),
    );
  }
  const opened = window.open(decision.href, key, "popup=yes,width=1280,height=860");
  if (!opened) return "Allow pop-ups for SJMR Accounting, then click again. This form stays open.";
  try {
    opened.focus();
  } catch {
    /* ignore */
  }
  return "";
}

/** Show a failed window open. A successful open or navigation clears the previous message. */
export async function openAppPathReported(
  path: string,
  key: string,
  title: string,
  setMsg: (message: string) => void,
  forceOrOpts?: boolean | OpenOptions,
) {
  try {
    const message = await openAppPath(path, key, title, forceOrOpts);
    setMsg(message || "");
  } catch (err) {
    setMsg(err instanceof Error ? err.message : "Could not open this window.");
  }
}

export function guardNewWindowClick(event: ClickLike, path: string, key: string, title: string) {
  const nativeNewTab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1;
  if (!uiPrefsReady()) {
    event.preventDefault();
    reportOpenMessage("Window settings are still loading. Try again.");
    return;
  }
  if (!isElectronUi() && nativeNewTab) return;
  if (!wantsNewWindow() && !currentLocationIsChild()) return;
  event.preventDefault();
  void openAppPath(path, key, title).then((message) => reportOpenMessage(message));
}

export function onDocWindowClick(
  event: ClickLike,
  path: string,
  key: string,
  title: string,
  setMsg: (message: string) => void,
) {
  const nativeNewTab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1;
  if (!uiPrefsReady()) {
    event.preventDefault();
    setMsg("Window settings are still loading. Try again.");
    return;
  }
  if (!isElectronUi() && nativeNewTab) return;
  if (!wantsNewWindow() && !currentLocationIsChild()) return;
  event.preventDefault();
  void openAppPath(path, key, title).then((message) => setMsg(message));
}

export async function closeCurrentSurface(child: boolean) {
  if (child || isDesktopChild()) {
    skipNextUnloadPrompt();
    const office = officeApi();
    if (office?.confirmClose) {
      try {
        await office.confirmClose();
        return;
      } catch {
        /* the browser close below still applies */
      }
    }
    window.close();
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("sjmr-close-refused")), 250);
    return;
  }
  const ok = await askDiscard("close");
  if (!ok) return;
  skipNextUnloadPrompt();
  bypassNextNavigationGuard();
  if (window.history.length > 1) window.history.back();
  else go("/");
}
