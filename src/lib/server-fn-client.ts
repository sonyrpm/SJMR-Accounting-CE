/**
 * Window side of "the main PC runs the action" (Fix 117). The main PC publishes which actions it runs itself (`/__desktop/fn-status`);
 * a call to one of them is sent to `/__desktop/fn` and only the result comes back. Any other call runs in this window as before.
 * Nothing falls back silently: when the main PC is chosen and does not answer, the call fails with a clear message.
 */
import { lanAuthHeaders } from "@/lib/lan-sql";
import { confirmTyped } from "@/lib/typed-confirm";
import { trackRequest } from "@/lib/request-health";

/** closed: the main PC refuses raw SQL from other devices. failed: the main PC's status could not be read (timeout / network). */
type FnStatus = { mode: "off" | "on" | "all"; names: Set<string>; closed: boolean; failed: boolean };

let cached: { at: number; value: Promise<FnStatus> } | null = null;
const OFF: FnStatus = { mode: "off", names: new Set(), closed: false, failed: false };
const FAILED: FnStatus = { ...OFF, failed: true };

export const MAIN_PC_UNREACHABLE = "Could not reach the main PC. Check the connection and try again.";

async function loadStatusOnce(ms = 8000): Promise<FnStatus> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const done = trackRequest();
  try {
    const res = await fetch("/__desktop/fn-status", { cache: "no-store", signal: ctrl.signal, headers: await lanAuthHeaders() });
    done(res.status < 500);
    if (!res.ok) return res.status >= 500 ? FAILED : OFF;
    const body = (await res.json()) as { mode?: string; names?: unknown; closed?: unknown };
    const closed = body?.closed === true;
    if ((body.mode !== "on" && body.mode !== "all") || !Array.isArray(body.names)) return { ...OFF, closed };
    return { mode: body.mode, names: new Set(body.names.map(String)), closed, failed: false };
  } catch {
    done(false);
    return FAILED;
  } finally {
    clearTimeout(timer);
  }
}

/** Two more tries (Fix 295: three in all, the last one with 12 s): a single slow answer must not make this window fall back to raw SQL the main PC refuses. */
async function loadStatus(): Promise<FnStatus> {
  const first = await loadStatusOnce();
  if (!first.failed) return first;
  await new Promise((resolve) => setTimeout(resolve, 500 + Math.floor(Math.random() * 300)));
  const second = await loadStatusOnce();
  if (!second.failed) return second;
  await new Promise((resolve) => setTimeout(resolve, 1000 + Math.floor(Math.random() * 400)));
  return loadStatusOnce(12_000);
}

/** True when this window's books are the main PC's books (the installed program). A window with books of its own must never send actions to a main PC. */
async function defaultServerBooksCheck(): Promise<boolean> {
  const { getLocalSql } = await import("@/lib/local-db");
  const { isLanSql } = await import("@/lib/lan-sql");
  return isLanSql(await getLocalSql());
}
let serverBooksCheck: () => Promise<boolean> = defaultServerBooksCheck;
/** For tests. */
export function setServerBooksCheck(fn: (() => Promise<boolean>) | null) {
  serverBooksCheck = fn ?? defaultServerBooksCheck;
}

/** The main PC's answer, kept for 20 seconds (5 seconds when it said "off" or did not answer). */
export function fnStatus(now = Date.now()): Promise<FnStatus> {
  if (cached && now - cached.at < 20_000) return cached.value;
  const value = loadStatus();
  const entry = { at: now, value };
  cached = entry;
  void value.then((v) => {
    if ((v.mode === "off" || v.failed) && cached === entry) entry.at = now - 15_000;
  });
  return value;
}

export function forgetFnStatus() {
  cached = null;
}

let forceLocal = false;
/** The Developer self-check runs every action in this window first and on the main PC second, then compares. */
export function setFnRunLocal(on: boolean) {
  forceLocal = on;
}

export type FnMode = { mode: "off" | "on" | "all"; bundle: boolean; available: number; active: number; listed: number; reads: number };

