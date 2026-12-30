import type { AppUser } from "@/lib/auth/use-current-user";

const KEY = "sjmr.local-user";
const LOGIN = "sjmr.local-login";
const OUT = "sjmr.signed-out";
const COOKIE = "sjmr_in";
export const AUTH_EVENT = "sjmr-auth";

export const LOCAL_ADMIN: AppUser = {
  id: "local-admin",
  displayName: "Administrator",
  primaryEmail: null,
  profileImageUrl: null,
  isDevFallback: false,
};

let memoryUser: AppUser | null = null;

function readLocal(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readSession(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function readAny(current: string): string | null {
  return readSession(current) || readLocal(current);
}

function writeAll(key: string, value: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, value);
  } catch {
    /* preview iframes may block storage */
  }
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function dropAll(key: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function writeCookie(on: boolean) {
  if (typeof document === "undefined") return;
  try {
    document.cookie = on
      ? `${COOKIE}=1; path=/; max-age=31536000; SameSite=Lax`
      : `${COOKIE}=; path=/; max-age=0; SameSite=Lax`;
  } catch {
    /* ignore */
  }
}

function parseUser(raw: string | null): AppUser | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as AppUser;
    return parsed?.id ? parsed : null;
  } catch {
    return null;
  }
}

function emitAuth() {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event(AUTH_EVENT));
  } catch {
    /* ignore */
  }
}

export function hasEnterParam(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const q = new URLSearchParams(window.location.search);
    return q.get("in") === "1" || q.get("enter") === "1";
  } catch {
    return false;
  }
}

export function consumeEnterParam() {
  if (typeof window === "undefined") return false;
  if (!hasEnterParam()) return false;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("in");
    url.searchParams.delete("enter");
    const next = url.pathname + (url.searchParams.toString() ? `?${url.searchParams}` : "") + url.hash;
    window.history.replaceState(null, "", next || "/");
  } catch {
    /* ignore */
  }
  return true;
}

export function peekLocalUser(): AppUser | null {
  if (memoryUser?.id) return memoryUser;
  if (typeof window === "undefined") return null;
  const parsed = parseUser(readAny(KEY));
  if (parsed) {
    memoryUser = parsed;
    return parsed;
  }
  return null;
}

export function peekLocalUserId(): string {
  return peekLocalUser()?.id || "";
}

export function persistLocalUser(user: AppUser, opts?: { sessionOnly?: boolean }) {
  const previousId = memoryUser?.id;
  memoryUser = user;
  if (opts?.sessionOnly) {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(user));
      sessionStorage.setItem(LOGIN, "1");
    } catch {
      /* ignore */
    }
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
    writeCookie(true);
    if (previousId !== user.id) emitAuth();
    return;
  }
  writeAll(KEY, JSON.stringify(user));
  writeAll(LOGIN, "1");
  dropAll(OUT);
  writeCookie(true);
  if (previousId !== user.id) emitAuth();
}

/** Kept for compatibility — never call this to skip password checks. */
export function signInAsAdmin(): AppUser {
  persistLocalUser(LOCAL_ADMIN);
  return LOCAL_ADMIN;
}

/** Leave /login by a full navigation so the preview host cannot keep the form on screen. */
export function enterBooks() {
  if (typeof window === "undefined") return;
  const path = window.location.pathname;
  if (path === "/login" || path.startsWith("/login") || !peekLocalUser()) {
    window.location.replace("/?in=1");
  }
}

/** @deprecated Use enterBooks after a verified sign-in. */
export function enterBooksAsAdmin() {
  enterBooks();
}

let quietSignOut = false;

/** True while clearLocalUser({ quiet: true }) runs: the other windows of this program must not be signed out by it. */
export function isQuietSignOut() {
  return quietSignOut;
}

/**
 * quiet: this window only left because the company changed (Fix 189). Before, every such clear told the other windows of the program to
 * sign out as well, so a remembered sign-in just restored in the main window could be cleared by a stale window going to /login.
 */
export function clearLocalUser(opts?: { quiet?: boolean }) {
  quietSignOut = opts?.quiet === true;
  try {
    clearLocalUserNow();
  } finally {
    quietSignOut = false;
  }
}

function clearLocalUserNow() {
  memoryUser = null;
  dropAll(KEY);
  dropAll(LOGIN);
  writeAll(OUT, "1");
  writeCookie(false);
  emitAuth();
}

export function isLocalSignedOut() {
  if (peekLocalUser()) return false;
  return true;
}

export function localProfile() {
  const u = peekLocalUser();
  return {
    name: u?.displayName || u?.primaryEmail || "Staff",
    email: u?.primaryEmail || "",
  };
}

export function subscribeAuth(cb: () => void) {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(AUTH_EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(AUTH_EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}
