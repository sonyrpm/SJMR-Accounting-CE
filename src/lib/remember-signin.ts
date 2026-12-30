// Fix 177: this window's own memory of "I am signed in to company X", used when the owner switches between companies.
//
// Stored in sessionStorage only (it dies with the window, never reaches another PC or a file). It holds who signed in and the
// network sign-in id the main PC issued for that company, plus the time it stops counting. The main PC keeps the matching
// sign-in parked in its own memory and checks the user again (same password, same role, still active) before giving it back, so
// this entry alone can never open a company.
import type { AppUser } from "@/lib/auth/use-current-user";

const PREFIX = "sjmr.remembered.";
const BROADCAST = "sjmr-company-switch";

export type Remembered = { user: AppUser; net: string; until: number; savedAt: number };
export type RememberSetting = { enabled?: boolean; hours?: number };
export type ParkedInfo = { until?: string; users?: string[] };
export type CompanyStatus = { kind: "open" | "remembered" | "login"; label: string; detail: string };

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveRemembered(companyId: string, user: AppUser | null, net: string, hours: number, now = Date.now()): boolean {
  const box = store();
  if (!box || !companyId || !user?.id || !net) return false;
  const span = Math.min(12, Math.max(1, Math.floor(Number(hours) || 0))) * 3600000;
  const row: Remembered = { user, net, until: now + span, savedAt: now };
  try {
    box.setItem(PREFIX + companyId, JSON.stringify(row));
    return true;
  } catch {
    return false;
  }
}

export function readRemembered(companyId: string, now = Date.now()): Remembered | null {
  const box = store();
  if (!box || !companyId) return null;
  try {
    const raw = box.getItem(PREFIX + companyId);
    if (!raw) return null;
    const row = JSON.parse(raw) as Remembered;
    if (!row?.user?.id || !row.net || !(row.until > now)) {
      box.removeItem(PREFIX + companyId);
      return null;
    }
    return row;
  } catch {
    return null;
  }
}

export function forgetRemembered(companyId: string) {
  try {
    store()?.removeItem(PREFIX + companyId);
  } catch {
    /* nothing to forget */
  }
}

export function forgetAllRemembered() {
  const box = store();
  if (!box) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < box.length; i += 1) {
      const key = box.key(i);
      if (key && key.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) box.removeItem(key);
  } catch {
    /* nothing to forget */
  }
}

/** "8 h 10 min left" / "45 min left" / "less than a minute left" */
export function timeLeftLabel(ms: number): string {
  if (!(ms > 0)) return "expired";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "less than a minute left";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min left`;
  return m === 0 ? `${h} h left` : `${h} h ${m} min left`;
}

/**
 * Status shown on a card of the Companies screen.
 * A company counts as "signed in" only when this window remembers it AND the main PC still has the sign-in parked; the earlier of
 * the two end times is shown.
 */
export function companyStatus(input: {
  id: string;
  active: string;
  userName: string;
  remember: RememberSetting | undefined;
  remembered: Remembered | null;
  parked: ParkedInfo | undefined;
  now?: number;
}): CompanyStatus {
  const now = input.now ?? Date.now();
  if (input.id === input.active) {
    return { kind: "open", label: "Open", detail: input.userName ? `Signed in as ${input.userName}` : "Not signed in" };
  }
  if (input.remember?.enabled && input.remembered && input.parked?.until) {
    const serverUntil = Date.parse(input.parked.until);
    const end = Math.min(input.remembered.until, Number.isFinite(serverUntil) ? serverUntil : 0);
    if (end > now) {
      const who = input.remembered.user.displayName || input.remembered.user.primaryEmail || "";
      return { kind: "remembered", label: `Signed in, ${timeLeftLabel(end - now)}`, detail: who ? `Opens as ${who} with no login` : "Opens with no login" };
    }
  }
  return { kind: "login", label: "Login needed", detail: "" };
}

/** Tell every child window of this program that the company is about to change, so they close at once (not at the next check). */
export function announceCompanySwitch() {
  try {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(BROADCAST);
    channel.postMessage({ type: "switching" });
    channel.close();
  } catch {
    /* the 25-second check in each child window still closes it */
  }
}

/** Child windows call this; `onSwitch` runs when the main window announces a company change. Returns a stop function. */
export function listenCompanySwitch(onSwitch: () => void): () => void {
  try {
    if (typeof BroadcastChannel === "undefined") return () => undefined;
    const channel = new BroadcastChannel(BROADCAST);
    channel.onmessage = (event: MessageEvent) => {
      if (event?.data?.type === "switching") onSwitch();
    };
    return () => channel.close();
  } catch {
    return () => undefined;
  }
}
