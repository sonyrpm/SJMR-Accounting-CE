/**
 * Fix 765: the rules behind the "Users & access" screens (People, Roles). Pure code, no screen, no server.
 *
 * The saved permission map of a user does NOT change (see permissions.ts). This file only reads it and writes it back in a simpler way:
 * the screens-by-ticks grid is grouped into areas with one level each (No access, View only, Can work, Full), and the loose
 * single ticks are listed as "special powers". A person who differs from the role's starting point is counted as "Custom".
 */
import {
  INVENTORY_PERMISSIONS,
  MODULES,
  SETTINGS_PERMISSIONS,
  TICK_PERMISSIONS,
  defaultsForRole,
  emptyPerm,
  fullPerm,
  viewOnly,
  type ModuleKey,
  type ModulePerm,
  type PermissionsMap,
} from "@/lib/permissions";

export type Level = "none" | "view" | "work" | "full";
export const LEVELS: { id: Level; label: string; hint: string }[] = [
  { id: "none", label: "No access", hint: "Does not see these screens." },
  { id: "view", label: "View only", hint: "Can look, cannot add, change or delete." },
  { id: "work", label: "Can work", hint: "Can look, add and change. Cannot delete." },
  { id: "full", label: "Full", hint: "Can also delete (a delete still asks the Hi-Sec PIN)." },
];

export function levelPerm(level: Level): ModulePerm {
  if (level === "full") return fullPerm();
  if (level === "work") return { view: true, add: true, edit: true, delete: false };
  if (level === "view") return viewOnly();
  return emptyPerm();
}

/** The level a saved row stands for, or "custom" when its ticks do not match one of the four levels. */
export function levelOf(p: Partial<ModulePerm> | undefined): Level | "custom" {
  const v = Boolean(p?.view), a = Boolean(p?.add), e = Boolean(p?.edit), d = Boolean(p?.delete);
  if (!v && !a && !e && !d) return "none";
  if (v && !a && !e && !d) return "view";
  if (v && a && e && !d) return "work";
  if (v && a && e && d) return "full";
  return "custom";
}

export type AccessGroup = { id: string; label: string; hint: string; modules: ModuleKey[] };

/** Every screen permission belongs to exactly one area (a test keeps it so). */
export const ACCESS_GROUPS: AccessGroup[] = [
  { id: "sales", label: "Sales and customers", hint: "Invoices, quotations, proformas, delivery notes, receipts, credit notes, customers, POS, job work", modules: ["invoices", "quotations", "proformas", "deliveryNotes", "receipts", "creditNotes", "customers", "pos", "jobs"] },
  { id: "purchases", label: "Purchases and vendors", hint: "Bills, orders, debit notes, vendors, vendor payments", modules: ["purchases", "purchaseOrders", "debitNotes", "vendors", "vendorPayments"] },
  { id: "stock", label: "Stock", hint: "Items, adjustments, barcodes", modules: ["inventory", "inventoryAdjustments", "barcode"] },
  { id: "manufacturing", label: "Manufacturing", hint: "Bills of materials and builds", modules: ["manufacturing"] },
  { id: "accounting", label: "Accounting and bank", hint: "Chart of accounts, journals, PDC, cheques, year-end", modules: ["accounts", "journals", "pdc", "chequePrint", "yearEnd"] },
  { id: "payroll", label: "Staff and payroll", hint: "Employees, timesheets, advances, payroll, salary payments", modules: ["employees", "timesheets", "advances", "payroll", "employeePayments"] },
  { id: "reports", label: "Reports", hint: "All reports and tax returns", modules: ["reports", "gstReturns"] },
  { id: "setup", label: "Company setup", hint: "Settings, tax settings, invoice design, backup, network, auditor, companies", modules: ["settings", "taxSettings", "invoiceDesign", "backup", "cloudBackup", "network", "logs", "companies"] },
  { id: "users", label: "Users and access", hint: "This area", modules: ["users"] },
];

const LABELS = new Map<ModuleKey, string>(
  [...MODULES, ...INVENTORY_PERMISSIONS, ...SETTINGS_PERMISSIONS].map((m) => [m.key, m.label]),
);
export function moduleLabel(key: ModuleKey): string {
  return LABELS.get(key) || key;
}

/** The module keys of the "Fine-tune each screen" grid, in the order of the areas. */
export function fineTuneModules(): { key: ModuleKey; label: string }[] {
  return ACCESS_GROUPS.flatMap((g) => g.modules.map((key) => ({ key, label: moduleLabel(key) })));
}

function rowOf(perms: PermissionsMap, key: ModuleKey): ModulePerm {
  return { ...emptyPerm(), ...(perms[key] || {}) };
}

export type GroupState = {
  /** The level most screens of the area have (the highest when two levels are equally many). */
  level: Level;
  /** Screens that differ from that level. */
  exceptions: { key: ModuleKey; label: string; level: Level | "custom" }[];
};

