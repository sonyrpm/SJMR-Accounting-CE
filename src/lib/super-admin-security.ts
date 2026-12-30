import { clearLocalUser, peekLocalUserId } from "@/lib/local-session";
import { isSuperAdminId } from "@/lib/super-admin";
import { securityFailureMessage } from "@/lib/security-message";

/** Extra check for changing the SuperAdmin password. Not the Hi-Sec PIN and not the branding password. */
export const SUPER_ADMIN_PIN_SEED = "0000";
export const IDLE_DEFAULT_MINUTES = 10;
export const IDLE_MAX_MINUTES = 600;
const LEGACY_KEY = "sjmr.superadmin-security";
const SESSION_KEY = "sjmr.superadmin-session";

export type SecurityPhase = "unknown" | "valid" | "unavailable" | "invalid" | "expired" | "revoked" | "denied" | "damaged";

export type SecurityCategory = "invalid" | "expired" | "revoked" | "denied" | "damaged" | "unavailable" | "rejected";

export type SuperAdminSecurity = {
  ready: boolean;
  idleMinutes: number;
  idleDisabled: boolean;
  epoch: number;
  remainingMs: number;
  sessionOk: boolean;
  phase: SecurityPhase;
  reason: string;
  remote?: boolean;
  remoteIp?: string;
  remoteUntil?: string;
};

const fallback: SuperAdminSecurity = {
  ready: false,
  idleMinutes: IDLE_DEFAULT_MINUTES,
  idleDisabled: false,
  epoch: 1,
  remainingMs: Number.POSITIVE_INFINITY,
  sessionOk: false,
  phase: "unknown",
  reason: "",
};

let view: SuperAdminSecurity = { ...fallback };
let generation = 0;
let statusFlight: Promise<SuperAdminSecurity> | null = null;
let buildLabel = "";

export type SecurityDiagnostic = {
  at: string;
  outcome: string;
  reason: string;
  idleDisabled: boolean;
  idleMinutes: number;
  version: string;
};

const diagnostics: SecurityDiagnostic[] = [];

export class SecurityRequestError extends Error {
  category: SecurityCategory;
  reason: string;
  status: number;
  constructor(message: string, category: SecurityCategory, reason: string, status: number) {
    super(message);
    this.name = "SecurityRequestError";
    this.category = category;
    this.reason = reason;
    this.status = status;
  }
}

class SecurityStale extends Error {
  constructor() {
    super("Stale security response ignored.");
    this.name = "SecurityStale";
  }
}

const UNAVAILABLE_MESSAGE = "SuperAdmin security service is unavailable. Protected developer actions are paused. Retrying…";

export function classifySecurityHttp(input: {
  network?: boolean;
  timeout?: boolean;
  status: number;
  json: boolean;
  reason?: string;
  damaged?: boolean;
}): { category: SecurityCategory | "ok"; reason: string } {
  if (input.timeout) return { category: "unavailable", reason: "timeout" };
  if (input.network || input.status === 0) return { category: "unavailable", reason: "network" };
  if (!input.json) return { category: "unavailable", reason: "malformed" };
  if (input.damaged || input.reason === "damaged" || input.status === 409) return { category: "damaged", reason: "damaged" };
  const reason = String(input.reason || "");
  if (reason === "host" || input.status === 403) return { category: "denied", reason: "host" };
  if (reason === "expired") return { category: "expired", reason: "expired" };
  if (reason === "revoked") return { category: "revoked", reason: "revoked" };
  if (reason === "invalid" || reason === "logged-out") return { category: "invalid", reason: reason || "invalid" };
  if (reason === "rejected") return { category: "rejected", reason: "rejected" };
  if (reason === "pending") return { category: "rejected", reason: "pending" };
  if (reason === "valid") return { category: "ok", reason: "valid" };
  if (input.status >= 500) return { category: "unavailable", reason: "server" };
  if (input.status === 404 || input.status === 405) return { category: "unavailable", reason: "missing" };
  if (input.status === 400) return { category: "rejected", reason: "rejected" };
  if (input.status === 401) return { category: "unavailable", reason: "unconfirmed" };
  if (input.status >= 200 && input.status < 300) return { category: "ok", reason: "valid" };
  return { category: "unavailable", reason: "unconfirmed" };
}

