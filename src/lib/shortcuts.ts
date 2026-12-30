export const SHORTCUT_ACTIONS = [
  { key: "newInvoice", label: "New Sales Invoice", href: "/invoices/new" },
  { key: "newPurchase", label: "New Purchase Bill", href: "/purchases/new" },
  { key: "listInvoices", label: "List Sales Invoices", href: "/invoices" },
  { key: "listPurchases", label: "List Purchase Bills", href: "/purchases" },
  { key: "newProforma", label: "New Proforma Invoice", href: "/proformas/new" },
  { key: "newQuotation", label: "New Quotation", href: "/quotations/new" },
  { key: "newPurchaseOrder", label: "New Purchase Order", href: "/purchase-orders/new" },
  { key: "newReceipt", label: "New Receipt", href: "/receipts/new" },
  { key: "newPayment", label: "New Payment", href: "/vendor-payments/new" },
  { key: "save", label: "Save", href: "" },
  { key: "printDocument", label: "Print current document", href: "" },
  { key: "deleteDocument", label: "Delete current document", href: "" },
  { key: "backupNow", label: "Backup Now", href: "/backup" },
  { key: "openSettings", label: "Open Settings", href: "/settings" },
  { key: "openUsers", label: "Open Users", href: "/users" },
  { key: "openReports", label: "Open Reports", href: "/reports" },
] as const;

export type ShortcutActionKey = (typeof SHORTCUT_ACTIONS)[number]["key"];
export type ShortcutMap = Record<ShortcutActionKey, string>;

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  newInvoice: "f8",
  newPurchase: "f9",
  listInvoices: "alt+f8",
  listPurchases: "alt+f9",
  newProforma: "ctrl+f8",
  newQuotation: "ctrl+f7",
  newPurchaseOrder: "ctrl+f9",
  newReceipt: "f6",
  newPayment: "f5",
  save: "ctrl+a",
  printDocument: "ctrl+p",
  deleteDocument: "ctrl+d",
  backupNow: "ctrl+alt+b",
  openSettings: "alt+f2",
  openUsers: "ctrl+alt+u",
  openReports: "ctrl+alt+r",
};

export const BROWSER_RESERVED = new Set([
  "ctrl+n",
  "ctrl+t",
  "ctrl+w",
  "ctrl+r",
  "ctrl+p",
  "ctrl+o",
  "ctrl+shift+n",
  "ctrl+shift+t",
  "ctrl+tab",
  "ctrl+shift+tab",
  "alt+f4",
  "f11",
  "ctrl+d",
]);

const MOD_ORDER = ["ctrl", "alt", "shift"] as const;

export function normalizeCombo(raw: string): string {
  const parts = String(raw || "")
    .toLowerCase()
    .replace(/command|cmd|meta|⌘/g, "ctrl")
    .replace(/option|⌥/g, "alt")
    .replace(/control/g, "ctrl")
    .split(/[+\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const mods = new Set<string>();
  let key = "";
  for (const p of parts) {
    if (p === "ctrl" || p === "alt" || p === "shift") mods.add(p);
    else key = p;
  }
  if (!key) return "";
  const out = [...MOD_ORDER.filter((m) => mods.has(m)), key];
  return out.join("+");
}

export function comboFromEvent(e: KeyboardEvent): string {
  const key = e.key;
  if (!key || key === "Control" || key === "Alt" || key === "Shift" || key === "Meta") return "";
  const base =
    key.length === 1
      ? key.toLowerCase()
      : key === " "
        ? "space"
        : key.toLowerCase();
  const parts = [
    e.ctrlKey || e.metaKey ? "ctrl" : "",
    e.altKey ? "alt" : "",
    e.shiftKey ? "shift" : "",
    base,
  ].filter(Boolean);
  return normalizeCombo(parts.join("+"));
}

export function formatCombo(combo: string): string {
  const n = normalizeCombo(combo);
  if (!n) return "";
  return n
    .split("+")
    .map((p) => {
      if (p === "ctrl") return "Ctrl";
      if (p === "alt") return "Alt";
      if (p === "shift") return "Shift";
      if (/^f\d{1,2}$/.test(p)) return p.toUpperCase();
      return p.length === 1 ? p.toUpperCase() : p[0]!.toUpperCase() + p.slice(1);
    })
    .join("+");
}

export function isFunctionCombo(combo: string): boolean {
  const n = normalizeCombo(combo);
  const key = n.split("+").pop() || "";
  return /^f\d{1,2}$/.test(key);
}

export function isTypingTarget(el: EventTarget | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return type !== "button" && type !== "submit" && type !== "checkbox" && type !== "radio" && type !== "file";
  }
  return Boolean(el.closest("[data-search-select]"));
}

export function shortcutBlocked(el: EventTarget | null): boolean {
  if (isTypingTarget(el)) return true;
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector("[data-shortcut-block='1']"));
}

