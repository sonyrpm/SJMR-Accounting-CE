import { useEffect, useState } from "react";

/** The field updates at once. A search uses this value only after typing pauses, so each letter does not start its own query. */
export function usePausedValue<T>(value: T, ms = 300): T {
  const [paused, setPaused] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setPaused(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return paused;
}
