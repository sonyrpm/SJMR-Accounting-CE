import type { AppUser } from "@/lib/auth/use-current-user";
import { adoptNetSession, netSessionId } from "@/lib/local-auth";
import { clearLocalUser, isQuietSignOut, peekLocalUser, persistLocalUser, AUTH_EVENT } from "@/lib/local-session";
import { adoptSuperAdminSession, clearSuperAdminAcceptance, currentSuperAdminSessionId } from "@/lib/super-admin-security";

const USER_KEY = "sjmr.local-user";
const CHANNEL = "sjmr-auth-bridge";

export type SiblingOffer = {
  user: AppUser;
  sessionOnly: boolean;
  superSession: string;
  netSession: string;
};

/** Accept a same-origin session offer. Query flags and passwords are never proof. */
export function parseSiblingOffer(
  msg: unknown,
  opts: { currentUserId: string; signedOutHere: boolean },
): SiblingOffer | null {
  if (!msg || typeof msg !== "object") return null;
  const row = msg as Record<string, unknown>;
  if (row.v !== 1 || row.type !== "offer") return null;
  if ("password" in row || "pin" in row || "hiSecPin" in row) return null;
  if (opts.currentUserId || opts.signedOutHere) return null;
  const user = row.user;
  if (!user || typeof user !== "object") return null;
  const raw = user as Record<string, unknown>;
  if ("password" in raw) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!/^[A-Za-z0-9_.:@-]{1,80}$/.test(id)) return null;
  const superSession = typeof row.superSession === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(row.superSession) ? row.superSession : "";
  const netSession = typeof row.netSession === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(row.netSession) ? row.netSession : "";
  return {
    user: {
      id,
      displayName: typeof raw.displayName === "string" ? raw.displayName.slice(0, 120) : null,
      primaryEmail: typeof raw.primaryEmail === "string" ? raw.primaryEmail.slice(0, 120) : null,
      profileImageUrl: null,
      isDevFallback: false,
    },
    sessionOnly: row.sessionOnly === true,
    superSession,
    netSession,
  };
}

function sessionOnlyNow(): boolean {
  try {
    return Boolean(sessionStorage.getItem(USER_KEY)) && !localStorage.getItem(USER_KEY);
  } catch {
    return false;
  }
}

function applyOffer(offer: SiblingOffer) {
  persistLocalUser(offer.user, offer.sessionOnly ? { sessionOnly: true } : undefined);
  if (offer.superSession) adoptSuperAdminSession(offer.superSession);
  if (offer.netSession) adoptNetSession(offer.netSession);
}

let installed = false;
let signedOutHere = false;
let applyingRemote = false;
let channel: BroadcastChannel | null = null;

function bridge(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!channel) channel = new BroadcastChannel(CHANNEL);
  return channel;
}

/** Fix 189: a sign-out caused by another window of this program says so on the sign-in page (before, it showed nothing). */
function noteSiblingSignOut() {
  try {
    if (sessionStorage.getItem("sjmr.forced-signout") === "1") return;
    sessionStorage.setItem("sjmr.forced-signout", "1");
    sessionStorage.setItem("sjmr.forced-signout-why", "Signed out because another SJMR window of this program signed out.");
  } catch {
    /* ignore */
  }
}

export function installAuthBridge() {
  if (installed || typeof window === "undefined") return;
  const ch = bridge();
  if (!ch) return;
  installed = true;
  ch.onmessage = (ev) => {
    const data = ev.data as { v?: number; type?: string } | null;
    if (!data || data.v !== 1) return;
    if (data.type === "hello") {
      const user = peekLocalUser();
      if (!user?.id || signedOutHere) return;
      ch.postMessage({
        v: 1,
        type: "offer",
        user: {
          id: user.id,
          displayName: user.displayName,
          primaryEmail: user.primaryEmail,
          profileImageUrl: null,
          isDevFallback: false,
        },
        sessionOnly: sessionOnlyNow(),
        superSession: currentSuperAdminSessionId(),
        netSession: netSessionId(),
      });
      return;
    }
    if (data.type === "offer") {
      const offer = parseSiblingOffer(data, { currentUserId: peekLocalUser()?.id || "", signedOutHere });
      if (!offer) return;
      applyingRemote = true;
      try {
        applyOffer(offer);
        window.dispatchEvent(new Event("sjmr-sibling-session"));
      } finally {
        applyingRemote = false;
      }
      return;
    }
    if (data.type === "bye") {
      if (!peekLocalUser()) return;
      applyingRemote = true;
      try {
        signedOutHere = true;
        noteSiblingSignOut();
        clearSuperAdminAcceptance();
        clearLocalUser();
      } finally {
        applyingRemote = false;
      }
    }
  };
  window.addEventListener(AUTH_EVENT, () => {
    if (peekLocalUser()?.id) {
      signedOutHere = false;
      return;
    }
    if (applyingRemote) return;
    signedOutHere = true;
    if (isQuietSignOut()) return;
    ch.postMessage({ v: 1, type: "bye" });
  });
  // Shared storage removal also happens during a quiet company switch. Only the explicit
  // sign-out message above may sign siblings out; replaying storage events can erase a restored login.
}

/** Wait for an already-open same-origin window. Does not reserve a document number or extend idle time. */
export function requestSiblingSession(timeoutMs = 500): Promise<boolean> {
  installAuthBridge();
  if (peekLocalUser()?.id) return Promise.resolve(true);
  const ch = bridge();
  if (!ch || signedOutHere) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      cleanup();
      resolve(Boolean(peekLocalUser()?.id));
    }, timeoutMs);
    const onReady = () => {
      if (!peekLocalUser()?.id) return;
      cleanup();
      resolve(true);
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener("sjmr-sibling-session", onReady);
    };
    window.addEventListener("sjmr-sibling-session", onReady);
    ch.postMessage({ v: 1, type: "hello" });
  });
}