export function securitySessionAction(phase: SecurityPhase): "keep" | "sign-out" | "pause" | "block" {
  if (phase === "unavailable") return "pause";
  if (phase === "damaged") return "block";
  if (phase === "valid" || phase === "unknown") return "keep";
  return "sign-out";
}

export function shouldApplySecurityResult(startedGen: number, currentGen: number, startedSession: string, currentSession: string) {
  return startedGen === currentGen && startedSession === currentSession;
}

export function isSecurityUnavailable(err: unknown): err is SecurityRequestError {
  return err instanceof SecurityRequestError && err.category === "unavailable";
}

export function isConfirmedSessionEnd(err: unknown): err is SecurityRequestError {
  return err instanceof SecurityRequestError && (err.category === "invalid" || err.category === "expired" || err.category === "revoked" || err.category === "denied");
}

export function isSecurityStale(err: unknown) {
  return err instanceof Error && err.name === "SecurityStale";
}

export function readSecurityDiagnostics() {
  return diagnostics.slice();
}

function noteSecurityDiagnostic(outcome: string, reason: string) {
  if (!buildLabel && typeof fetch === "function") {
    void fetch("/sjmr-desktop.json")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { version?: string; commit?: string } | null) => {
        if (!body) return;
        buildLabel = [body.version, body.commit].filter(Boolean).join(" ");
      })
      .catch(() => undefined);
  }
  diagnostics.push({
    at: new Date().toISOString(),
    outcome,
    reason,
    idleDisabled: view.idleDisabled,
    idleMinutes: view.idleMinutes,
    version: buildLabel,
  });
  if (diagnostics.length > 40) diagnostics.shift();
}

function bumpSecurityGeneration() {
  generation += 1;
  statusFlight = null;
}

export function parseIdleMinutes(value: unknown): number {
  const raw = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
  if (!Number.isInteger(raw) || raw < 1 || raw > IDLE_MAX_MINUTES) {
    throw new Error("Inactivity logout must be a whole number of minutes from 1 to 600.");
  }
  return raw;
}

export function warnLeadMs(timeoutMs: number) {
  if (timeoutMs <= 60_000) return Math.max(5_000, Math.round(timeoutMs / 4));
  return 60_000;
}

export function idleRemainingMs(lastActivity: number, now: number, minutes: number, disabled: boolean) {
  if (disabled) return Number.POSITIVE_INFINITY;
  const timeout = minutes * 60_000;
  if (!lastActivity) return 0;
  return timeout - (now - lastActivity);
}

function publish(next: SuperAdminSecurity) {
  view = next;
  if (typeof window !== "undefined") window.dispatchEvent(new Event("sjmr-superadmin-security"));
}

function policyFrom(raw: Partial<SuperAdminSecurity> | null | undefined, keep: SuperAdminSecurity): Pick<SuperAdminSecurity, "ready" | "idleMinutes" | "idleDisabled" | "epoch"> {
  return {
    ready: raw?.ready === true || (raw ? false : keep.ready),
    idleMinutes: Number.isInteger(raw?.idleMinutes) ? Number(raw?.idleMinutes) : keep.idleMinutes,
    idleDisabled: raw ? raw.idleDisabled === true : keep.idleDisabled,
    epoch: Number(raw?.epoch) > 0 ? Number(raw?.epoch) : keep.epoch,
  };
}

