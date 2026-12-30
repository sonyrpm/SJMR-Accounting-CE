import { trackRequest } from "@/lib/request-health";
import type { Sql } from "@/lib/db";
import { BOOKS_CLIENT_VERSION, boundCompany, boundGeneration } from "@/lib/company-binding";
import { officeBridge } from "@/lib/office-bridge";
import { nid } from "@/lib/ids";

type DesktopMeta = { installed?: boolean; name?: string; platform?: string; commit?: string };
export type BooksStatus = {
  booksEngine?: "pglite" | "native";
  booksGeneration?: number;
  booksState?: string;
  hasCompany?: boolean;
  firstSetupRequired?: boolean;
  invoices?: number;
  customers?: number;
  vouchers?: number;
  purchases?: number;
  companyName?: string;
  companyId?: string;
  pending?: boolean;
  /** Country chosen for a company that is waiting to be finished (empty if none was recorded). */
  country?: string;
  /** Fix 358: the details typed on the Companies screen for a company that is waiting to be finished (GSTIN, state, address ...). */
  pendingDraft?: Record<string, string>;
};
type LanInfo = { enabled?: boolean; port?: number; urls?: string[]; hint?: string };

let memorySession = "";

/** Developer (SuperAdmin) session id kept by this window, or "". Sent so a remote Developer can open the books. */
export function superAdminSessionHeader(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const id = window.sessionStorage.getItem("sjmr.superadmin-session") || "";
    return id ? { "x-sjmr-superadmin-session": id } : {};
  } catch {
    return {};
  }
}

function sessionId(): string {
  if (typeof window === "undefined") {
    throw new Error("The books connection is only opened in the browser.");
  }
  if (!memorySession) memorySession = nid();
  return memorySession;
}

type MetaProbe = { kind: "found"; data: DesktopMeta } | { kind: "missing" } | { kind: "error" };

/** One look at a metadata file. "error" = no answer (network, timeout, server error): not proof of anything. */
async function probeJsonTimed(url: string, ms: number): Promise<MetaProbe> {
  const ctrl = new AbortController();
  const t = typeof window === "undefined" ? 0 : window.setTimeout(() => ctrl.abort(), ms);
  const done = trackRequest();
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    done(res.status < 500);
    if (res.status >= 500) return { kind: "error" };
    if (!res.ok) return { kind: "missing" };
    try {
      return { kind: "found", data: (await res.json()) as DesktopMeta };
    } catch {
      return { kind: "missing" }; // a web host that answers with a page, not a desktop file
    }
  } catch {
    done(false);
    return { kind: "error" };
  } finally {
    if (t) window.clearTimeout(t);
  }
}

export type DesktopState = { state: "installed"; meta: DesktopMeta } | { state: "web" } | { state: "unknown" };

const SERVER_MODE_KEY = "sjmr.books-mode";

/** This browser/window has opened the program's server books before. */
export function rememberedServerMode(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(SERVER_MODE_KEY) === "server";
  } catch {
    return false;
  }
}

function rememberServerMode() {
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(SERVER_MODE_KEY, "server");
  } catch {
    /* private window */
  }
}

/**
 * Is this the installed program (books on the server), a plain web page, or can it not be told?
 * A server that is busy or still starting gets several tries before the answer is "unknown".
 * "unknown" must never be treated as "web": that would open a different, empty set of books.
 */
export async function readDesktopState(opts?: {
  attempts?: number;
  gapMs?: number;
  probe?: (url: string, ms: number) => Promise<MetaProbe>;
}): Promise<DesktopState> {
  // Fix 295: five tries instead of three; each try waits a little longer for the answer and the gap grows (with a small random part), so a slow
  // or lossy link (VPN, Wi-Fi after a sleep) gets about 45 s before the answer is "unknown", not 22 s.
  const attempts = opts?.attempts ?? 5;
  const gapMs = opts?.gapMs ?? 1500;
  const probe = opts?.probe ?? probeJsonTimed;
  for (let i = 0; i < attempts; i += 1) {
    const main = await probe("/sjmr-desktop.json", Math.min(10_000, 4000 + 1500 * i));
    if (main.kind === "found" && main.data.installed) {
      rememberServerMode();
      return { state: "installed", meta: main.data };
    }
    if (main.kind !== "error") return { state: "web" };
    if (i < attempts - 1 && gapMs > 0) await new Promise((resolve) => setTimeout(resolve, gapMs * (i + 1) + Math.floor(Math.random() * 400)));
  }
  return { state: "unknown" };
}