const RANK: Level[] = ["none", "view", "work", "full"];

export function groupState(perms: PermissionsMap, group: AccessGroup): GroupState {
  const counts = new Map<Level, number>();
  const each = group.modules.map((key) => ({ key, level: levelOf(rowOf(perms, key)) }));
  for (const e of each) if (e.level !== "custom") counts.set(e.level, (counts.get(e.level) || 0) + 1);
  let best: Level = "none";
  let bestN = -1;
  for (const lv of RANK) {
    const n = counts.get(lv) || 0;
    if (n >= bestN && n > 0) { best = lv; bestN = n; }
  }
  return {
    level: best,
    exceptions: each.filter((e) => e.level !== best).map((e) => ({ key: e.key, label: moduleLabel(e.key), level: e.level })),
  };
}

export function setGroupLevel(perms: PermissionsMap, group: AccessGroup, level: Level): PermissionsMap {
  const next: PermissionsMap = { ...perms };
  for (const key of group.modules) next[key] = levelPerm(level);
  return next;
}

export function levelLabel(level: Level | "custom"): string {
  return level === "custom" ? "Custom" : LEVELS.find((l) => l.id === level)?.label || level;
}

// ---- special powers ---------------------------------------------------------------------------------------------

export type Power = {
  key: ModuleKey;
  label: string;
  hint: string;
  /** The Hi-Sec PIN is asked every time this power is used. */
  pin?: boolean;
};

const tick = (key: ModuleKey) => TICK_PERMISSIONS.find((t) => t.key === key);

export const POWERS: Power[] = [
  { key: "bankRecon", label: "Reconcile bank accounts", hint: "Import, tick and finish a bank statement. Adding a missing entry also needs the right for it. Opening a finished month asks the PIN.", pin: true },
  { key: "creditOver", label: "Save above the credit limit", hint: "Needed only while Settings > Sales & purchases > Credit limit is on Stop. Asks a written reason and is kept in the audit trail." },
  { key: "hiSec", label: "Delete records", hint: "Without this switch even the right Hi-Sec PIN is refused.", pin: true },
  { key: "einvoiceSend", label: "Send e-invoices to the provider", hint: "Check with the provider, send, mark as sent. Making the file needs no switch." },
  { key: "einvoiceUnlock", label: "Unlock a sent e-invoice", hint: "Asks a written reason and is kept in the audit trail.", pin: true },
  { key: "bulkEdit", label: "Change many records at once", hint: "Bulk edit of items, customers and vendors. The person also needs Can work on that list. Price and status changes ask the PIN.", pin: true },
  { key:"pettyApprove", label:"Approve petty cash", hint:"Needs Petty cash and Hi-Sec permission. Another user posts.", pin:true },
  { key: "pettyCash", label: "Petty cash", hint: "Petty cash sheets in Expense Entry. Posting a month also needs Journals Add; undoing a post asks the PIN.", pin: true },
  { key: "manufacturingApprove", label: "Manufacturing: approve bills of materials", hint: "Approve new bill-of-materials versions. Manufacturing access is also needed." },
  { key: "manufacturingPost", label: "Manufacturing: post builds", hint: "Consume components and receive finished stock with a balanced journal." },
  { key: "manufacturingUnbuild", label: "Manufacturing: unbuild and reverse", hint: "Dismantle available machines or reverse an unused operation with a reason." },
  { key: "partyLists", label: "Smart name lists", hint: "Recent and owing customers first, balance beside the name. Also needs the company switch." },
];

export function powerOn(perms: PermissionsMap, role: string, key: ModuleKey): boolean {
  if (key === "hiSec") return Boolean(perms.hiSec?.delete);
  if (key === "partyLists") return perms.partyLists ? Boolean(perms.partyLists.view) : true;
  if (key === "clientVpn") return Boolean(perms.clientVpn?.edit);
  const t = tick(key);
  if (t) return perms[key] ? Boolean(perms[key]?.view) : t.roles.includes(role);
  return Boolean(perms[key]?.view);
}

export function setPower(perms: PermissionsMap, key: ModuleKey, on: boolean): PermissionsMap {
  if (key === "hiSec") return { ...perms, hiSec: on ? { view: true, add: false, edit: false, delete: true } : emptyPerm() };
  if (key === "clientVpn") return { ...perms, clientVpn: on ? { view: true, add: false, edit: true, delete: false } : emptyPerm() };
  return { ...perms, [key]: on ? viewOnly() : emptyPerm() };
}

// ---- compare with the role --------------------------------------------------------------------------------------

export type RoleDiff = { areas: string[]; powers: string[]; count: number };