function publishClassified(
  body: { view?: Partial<SuperAdminSecurity> } | null | undefined,
  classified: { category: SecurityCategory | "ok"; reason: string },
) {
  if (classified.category === "rejected") return;
  const raw = body?.view;
  const policy = policyFrom(raw, view);
  const sessionOk = classified.category === "ok" && raw?.sessionOk === true;
  const phase: SecurityPhase = classified.category === "ok"
    ? (sessionOk ? "valid" : "invalid")
    : classified.category === "unavailable" || classified.category === "invalid" || classified.category === "expired" || classified.category === "revoked" || classified.category === "denied" || classified.category === "damaged"
      ? classified.category
      : "invalid";
  publish({
    ...policy,
    remainingMs: phase === "valid" || phase === "unavailable"
      ? (raw?.remainingMs == null ? view.remainingMs : Number(raw.remainingMs))
      : 0,
    sessionOk,
    phase,
    reason: classified.reason,
    remote: raw?.remote === true,
    remoteIp: raw?.remote === true ? String(raw.remoteIp || "") : "",
    remoteUntil: raw?.remote === true ? String(raw.remoteUntil || "") : "",
  });
}

function sessionId() {
  try {
    if (typeof sessionStorage === "undefined") return "";
    return sessionStorage.getItem(SESSION_KEY) || "";
  } catch {
    return "";
  }
}

function rememberSession(id: string) {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (id) sessionStorage.setItem(SESSION_KEY, id);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

function takeLegacyMigration() {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { passwordHash?: string; pinHash?: string; idleMinutes?: number; idleDisabled?: boolean; epoch?: number };
    if (!parsed?.passwordHash || !parsed?.pinHash) return null;
    return {
      passwordHash: parsed.passwordHash,
      pinHash: parsed.pinHash,
      idleMinutes: parsed.idleMinutes,
      idleDisabled: parsed.idleDisabled === true,
      epoch: parsed.epoch,
    };
  } catch {
    return null;
  }
}

function clearLegacySecrets() {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* ignore */
  }
}

function notifySecurityPolicy() {
  try {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("sjmr-superadmin-policy");
    channel.postMessage({ type: "policy" });
    channel.close();
  } catch {
    /* another window will see the policy on its next check */
  }
}

type SecurityBody = {
  ok?: boolean;
  error?: string;
  reason?: string;
  damaged?: boolean;
  view?: Partial<SuperAdminSecurity>;
  sessionId?: string;
  nonce?: string;
  phase?: string;
  locked?: boolean;
};

