import { QueryClient } from "@tanstack/react-query";

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 8_000,
        retry: 0,
        refetchOnWindowFocus: false,
        networkMode: "always",
      },
      mutations: { retry: 0, networkMode: "always" },
    },
  });
}

/** Android wake-up retries only failed dashboard reads, never mutations or document saves. */
export function androidWorkspaceActive() {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (!/SJMRAndroid\//.test(navigator.userAgent)) return true;
  return document.visibilityState !== "hidden"
    && (window as Window & { __sjmrAndroidForeground?: boolean }).__sjmrAndroidForeground !== false;
}

export function watchAndroidResume(task: () => void | Promise<unknown>) {
  if (typeof window === "undefined" || !/SJMRAndroid\//.test(navigator.userAgent)) return () => undefined;
  let timers: number[] = [];
  const cancel = () => { timers.forEach(id => window.clearTimeout(id)); timers = []; };
  const resume = () => {
    cancel();
    if (!androidWorkspaceActive()) return;
    // Let Wi-Fi / VPN recover after the screen turns on. Bound retries; do not reload the page.
    timers = [2000, 5000, 10000].map(delay => window.setTimeout(() => {
      if (androidWorkspaceActive()) void Promise.resolve().then(task).catch(() => undefined);
    }, delay));
  };
  window.addEventListener("sjmr:android-resume", resume);
  window.addEventListener("online", resume);
  document.addEventListener("visibilitychange", resume);
  return () => {
    cancel();
    window.removeEventListener("sjmr:android-resume", resume);
    window.removeEventListener("online", resume);
    document.removeEventListener("visibilitychange", resume);
  };
}

export function watchAndroidDashboard(client: QueryClient) {
  const reads = new Set(["dashboard", "dashboard-stats", "dashboard-layout", "unpaid-sales", "unpaid-purchases", "dashboard-reminders", "dashboard-vat-quarters"]);
  return watchAndroidResume(() => client.refetchQueries({ type: "active", predicate: query =>
    reads.has(String(query.queryKey[0])) && query.state.status === "error" && query.state.fetchStatus === "idle",
  }));
}