/** What differs from the starting point of the role. `perms` is a full map as the screen holds it. */
export function diffFromRole(perms: PermissionsMap, role: string): RoleDiff {
  const base = defaultsForRole(role);
  const areas: string[] = [];
  for (const g of ACCESS_GROUPS) {
    const differs = g.modules.some((key) => {
      const a = rowOf(perms, key);
      const b = rowOf(base, key);
      return a.view !== b.view || a.add !== b.add || a.edit !== b.edit || a.delete !== b.delete;
    });
    if (differs) areas.push(g.label);
  }
  const powers = POWERS.filter((p) => powerOn(perms, role, p.key) !== powerOn(base, role, p.key)).map((p) => p.label);
  return { areas, powers, count: areas.length + powers.length };
}

// ---- roles --------------------------------------------------------------------------------------------------------

export type RoleId = "ADMIN" | "ACCOUNTANT" | "SALES" | "VIEWER";
export const ROLES: { id: RoleId; label: string; blurb: string }[] = [
  { id: "ADMIN", label: "Administrator", blurb: "Runs the company: people, settings, backup, everything." },
  { id: "ACCOUNTANT", label: "Accountant", blurb: "Does the books, bank, payroll and reports. Looks at settings and people." },
  { id: "SALES", label: "Sales", blurb: "Front desk: invoices, quotations, receipts, customers, POS. Cannot delete or see payroll." },
  { id: "VIEWER", label: "Viewer", blurb: "Can look at screens and reports. Cannot add, change or delete. Does not see the people list." },
];

export function roleLabel(role: string): string {
  const up = String(role || "").toUpperCase();
  if (up === "SUPERADMIN") return "Main PC";
  return ROLES.find((r) => r.id === up)?.label || up;
}

/** What each role starts with, read from the real defaults (never typed by hand, so it cannot drift). */
export function roleStart(role: RoleId): { groups: { group: AccessGroup; state: GroupState }[]; powers: { power: Power; on: boolean }[] } {
  const map = defaultsForRole(role);
  return {
    groups: ACCESS_GROUPS.map((group) => ({ group, state: groupState(map, group) })),
    powers: POWERS.map((power) => ({ power, on: powerOn(map, role, power.key) })),
  };
}

// ---- plain sentences ----------------------------------------------------------------------------------------------

export type Summary = { can: string[]; cannot: string[] };

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** "Ravi can ... / cannot ..." in plain words, from the saved map. */
export function summarize(perms: PermissionsMap, role: string): Summary {
  const full: string[] = [], work: string[] = [], view: string[] = [], none: string[] = [];
  const extra: string[] = [];
  for (const g of ACCESS_GROUPS) {
    const st = groupState(perms, g);
    const name = lower(g.label);
    if (st.level === "full") full.push(name);
    else if (st.level === "work") work.push(name);
    else if (st.level === "view") view.push(name);
    else none.push(name);
    for (const ex of st.exceptions) {
      extra.push(`${moduleLabel(ex.key)}: ${levelLabel(ex.level)}`);
    }
  }
  const can: string[] = [];
  const cannot: string[] = [];
  if (full.length) can.push(`Add, change and delete in: ${full.join(", ")}`);
  if (work.length) can.push(`Add and change, but not delete, in: ${work.join(", ")}`);
  if (view.length) can.push(`Only look at: ${view.join(", ")}`);
  if (none.length) cannot.push(`Open: ${none.join(", ")}`);
  for (const p of POWERS) {
    if (powerOn(perms, role, p.key)) can.push(p.label + (p.pin ? " (asks the PIN)" : ""));
    else cannot.push(p.label);
  }
  if (extra.length) can.push(`Differs on single screens: ${extra.join("; ")}`);
  return { can, cannot };
}

// ---- people list ---------------------------------------------------------------------------------------------------

export type StaffRow = { id: string; name: string; username: string | null; email: string | null; role: string; permissions: string; is_active: boolean };

export function initials(name: string): string {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export type PeopleFilter = "all" | RoleId | "off";

export function peopleCounts(rows: StaffRow[]) {
  return {
    all: rows.length,
    ADMIN: rows.filter((r) => r.role === "ADMIN").length,
    ACCOUNTANT: rows.filter((r) => r.role === "ACCOUNTANT").length,
    SALES: rows.filter((r) => r.role === "SALES").length,
    VIEWER: rows.filter((r) => r.role === "VIEWER").length,
    off: rows.filter((r) => !r.is_active).length,
  };
}

export function filterPeople(rows: StaffRow[], filter: PeopleFilter, q: string): StaffRow[] {
  const needle = q.trim().toLowerCase();
  return rows.filter((r) => {
    if (filter === "off" ? r.is_active : filter !== "all" && r.role !== filter) return false;
    if (!needle) return true;
    return `${r.name} ${r.username || ""} ${r.email || ""}`.toLowerCase().includes(needle);
  });
}