async function postSecurity(payload: Record<string, unknown>) {
  const startedGen = generation;
  const electron = typeof window !== "undefined" && typeof (window as Window & { sjmrOffice?: { openWindow?: unknown } }).sjmrOffice?.openWindow === "function";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let res: Response;
  try {
    res = await fetch("/__desktop/superadmin-security", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
    const classified = classifySecurityHttp({ network: !timeout, timeout, status: 0, json: false });
    if (shouldApplySecurityResult(startedGen, generation, String(payload.sessionId || sessionId()), sessionId())) {
      publishClassified(null, classified);
      noteSecurityDiagnostic(classified.category, classified.reason);
    }
    const message = payload.action === "login" || payload.action === "ensure"
      ? securityFailureMessage({ network: true, electron, status: 0, json: false })
      : UNAVAILABLE_MESSAGE;
    throw new SecurityRequestError(message, "unavailable", classified.reason, 0);
  } finally {
    clearTimeout(timer);
  }
  const contentType = res.headers.get("content-type") || "";
  const json = contentType.includes("json");
  const parsed = json
    ? await res.json().catch(() => null) as SecurityBody | null
    : null;
  const body = parsed && typeof parsed === "object" ? parsed : null;
  if (!json || !body || !res.ok || body.ok === false) {
    const classified = classifySecurityHttp({
      status: res.status,
      json: Boolean(json && body),
      reason: body?.reason,
      damaged: body?.damaged === true,
    });
    const category = classified.category === "ok" ? "unavailable" : classified.category;
    const reason = classified.category === "ok" ? "unconfirmed" : classified.reason;
    if (shouldApplySecurityResult(startedGen, generation, String(payload.sessionId || sessionId()), sessionId())) {
      publishClassified(body, { category, reason });
      if (category !== "rejected") noteSecurityDiagnostic(category, reason);
    } else if (payload.sessionId && payload.sessionId !== sessionId()) {
      throw new SecurityStale();
    }
    const message = category === "unavailable" && payload.action !== "login" && payload.action !== "ensure"
      ? UNAVAILABLE_MESSAGE
      : securityFailureMessage({
        network: false,
        electron,
        status: res.status,
        json: Boolean(json && body),
        error: body?.error,
      });
    throw new SecurityRequestError(message, category, reason, res.status);
  }
  if (payload.sessionId && payload.sessionId !== sessionId()) throw new SecurityStale();
  if (!shouldApplySecurityResult(startedGen, generation, String(payload.sessionId || sessionId()), sessionId())) {
    throw new SecurityStale();
  }
  if (payload.action !== "ensure") publishClassified(body, { category: "ok", reason: body.reason || "valid" });
  return body;
}

export function readSuperAdminSecurity(): SuperAdminSecurity {
  return view;
}

export function readSuperAdminActivity() {
  if (!view.sessionOk || view.idleDisabled || view.phase === "unavailable") return Date.now();
  if (!Number.isFinite(view.remainingMs)) return Date.now();
  return Date.now() - (view.idleMinutes * 60_000 - view.remainingMs);
}

export function superAdminAcceptanceMatches() {
  return view.ready && view.sessionOk && view.phase === "valid";
}

function policyView(body: SecurityBody | null | undefined): SuperAdminSecurity {
  const raw = body?.view;
  return {
    ...fallback,
    ready: raw?.ready === true,
    idleMinutes: Number.isInteger(raw?.idleMinutes) ? Number(raw?.idleMinutes) : IDLE_DEFAULT_MINUTES,
    idleDisabled: raw?.idleDisabled === true,
    epoch: Number(raw?.epoch) > 0 ? Number(raw?.epoch) : 1,
    remainingMs: raw?.remainingMs == null ? Number.POSITIVE_INFINITY : Number(raw.remainingMs),
    sessionOk: false,
    phase: "unknown",
    reason: "",
  };
}

/** Create the installation record once. A saved hash is never replaced by the default password. */
export async function ensureSuperAdminSecurity(): Promise<SuperAdminSecurity> {
  const migrate = takeLegacyMigration();
  const body = await postSecurity({ action: "ensure", migrate });
  if (body.ok) clearLegacySecrets();
  const policy = policyView(body);
  if (sessionId()) await refreshSuperAdminSecurity();
  return sessionId() ? readSuperAdminSecurity() : policy;
}

export async function verifySuperAdminPassword(password: string) {
  const body = await postSecurity({ action: "login", password });
  if (body.sessionId) rememberSession(body.sessionId);
  return true;
}

export function currentSuperAdminSessionId(): string {
  return sessionId();
}

/** Copy a same-origin session id into this window only. Does not touch idle time. */
export function adoptSuperAdminSession(id: string) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(id)) return;
  rememberSession(id);
}

export function clearSuperAdminAcceptance() {
  bumpSecurityGeneration();
  const id = sessionId();
  rememberSession("");
  publish({ ...view, sessionOk: false, phase: "invalid", reason: "logged-out", remainingMs: 0 });
  noteSecurityDiagnostic("sign-out", "logged-out");
  if (id) {
    void postSecurity({ action: "logout", sessionId: id }).catch(() => undefined);
  }
  if (typeof window !== "undefined") {
    try { window.dispatchEvent(new Event("sjmr-print-offer-reset")); } catch { /* ignore */ }
  }
}

export async function touchSuperAdminActivity(force = false) {
  const id = sessionId();
  if (!id || view.phase === "unavailable" || view.idleDisabled || !view.sessionOk) return;
  try {
    await postSecurity({ action: "touch", sessionId: id, force });
  } catch (err) {
    if (isSecurityUnavailable(err) || isSecurityStale(err)) return;
  }
}