/** Developer only: read or change the switch (`books/server-functions.json` on the main PC). */
export async function fnModeCall(next?: "on" | "off" | "all"): Promise<FnMode> {
  const headers = await lanAuthHeaders();
  const res = await fetch("/__desktop/fn-mode", { method: next ? "POST" : "GET", headers, body: next ? JSON.stringify({ mode: next }) : undefined });
  const body = (await res.json().catch(() => ({}))) as Partial<FnMode> & { ok?: boolean; error?: string };
  if (!res.ok || body.ok === false) throw new Error(body.error || "The main PC did not answer.");
  forgetFnStatus();
  return { mode: body.mode === "on" || body.mode === "all" ? body.mode : "off", bundle: Boolean(body.bundle), available: Number(body.available || 0), active: Number(body.active || 0), listed: Number(body.listed || 0), reads: Number(body.reads || 0) };
}

/** Actions that carry a whole backup file go to the route with the large body limit. */
const BIG_BODY = new Set(["books-admin.booksRestore"]);

/** This PC's own window holds the host token and may still send SQL; every other device must not fall back to raw SQL. */
async function isHostWindow(): Promise<boolean> {
  const { officeBridge } = await import("@/lib/office-bridge");
  return typeof officeBridge()?.hostPdfToken === "function";
}

/** Fix 292: true in a window of another PC or phone that works on the main PC's books (not the main PC's own window). */
export async function isClientOfMainPc(): Promise<boolean> {
  try {
    return (await serverBooksCheck()) && !(await isHostWindow());
  } catch {
    return false;
  }
}

/** A window that uses the main PC's books, when the main PC refuses raw SQL or could not be asked, gets a clear error instead of a local fallback. */
async function noLocalFallback(status: FnStatus): Promise<boolean> {
  return (status.closed || status.failed) && (await serverBooksCheck()) && !(await isHostWindow());
}

/** Waits before resending a save whose answer was lost (network drop, Android reconnect). The same request id is sent each time. */
let saveRetryDelaysMs = [400, 1200];
// Only these reviewed transactional actions may be repeated automatically after losing their answer.
const RETRY_SAFE_WRITES = new Set([
  "sales.saveInvoice", "sales.deleteInvoice", "sales.convertProforma", "sales.saveReceipt", "sales.saveCreditNote",
  "purchases.savePurchase", "purchases.deletePurchase", "purchases.saveVendorPayment", "purchases.saveDebitNote",
  "ledger.saveJournal", "ledger.deleteJournal", "payroll.postPayrollRun", "pdc.markPdcStatus", "pos.savePosSale",
]);
/** Fix 292: reading actions change nothing, so a lost answer or a hung connection is simply asked again (twice), after a short wait. */
let readRetryDelaysMs = [500, 1500];
/** A reading action that has not answered after this long is given up and asked again. Writes are never cut off by a timer: the save may already be running. */
export const READ_TIMEOUT_MS = 45_000;
/** For tests. */
export function setReadRetryDelays(delays: number[] | null) {
  readRetryDelaysMs = delays ?? [500, 1500];
}
/** For tests. */
export function setSaveRetryDelays(delays: number[] | null) {
  saveRetryDelaysMs = delays ?? [400, 1200];
}

export async function confirmFirstNativeWrite(headers: Record<string, string>): Promise<boolean> {
  // PSQL Phase 6: proper typed dialog (Plan v3 10). The main PC checks the name and the Administrator role; a wrong name keeps the dialog open.
  let companyName = "";
  try {
    const status = await fetch("/__desktop/books-status", { headers, cache: "no-store", signal: AbortSignal.timeout(3000) });
    const body = await status.json() as { companyName?: unknown };
    if (status.ok && typeof body.companyName === "string") companyName = body.companyName.trim();
  } catch { /* Manual typing remains available when the name could not be read. */ }
  return confirmTyped({
    title: "First save into the new database",
    message: "From now on this company's books are in the new database. Going back later needs a reverse move and a check.",
    label: "Administrator: type the company name to confirm",
    confirmLabel: "Confirm and save",
    ...(companyName ? { fill: { label: "Use the company name", value: companyName } } : {}),
    submit: async (typed) => {
      const res = await fetch("/__desktop/books-confirm-native", { method: "POST", headers, body: JSON.stringify({ companyName: typed }) });
      const out = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      return res.ok && out.ok ? null : out.error || "Not confirmed. The books were not changed.";
    },
  });
}

