import { useEffect, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createRefreshScheduler, listenBooksChanged, shouldRefreshQuery } from "@/lib/books-changed";

/**
 * Fix 709: a hidden or minimised window does not re-read its lists on every save. Its data is
 * marked old at once, and the lists on its screen re-read the moment it is shown again, before anyone can look at them.
 * A window that can be seen refreshes exactly as before.
 */
type DesktopVisibility = {
  isWindowHidden?: () => boolean;
  onWindowVisibility?: (notify: () => void) => () => void;
};

function desktopVisibility(): DesktopVisibility | undefined {
  return typeof window === "undefined" ? undefined : (window as Window & { sjmrOffice?: DesktopVisibility }).sjmrOffice;
}

function pageHidden(): boolean {
  return desktopVisibility()?.isWindowHidden?.() === true ||
    (typeof document !== "undefined" && document.visibilityState === "hidden");
}

function onShown(run: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const listener = () => {
    if (!pageHidden()) run();
  };
  document.addEventListener("visibilitychange", listener);
  const stopDesktop = desktopVisibility()?.onWindowVisibility?.(listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
    stopDesktop?.();
  };
}

/** Fix 694: when the books change (here or in another window), re-read what is on screen and mark everything else as old. */
export function subscribeBooksChanged(client: QueryClient) {
  let owed = false;
  const predicate = (query: { queryKey: readonly unknown[] }) => shouldRefreshQuery(query.queryKey);
  const scheduler = createRefreshScheduler(() => {
    if (pageHidden()) {
      owed = true;
      void client.invalidateQueries({ predicate, refetchType: "none" });
      return;
    }
    // Active lists refetch now; screens that are not open refetch when opened (the data is marked old either way).
    void client.invalidateQueries({ predicate });
  });
  const stop = listenBooksChanged(() => scheduler.signal());
  const stopShown = onShown(() => {
    if (!owed) return;
    owed = false;
    void client.invalidateQueries({ predicate });
  });
  return () => {
    stop();
    stopShown();
    scheduler.cancel();
  };
}

export function useBooksChangedRefresh() {
  const client = useQueryClient();
  useEffect(() => subscribeBooksChanged(client), [client]);
}

/** For panels that read with their own effect: the number goes up (once per burst of saves) whenever the books changed. */
export function useBooksChangedTick() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let owed = false;
    const scheduler = createRefreshScheduler(() => {
      if (pageHidden()) {
        owed = true; // Fix 709: counted when the window is shown again
        return;
      }
      setTick((n) => n + 1);
    });
    const stop = listenBooksChanged(() => scheduler.signal());
    const stopShown = onShown(() => {
      if (!owed) return;
      owed = false;
      setTick((n) => n + 1);
    });
    return () => {
      stop();
      stopShown();
      scheduler.cancel();
    };
  }, []);
  return tick;
}