export async function refreshSuperAdminSecurity() {
  const gen = generation;
  const id = sessionId();
  if (!id) {
    if (view.phase !== "invalid") {
      publish({ ...view, sessionOk: false, phase: "invalid", reason: "invalid", remainingMs: 0 });
      noteSecurityDiagnostic("sign-out", "invalid");
    }
    return readSuperAdminSecurity();
  }
  if (statusFlight) return statusFlight;
  const run = (async () => {
    try {
      await postSecurity({ action: "status", sessionId: id });
    } catch (err) {
      if (isSecurityStale(err)) return readSuperAdminSecurity();
      throw err;
    }
    if (!shouldApplySecurityResult(gen, generation, id, sessionId())) return readSuperAdminSecurity();
    return readSuperAdminSecurity();
  })();
  const flight = run.finally(() => {
    if (statusFlight === flight) statusFlight = null;
  });
  statusFlight = flight;
  return flight;
}

export async function assertSuperAdminSession(userId: string) {
  if (!isSuperAdminId(userId)) return;
  const id = sessionId();
  if (!id) {
    clearLocalUser();
    throw new SecurityRequestError("SuperAdmin signed out. Sign in again.", "invalid", "invalid", 401);
  }
  let sec: SuperAdminSecurity;
  try {
    sec = await refreshSuperAdminSecurity();
  } catch (err) {
    if (isSecurityUnavailable(err) || isSecurityStale(err)) throw err;
    if (err instanceof SecurityRequestError && err.category === "damaged") throw err;
    if (isConfirmedSessionEnd(err)) {
      clearLocalUser();
      rememberSession("");
    }
    throw err;
  }
  if (sec.phase === "unavailable") {
    throw new SecurityRequestError(UNAVAILABLE_MESSAGE, "unavailable", sec.reason || "unavailable", 0);
  }
  if (sec.phase === "damaged" || !sec.sessionOk || sec.phase !== "valid") {
    if (sec.phase !== "damaged") {
      clearLocalUser();
      rememberSession("");
    }
    const expired = sec.phase === "expired";
    throw new SecurityRequestError(
      sec.phase === "damaged"
        ? "SuperAdmin security on this PC is damaged. The default password was not restored. Restore the installation security file, or use the authenticated recovery on this PC."
        : expired
          ? "SuperAdmin signed out after inactivity. Sign in again."
          : "SuperAdmin signed out. Sign in again.",
      sec.phase === "damaged" ? "damaged" : expired ? "expired" : "invalid",
      sec.reason || sec.phase,
      sec.phase === "damaged" ? 409 : 401,
    );
  }
}

export async function saveSuperAdminIdle(minutes: unknown, disabled: boolean) {
  const userId = peekLocalUserId();
  if (!isSuperAdminId(userId)) throw new Error("Only SuperAdmin can change Developer security.");
  const idleMinutes = parseIdleMinutes(minutes);
  await postSecurity({ action: "save-idle", sessionId: sessionId(), minutes: idleMinutes, disabled: disabled === true });
  notifySecurityPolicy();
  const saved = readSuperAdminSecurity();
  return { idleMinutes: saved.idleMinutes || idleMinutes, idleDisabled: saved.idleDisabled };
}

let changing = false;

export async function changeSuperAdminPassword(input: { current: string; pin: string; next: string; confirm: string }) {
  const userId = peekLocalUserId();
  if (!isSuperAdminId(userId)) throw new Error("Only SuperAdmin can change Developer security.");
  if (changing) throw new Error("Password change is already in progress.");
  changing = true;
  try {
    const begun = await postSecurity({
      action: "change-begin",
      sessionId: sessionId(),
      current: input.current,
      pin: input.pin,
      next: input.next,
      confirm: input.confirm,
    });
    const { logSecurityEvent } = await import("@/lib/server/masters");
    await logSecurityEvent({ data: { action: "SUPERADMIN_PASSWORD_CHANGE", notes: "SuperAdmin password changed" } });
    await postSecurity({ action: "change-commit", sessionId: sessionId(), nonce: begun.nonce });
    clearSuperAdminAcceptance();
  } finally {
    changing = false;
  }
}

export function resetSuperAdminSecurityForTests() {
  view = { ...fallback };
  rememberSession("");
  changing = false;
  generation += 1;
  statusFlight = null;
  diagnostics.length = 0;
}
