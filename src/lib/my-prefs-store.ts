// Fix 689: this user's own preferences in the window (loaded by the app shell, updated by Settings > Display).
import { useEffect, useState } from "react";
import type { UserPrefs } from "@/lib/user-prefs";

let mine: UserPrefs = {};
const listeners = new Set<() => void>();

export function currentMyPrefs(): UserPrefs {
  return mine;
}

export function setMyPrefs(next: UserPrefs) {
  mine = { ...next };
  listeners.forEach((fn) => fn());
}

export function useMyPrefs(): UserPrefs {
  const [snap, setSnap] = useState(mine);
  useEffect(() => {
    const pull = () => setSnap(mine);
    listeners.add(pull);
    pull();
    return () => {
      listeners.delete(pull);
    };
  }, []);
  return snap;
}
