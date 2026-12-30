/**
 * Fix 694: one signal for "the books just changed". Every successful saving action (invoice, bill, receipt, payment,
 * journal, credit / debit note, customer, item, payroll ...) announces itself from the single place all actions pass
 * through (local-fn.ts). Every open window of this program - this one and the child windows that forms open in -
 * then marks its loaded lists, balances and dashboard figures as old and re-reads the ones on screen.
 * This file has no React and no app imports, so it also runs in the tests.
 */

export const BOOKS_CHANGED = "sjmr-books-changed";

/** Actions in these groups change figures that lists, balances, ledgers or the dashboard show. */
const WRITE_GROUPS = new Set([
  "sales", "purchases", "quotes", "ledger", "payroll", "pdc", "pos", "inventory-adjust", "item-catalog", "item-units",
  "jobs", "expense-entry", "bulk-edit", "bulk-edit-parties", "delivery",
  "books-admin", "books-sync", "stock-shortage", "stock-valuation", "tax-settlement", "tax-rates", "party-balance-fix",
  "ae-einvoice", "gst-einvoice", "einvoice-inbox", "year-end", "general-tax", "places", "gst-extra", "incl-vat-rate",
  "vat-line-rounding", "tax-engine-mode", "masters", "bank-recon", "price-lists", "repeat-invoices", "payment-reminders", "staff-benefits",
]);

/** Inside those groups, these only read, preview, test or write a log line: nothing on screen is out of date afterwards. */
const READ_ONLY_NAME = /^(preview|scan|verify|test|check|poll|export|log|prepare|run)|Check$/;
const READ_ONLY_EXACT = new Set(["books-admin.booksReady"]);

/** True for a successful call of this action that may have changed what the lists show. */
export function isBooksWrite(name: string, method: string = "POST"): boolean {
  if (method !== "POST") return false;
  const dot = String(name || "").indexOf(".");
  if (dot <= 0) return false;
  const group = name.slice(0, dot);
  const fn = name.slice(dot + 1);
  if (!WRITE_GROUPS.has(group) || !fn) return false;
  if (READ_ONLY_EXACT.has(name)) return false;
  return !READ_ONLY_NAME.test(fn);
}

/**
 * Screens that hold a document being edited keep their own copy (Fix 683 / doc-refresh): a save somewhere else must not
 * replace what is typed there. Everything else that is loaded - lists, balances, ledgers, dashboard, pickers - is refreshed.
 */
const KEPT_AS_IS = new Set([
  "invoice", "quotation", "proforma", "purchase", "po", "receipt", "vp", "credit-note", "debit-note", "journal", "job", "payroll", "adjustment",
  "me", "print", "print-overlay", "dashboard-layout", "cheque-writer-printers", "cheque-templates",
]);

export function shouldRefreshQuery(queryKey: readonly unknown[]): boolean {
  const head = Array.isArray(queryKey) ? queryKey[0] : undefined;
  if (typeof head !== "string") return false;
  // The vendor payment list is ["vp", search, sort ...]; one payment being edited is ["vp", id] (same first word).
  if (head === "vp") return queryKey.length > 2;
  return !KEPT_AS_IS.has(head);
}

export type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
  now: () => number;
};

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

/**
 * Many saves in a row (a POS shift, an import, a bulk edit) give one refresh, not one per save: it waits `delay` ms of quiet,
 * but never longer than `maxWait` ms after the first signal, so a long run of saves still updates the screen now and then.
 */
export function createRefreshScheduler(run: () => void, opts: { delay?: number; maxWait?: number; timers?: Timers } = {}) {
  const delay = opts.delay ?? 400;
  const maxWait = opts.maxWait ?? 2500;
  const timers = opts.timers ?? realTimers;
  let handle: unknown = null;
  let firstAt = 0;
  const fire = () => {
    handle = null;
    firstAt = 0;
    run();
  };
  return {
    signal() {
      const now = timers.now();
      if (handle === null) firstAt = now;
      else timers.clear(handle);
      const wait = Math.max(0, Math.min(delay, firstAt + maxWait - now));
      handle = timers.set(fire, wait);
    },
    cancel() {
      if (handle !== null) timers.clear(handle);
      handle = null;
      firstAt = 0;
    },
    pending() {
      return handle !== null;
    },
  };
}

/** Called by local-fn.ts after an action succeeded. Tells this window and every other open window of the program. */
export function announceBooksChanged(name: string, method: string = "POST") {
  if (!isBooksWrite(name, method)) return;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(BOOKS_CHANGED);
      channel.postMessage({ name });
      channel.close();
    } catch {
      /* this window is still refreshed below; another window refreshes the next time it is opened */
    }
  }
  if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") window.dispatchEvent(new CustomEvent(BOOKS_CHANGED, { detail: { name } }));
}

/** Listen for the signal from this window and from other windows. Returns the stop function. */
export function listenBooksChanged(onChange: () => void): () => void {
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(BOOKS_CHANGED);
      channel.onmessage = () => onChange();
    } catch {
      channel = null;
    }
  }
  const onWindow = () => onChange();
  if (typeof window !== "undefined") window.addEventListener(BOOKS_CHANGED, onWindow);
  return () => {
    channel?.close();
    if (typeof window !== "undefined") window.removeEventListener(BOOKS_CHANGED, onWindow);
  };
}