export function mergeShortcuts(saved?: Partial<ShortcutMap> | null): ShortcutMap {
  const out = { ...DEFAULT_SHORTCUTS };
  const explicit = new Set<ShortcutActionKey>();
  if (saved && typeof saved === "object") {
    for (const row of SHORTCUT_ACTIONS) {
      if (Object.prototype.hasOwnProperty.call(saved, row.key) && typeof saved[row.key] === "string") {
        out[row.key] = normalizeCombo(saved[row.key] || "") || "";
        explicit.add(row.key);
      }
    }
  }
  for (const row of SHORTCUT_ACTIONS) {
    if (explicit.has(row.key)) continue;
    const combo = normalizeCombo(out[row.key]);
    if (!combo) continue;
    const taken = SHORTCUT_ACTIONS.some(
      (other) => other.key !== row.key && normalizeCombo(out[other.key]) === combo,
    );
    if (taken) out[row.key] = "";
  }
  return out;
}

export function findConflict(map: ShortcutMap, action: ShortcutActionKey, combo: string): ShortcutActionKey | null {
  const n = normalizeCombo(combo);
  if (!n) return null;
  for (const row of SHORTCUT_ACTIONS) {
    if (row.key === action) continue;
    if (normalizeCombo(map[row.key]) === n) return row.key;
  }
  return null;
}

export function actionLabel(key: ShortcutActionKey): string {
  return SHORTCUT_ACTIONS.find((a) => a.key === key)?.label || key;
}

const LS = "sjmr.shortcuts.";

export function storageKey(userId: string) {
  return `${LS}${userId || "anon"}`;
}

export function readLocalShortcuts(userId: string): ShortcutMap {
  if (typeof window === "undefined") return { ...DEFAULT_SHORTCUTS };
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return { ...DEFAULT_SHORTCUTS };
    return mergeShortcuts(JSON.parse(raw) as Partial<ShortcutMap>);
  } catch {
    return { ...DEFAULT_SHORTCUTS };
  }
}

export function writeLocalShortcuts(userId: string, map: ShortcutMap) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(map));
    window.dispatchEvent(new Event("sjmr-shortcuts-changed"));
  } catch {
    /* ignore */
  }
}

let currentSave: (() => void | Promise<void>) | null = null;

export function registerSaveHandler(fn: () => void | Promise<void>) {
  currentSave = fn;
  return () => {
    if (currentSave === fn) currentSave = null;
  };
}

export function triggerCurrentSave() {
  if (currentSave) {
    void currentSave();
    return true;
  }
  // Fix 927: a settings box saves when it is left; the Save shortcut does the same without leaving it
  const box = document.activeElement;
  if (box instanceof HTMLElement && box.matches("input, textarea") && box.closest("[data-auto-save]")) {
    box.blur();
    box.focus();
    return true;
  }
  const root = document.querySelector("main") || document.body;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("button")];
  const save = buttons.find((b) => {
    if (b.disabled) return false;
    if (b.dataset.sjmrSave === "1") return true;
    const t = (b.textContent || "").replace(/\s+/g, " ").trim();
    return /^(Save|Save receipt|Save payment|Saving)/i.test(t);
  });
  if (save) {
    save.click();
    return true;
  }
  return false;
}

type DocumentActions = {
  print?: () => void;
  delete?: () => void;
};

let documentActions: DocumentActions | null = null;

/** The open document registers its own Print and Delete. A list screen must not. */
export function registerDocumentActions(actions: DocumentActions) {
  documentActions = actions;
  return () => {
    if (documentActions === actions) documentActions = null;
  };
}

export function hasDocumentPrint() {
  return typeof documentActions?.print === "function";
}

export function hasDocumentDelete() {
  return typeof documentActions?.delete === "function";
}

export function invokeDocumentPrint() {
  if (!documentActions?.print) return false;
  documentActions.print();
  return true;
}

export function invokeDocumentDelete() {
  if (!documentActions?.delete) return false;
  documentActions.delete();
  return true;
}

export function focusNextControl(from: HTMLElement) {
  const root = from.closest("main") || document.body;
  const list = [...root.querySelectorAll<HTMLElement>("input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])")].filter(
    (el) => el.offsetParent !== null && !el.closest(".no-print"),
  );
  const i = list.indexOf(from);
  const next = list[i + 1];
  next?.focus();
  if (next instanceof HTMLInputElement && next.type !== "checkbox") next.select();
  return next || null;
}