/** Which books to open. "blocked" = the installed program could not reach its books; open nothing. */
export function booksBackendFor(state: DesktopState, ctx: { bridge: boolean; remembered: boolean }): "server" | "browser" | "blocked" {
  if (state.state === "installed") return "server";
  if (state.state === "web") return "browser";
  return ctx.bridge || ctx.remembered ? "blocked" : "browser";
}

export const BOOKS_SERVICE_UNREACHABLE =
  "The SJMR books service did not answer. Nothing was changed and no other books were opened. Close the program and open it again, or start SJMR Accounting on the main PC.";

export async function readDesktopMeta(): Promise<DesktopMeta | null> {
  const found = await readDesktopState();
  return found.state === "installed" ? found.meta : null;
}

export async function fetchLanInfo(): Promise<LanInfo | null> {
  try {
    const res = await fetch("/__desktop/lan", { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as LanInfo;
  } catch {
    return null;
  }
}

export async function booksStatus(opts?: { full?: boolean }): Promise<BooksStatus | null> {
  try {
    const res = await fetch(opts?.full ? "/__desktop/books-status?full=1" : "/__desktop/books-status", { cache: "no-store", headers: await lanAuthHeaders() });
    if (!res.ok) return null;
    return (await res.json()) as BooksStatus;
  } catch {
    return null;
  }
}

export function booksAreVirgin(status: BooksStatus | null | undefined): boolean {
  if (!status) return false;
  return (
    !status.hasCompany &&
    Number(status.invoices || 0) === 0 &&
    Number(status.customers || 0) === 0 &&
    Number(status.vouchers || 0) === 0 &&
    Number(status.purchases || 0) === 0
  );
}

/** The headers every books request of this window carries: network session, device, main-PC token (main window only) and Developer session. */
export async function lanAuthHeaders(): Promise<Record<string, string>> {
  let netSession = "";
  let device = "";
  if (typeof window !== "undefined") {
    try {
      const auth = await import("@/lib/local-auth");
      netSession = auth.netSessionId();
      device = auth.deviceId();
    } catch {
      netSession = "";
    }
  }
  let hostToken = "";
  if (typeof window !== "undefined") {
    const office = officeBridge();
    if (office?.hostPdfToken) {
      try {
        hostToken = String((await office.hostPdfToken()) || "");
      } catch {
        hostToken = "";
      }
    }
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (netSession) headers["x-sjmr-net-session"] = netSession;
  if (device) headers["x-sjmr-device"] = device;
  if (hostToken) headers["x-sjmr-host-token"] = hostToken;
  const company = boundCompany();
  if (company) headers["x-sjmr-company"] = company;
  const generation = boundGeneration();
  if (generation) headers["x-sjmr-books-generation"] = generation;
  headers["x-sjmr-client-version"] = BOOKS_CLIENT_VERSION;
  Object.assign(headers, superAdminSessionHeader());
  return headers;
}

export async function lanQuery<T>(text: string, params: unknown[] = []): Promise<T[]> {
  const headers = await lanAuthHeaders();
  const sendOnce = async () => {
    const res = await fetch("/__desktop/sql", {
      method: "POST",
      headers,
      body: JSON.stringify({ session: sessionId(), text, params }),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; rows?: T[]; error?: string; code?: string };
    return { res, body };
  };
  let { res, body } = await sendOnce();
  if (res.status === 401 && body.code === "SESSION_EXPIRED" && typeof window !== "undefined") {
    const { clearNetSession } = await import("@/lib/local-auth");
    const { clearLocalUser } = await import("@/lib/local-session");
    clearNetSession();
    clearLocalUser({ quiet: true });
    window.location.replace("/login");
    // Never retry this statement without its expired session.
  }
  // Audit BUG-08: same handling as callOnMainPc (Plan v3 8.3 and 10) for raw SQL.
  if (res.status === 409 && body.code === "BOOKS_GENERATION" && typeof window !== "undefined") {
    window.location.replace("/login");
  }
  if (res.status === 409 && body.code === "FIRST_NATIVE_WRITE" && typeof window !== "undefined") {
    const { confirmFirstNativeWrite } = await import("@/lib/server-fn-client");
    if (await confirmFirstNativeWrite(headers)) ({ res, body } = await sendOnce());
  }
  if (!res.ok || body.ok === false) {
    throw Object.assign(new Error(body.error || "Could not reach the books on the main PC. Start SJMR Accounting there first."), body.code ? { code: body.code } : {});
  }
  return (body.rows || []) as T[];
}

export function isLanSql(sql: Sql | null | undefined): boolean {
  return Boolean(sql && (sql as { lanBooks?: boolean }).lanBooks);
}

export function lanSql(): Sql {
  const sql = (async <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]> => {
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    return lanQuery<T>(text, values);
  }) as unknown as Sql;
  sql.query = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => lanQuery<T>(text, params);
  (sql as { lanBooks?: boolean }).lanBooks = true;
  return sql;
}

async function desktopHiSecHeaders(): Promise<Record<string, string>> {
  let net = "";
  let device = "";
  if (typeof window !== "undefined") {
    try {
      const auth = await import("@/lib/local-auth");
      net = auth.netSessionId();
      device = auth.deviceId();
    } catch {
      net = "";
      device = "";
    }
  }
  const headers: Record<string, string> = {};
  if (net) headers["x-sjmr-net-session"] = net;
  if (device) headers["x-sjmr-device"] = device;
  if (typeof window !== "undefined") {
    try {
      const superSession = window.sessionStorage.getItem("sjmr.superadmin-session") || "";
      if (superSession) {
        headers["x-sjmr-superadmin-session"] = superSession;
        const office = officeBridge();
        if (office?.hostPdfToken) {
          try {
            const token = String((await office.hostPdfToken()) || "");
            if (token) headers["x-sjmr-host-token"] = token;
          } catch {
            /* the main PC token is missing */
          }
        }
      }
    } catch {
      /* the Developer session is not available */
    }
  }
  return headers;
}

export async function lanHiSecStatus(): Promise<{ set: boolean; licence: boolean; selfChange: boolean; defaultPin: boolean }> {
  const headers = await desktopHiSecHeaders();
  const res = await fetch("/__desktop/hisec-status", { cache: "no-store", headers });
  const body = (await res.json().catch(() => ({}))) as { set?: boolean; licence?: boolean; selfChange?: boolean; defaultPin?: boolean };
  return { set: Boolean(body.set), licence: Boolean(body.licence), selfChange: Boolean(body.selfChange), defaultPin: Boolean(body.defaultPin) };
}

export async function verifyLanHiSec(pin: string): Promise<{ ok: boolean; error: string }> {
  const headers = await desktopHiSecHeaders();
  headers["content-type"] = "application/json";
  const res = await fetch("/__desktop/hisec-verify", {
    method: "POST",
    headers,
    body: JSON.stringify({ pin }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || body.ok === false) return { ok: false, error: body.error || "Wrong Hi-Sec PIN" };
  return { ok: true, error: "" };
}

export async function setLanLicenceHiSec(current: string, pin: string): Promise<{ ok: boolean; error: string }> {
  const headers = await desktopHiSecHeaders();
  headers["content-type"] = "application/json";
  const res = await fetch("/__desktop/hisec-licence-set", {
    method: "POST",
    headers,
    body: JSON.stringify({ current, pin }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || body.ok === false) return { ok: false, error: body.error || "Could not change the Hi-Sec PIN" };
  return { ok: true, error: "" };
}

export async function lanHiSecIsSet(): Promise<boolean> {
  return (await lanHiSecStatus()).set;
}

export async function pushLocalBooksToServerIfEmpty(
  dump: () => Promise<{ version: 1; app: string; exportedAt: string; tables: Record<string, Record<string, unknown>[]> }>,
): Promise<boolean> {
  const status = await booksStatus({ full: true });
  if (!booksAreVirgin(status)) return false;
  try {
    const file = await dump();
    const company = file.tables.settings?.some((r) => String(r.id) === "company");
    if (!company) return false;
    let device = "";
    if (typeof window !== "undefined") {
      try {
        const auth = await import("@/lib/local-auth");
        device = auth.deviceId();
      } catch {
        device = "";
      }
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (device) headers["x-sjmr-device"] = device;
    const res = await fetch("/__desktop/import-books", {
      method: "POST",
      headers,
      body: JSON.stringify(file),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || body.ok === false) throw new Error(body.error || "Could not copy books to the main PC");
    return true;
  } catch (err) {
    console.warn("Could not copy existing books to the LAN server", err);
    return false;
  }
}
