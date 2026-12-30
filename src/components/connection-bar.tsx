import { useSyncExternalStore } from "react";
import { connectionTrouble, getRequestHealth, subscribeRequestHealth } from "@/lib/request-health";

/** Fix 292: a thin bar at the top while a request to the main PC is slow or has failed; it goes by itself when the main PC answers again. */
export function ConnectionBar() {
  const health = useSyncExternalStore(subscribeRequestHealth, getRequestHealth, getRequestHealth);
  if (!connectionTrouble(health)) return null;
  return (
    <div role="status" aria-live="polite" data-connection-bar="" className="fixed inset-x-0 top-0 z-[70] bg-amber-500 px-3 py-1 text-center text-xs font-semibold text-black">
      {health.failed ? "Reconnecting to the books… your last request did not get an answer. It will be tried again." : "The books are slow to answer. Please wait…"}
    </div>
  );
}