export async function callOnMainPc(name: string, method: string, data: unknown, userId: string, requestId?: string): Promise<{ handled: false } | { handled: true; value: unknown }> {
  if (typeof window === "undefined" || !name || forceLocal) return { handled: false };
  const status = await fnStatus();
  if (status.mode === "off" || !status.names.has(name)) {
    if (await noLocalFallback(status)) {
      forgetFnStatus();
      throw new Error(MAIN_PC_UNREACHABLE);
    }
    return { handled: false };
  }
  if (!(await serverBooksCheck())) return { handled: false };
  const headers = await lanAuthHeaders();
  const withId = method === "POST" && typeof requestId === "string" && requestId !== "";
  const isRead = method !== "POST";
  const sendOnce = async () => {
    const done = trackRequest();
    const ctrl = isRead ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), READ_TIMEOUT_MS) : null;
    let res: Response;
    try {
      res = await fetch(BIG_BODY.has(name) ? "/__desktop/fn-big" : "/__desktop/fn", { method: "POST", headers, ...(ctrl ? { signal: ctrl.signal } : {}), body: JSON.stringify(withId ? { name, method, data: data === undefined ? null : data, userId, requestId } : { name, method, data: data === undefined ? null : data, userId }) });
    } catch (err) {
      if (timer) clearTimeout(timer);
      done(false);
      throw err;
    }
    let body: { ok?: boolean; value?: unknown; error?: string; code?: string };
    try {
      body = (await res.json()) as { ok?: boolean; value?: unknown; error?: string; code?: string };
    } catch (err) {
      if (timer) clearTimeout(timer);
      done(false);
      throw err;
    }
    if (timer) clearTimeout(timer);
    done(true);
    return { res, body };
  };
  const send = async () => {
    // Autocommit actions can change books before their request row is stored. Losing that answer must not automatically repeat the change.
    const retrySafe = withId && RETRY_SAFE_WRITES.has(name);
    const delays = retrySafe ? saveRetryDelaysMs : isRead ? readRetryDelaysMs : [];
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await sendOnce();
      } catch {
        if (withId && !retrySafe) throw new Error("The answer to this change was lost. Check the record on the main PC before trying again; it may already be saved.");
        if (attempt >= delays.length) throw new Error("Could not reach the books on the main PC. Start SJMR Accounting there first.");
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
    }
  };
  const notRunHere = (r: { res: Response; body: { code?: string } }) => (r.res.status === 404 && r.body.code === "unknown-fn") || (r.res.status === 503 && r.body.code === "off");
  let { res, body } = await send();
  // The main PC says it does not run this action (it was switched off, or this build does not have it). Ask once more (it may be
  // restarting), then run it here as before, unless the main PC refuses raw SQL from this device.
  if (notRunHere({ res, body })) {
    forgetFnStatus();
    ({ res, body } = await send());
    if (notRunHere({ res, body })) {
      forgetFnStatus();
      if (await noLocalFallback(await fnStatus())) throw new Error(MAIN_PC_UNREACHABLE);
      return { handled: false };
    }
  }
  // Plan v3 8.3: the company moved to the new database since this window signed in.
  if (res.status === 409 && body.code === "BOOKS_GENERATION" && typeof window !== "undefined") {
    window.location.replace("/login");
  }
  // Plan v3 10: the first save into the new database needs an Administrator's confirmation (type the company name).
  if (res.status === 409 && body.code === "FIRST_NATIVE_WRITE" && typeof window !== "undefined" && (await confirmFirstNativeWrite(headers))) {
    ({ res, body } = await send());
  }
  if (!res.ok || body.ok === false) {
    throw Object.assign(new Error(body.error || "Could not reach the books on the main PC. Start SJMR Accounting there first."), body.code ? { code: body.code } : {});
  }
  return { handled: true, value: body.value };
}
