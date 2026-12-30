import { clientVpnAccess } from "../../desktop/lane-permissions.mjs";

export type ModuleKey =
  | "invoices"
  | "proformas"
  | "quotations"
  | "receipts"
  | "creditNotes"
  | "debitNotes"
  | "customers"
  | "vendors"
  | "vendorPayments"
  | "purchases"
  | "purchaseOrders"
  | "manufacturing"
  | "manufacturingApprove"
  | "manufacturingPost"
  | "manufacturingUnbuild"
  | "inventory"
  | "accounts"
  | "journals"
  | "reports"
  | "settings"
  | "users"
  | "employees"
  | "timesheets"
  | "advances"
  | "payroll"
  | "employeePayments"
  | "logs"
  | "invoiceDesign"
  | "database"
  | "backup"
  | "network"
  | "deliveryNotes"
  | "pdc"
  | "chequePrint"
  | "hiSec"
  | "clientVpn"
  | "whatsapp"
  | "jobs"
  | "pos"
  | "barcode"
  | "yearEnd"
  | "gstReturns"
  | "inventoryAdjustments"
  | "companies"
  | "cloudBackup"
  | "partyLists"
  // Fix 281: single-tick permissions of newer functions (not screens, not licence modules)
  | "einvoiceSend"
  | "einvoiceUnlock"
  | "bulkEdit"
  | "whatsappInbox"
  | "pettyCash"
  | "pettyApprove"
  // Fix 934
  | "creditOver"
  // Fix 935
  | "bankRecon"
  // Fix 686: tax and e-invoicing settings, split from Settings / Company (not a screen, not a licence module)
  | "taxSettings";

export type ActionKey = "view" | "add" | "edit" | "delete";
export type ModulePerm = Record<ActionKey, boolean>;
export type PermissionsMap = Partial<Record<ModuleKey, ModulePerm>>;

export const PAYROLL_MODULES: ModuleKey[] = [
  "employees",
  "timesheets",
  "advances",
  "payroll",
  "employeePayments",
];

/** Register every module here. Developer On/Off (module_flags) picks this list up automatically.
 *  Default is On. Off hides the menu, settings, reports and blocks the route. Posted history stays. */
export const MODULES: { key: ModuleKey; label: string }[] = [
  { key: "invoices", label: "Tax Invoices" },
  { key: "deliveryNotes", label: "Delivery Notes" },
  { key: "proformas", label: "Proformas" },
  { key: "quotations", label: "Quotations" },
  { key: "receipts", label: "Receipts (customers)" },
  { key: "creditNotes", label: "Credit Notes" },
  { key: "debitNotes", label: "Debit Notes" },
  { key: "customers", label: "Customers" },
  { key: "vendors", label: "Vendors" },
  { key: "vendorPayments", label: "Vendor Payments" },
  { key: "purchases", label: "Purchase Bills" },
  { key: "purchaseOrders", label: "Purchase Orders" },
  { key: "inventory", label: "Inventory" },
  { key: "accounts", label: "Chart of Accounts" },
  { key: "journals", label: "General Journal" },
  { key: "jobs", label: "Job Work" },
  { key: "pdc", label: "PDC Management" },
  { key: "chequePrint", label: "Cheque Printing" },
  { key: "reports", label: "Reports" },
  { key: "employees", label: "Employees" },
  { key: "timesheets", label: "Timesheets" },
  { key: "advances", label: "Employee Advances" },
  { key: "payroll", label: "Payroll Runs" },
  { key: "employeePayments", label: "Salary Payments" },
  { key: "settings", label: "Settings / Company" },
  { key: "invoiceDesign", label: "Invoice Design" },
  { key: "network", label: "Network" },
  { key: "backup", label: "Backup" },
  { key: "logs", label: "Auditor" },
  { key: "users", label: "Users management" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "pos", label: "POS Mode" },
  { key: "barcode", label: "Barcode Generator" },
  { key: "yearEnd", label: "Year-End Closing" },
  { key: "gstReturns", label: "GST Returns & India GST reports" },
  { key: "inventoryAdjustments", label: "Inventory Adjustments" },
  { key: "companies", label: "Companies screen" },
  { key: "cloudBackup", label: "Google Drive cloud backup" },
];

/** Company staff permissions within Inventory, not additional licence modules. */
export const INVENTORY_PERMISSIONS: {key:ModuleKey;label:string}[] = [
  {key:"manufacturing",label:"Manufacturing (stock and costs)"},
];

/**
 * Fix 686: Settings / Company covers the general company settings. Changing tax and e-invoicing settings (tax rates, places of
 * supply, tax number, e-invoicing and GST portal set-up) is its own row. A user saved before this row existed keeps exactly what
 * Settings / Company gave (hasPerm falls back to it); a new user gets the same ticks as Settings for the role. The Administrator
 * always has it. Backup, Network, Users, Invoice Design, Auditor, Hi-Sec and Developer already have their own rows.
 */
export const SETTINGS_PERMISSIONS: { key: ModuleKey; label: string }[] = [
  { key: "taxSettings", label: "Settings: tax & e-invoicing" },
];

/** A user's saved ticks with the tax row filled in from Settings / Company when it was never saved (what the screen should show). */
export function withTaxSettings(map: PermissionsMap): PermissionsMap {
  if (map.taxSettings || !map.settings) return map;
  return { ...map, taxSettings: { ...map.settings } };
}

/**
 * Fix 281: one-tick permissions (Users screen, under the role). `roles` = who has it when nothing was saved for the user yet.
 * The Administrator always has them. They are not screens and not licence modules.
 */
export const TICK_PERMISSIONS: Array<{ key: ModuleKey; label: string; hint: string; roles: string[] }> = [
  { key: "manufacturingApprove", label: "Manufacturing: approve bills of materials", hint: "Approve new immutable BOM versions. Manufacturing Edit is also required.", roles: [] },
  { key: "manufacturingPost", label: "Manufacturing: post builds", hint: "Consume components and receive finished stock with a balanced journal.", roles: [] },
  { key: "manufacturingUnbuild", label: "Manufacturing: unbuild and reverse", hint: "Dismantle available machines or reverse an unused operation with a reason.", roles: [] },
  { key: "einvoiceSend", label: "E-invoice: send to the provider, check, mark as sent", hint: "Without this tick the user can still make the e-invoice file (XML) but cannot send, check with the provider or mark a document as sent.", roles: ["ACCOUNTANT"] },
  { key: "einvoiceUnlock", label: "E-invoice: unlock a sent (locked) invoice or credit note", hint: "Unlocking also asks the Hi-Sec PIN and a written reason, and is kept in the audit trail. Off for everyone except the Administrator unless ticked.", roles: [] },
  { key: "bulkEdit", label: "Bulk edit (items, customers, vendors)", hint: "Change many records at once. The user also needs the Edit tick of that list. Selling price and status changes ask the Hi-Sec PIN.", roles: ["ACCOUNTANT"] },
  { key:"pettyApprove", label:"Approve petty cash", hint:"Review and approve monthly expenses with Hi-Sec access. A different user must post.", roles: [] },
  { key: "pettyCash", label: "Petty cash (Expense Entry)", hint: "Keep petty cash sheets of people, post a month to the accounts and undo a post (undo also asks the Hi-Sec PIN). Posting also needs the Journals Add tick. Off for everyone except the Administrator unless ticked.", roles: ["ACCOUNTANT"] },
  { key: "bankRecon", label: "Reconcile bank accounts", hint: "Import bank statements, tick, add missing entries and finish a month. Adding an entry also needs the right for that receipt, payment, bill or journal.", roles: ["ACCOUNTANT"] },
  { key: "creditOver", label: "Save above the credit limit", hint: "Needed only while Settings > Sales & purchases > Credit limit is on Stop. A written reason is asked and kept in the audit trail. Off for everyone except the Administrator unless ticked.", roles: [] },
  { key: "whatsappInbox", label: "WhatsApp: message center", hint: "See incoming messages, download a file, send a reply, and remove a message from SJMR. Off for everyone except the Administrator unless ticked.", roles: [] },
];
const TICK_BY_KEY = new Map(TICK_PERMISSIONS.map((t) => [t.key, t]));
export function isTickPermission(key: string): boolean {
  return TICK_BY_KEY.has(key as ModuleKey);
}

export function emptyPerm(): ModulePerm {
  return { view: false, add: false, edit: false, delete: false };
}
export function fullPerm(): ModulePerm {
  return { view: true, add: true, edit: true, delete: true };
}
export function viewOnly(): ModulePerm {
  return { view: true, add: false, edit: false, delete: false };
}

export function defaultsForRole(role: string): PermissionsMap {
  const all = {} as PermissionsMap;
  for (const m of [...MODULES, ...INVENTORY_PERMISSIONS]) {
    if (m.key === "manufacturing" && role !== "ADMIN") { all[m.key] = emptyPerm(); continue; }
    if (role === "ADMIN") {
      all[m.key] = fullPerm();
    }
    // Fix 315 (audit L5): a new VIEWER does not see the staff list; a new ACCOUNTANT sees Settings but cannot change them.
    // Users saved earlier keep their saved ticks (change them on the Users screen).
    else if (role === "VIEWER") all[m.key] = m.key === "users" ? emptyPerm() : viewOnly();
    else if (role === "ACCOUNTANT") {
      all[m.key] = m.key === "whatsapp"
        ? { view: true, add: true, edit: false, delete: false }
        : fullPerm();
      if (m.key === "users") all[m.key] = viewOnly();
      if (m.key === "settings") all[m.key] = viewOnly();
    } else {
      const salesMods: ModuleKey[] = [
        "invoices",
        "deliveryNotes",
        "proformas",
        "quotations",
        "receipts",
        "creditNotes",
        "customers",
        "jobs",
        "pos",
        "barcode",
      ];
      all[m.key] = salesMods.includes(m.key)
        ? { view: true, add: true, edit: true, delete: false }
        : viewOnly();
      if (m.key === "whatsapp") all[m.key] = { view: true, add: true, edit: false, delete: false };
      // Security fix: reports (and gstReturns, which falls back to reports) are view-only for SALES by default.
      if (m.key === "reports") all[m.key] = viewOnly();
      if (m.key === "users" || m.key === "settings" || m.key === "accounts" || m.key === "network" || m.key === "database") {
        all[m.key] = emptyPerm();
      }
      if (PAYROLL_MODULES.includes(m.key)) all[m.key] = emptyPerm();
    }
  }
  // Fix 686: tax & e-invoicing settings start with the same ticks as Settings / Company for the role
  all.taxSettings = all.settings ? { ...all.settings } : emptyPerm();
  if (role === "ADMIN") all.hiSec = fullPerm();
  else all.hiSec = emptyPerm();
  // Fix 122: smart name lists (recent / owing, balance beside the name). One tick: View.
  all.partyLists = viewOnly();
  for (const t of TICK_PERMISSIONS) all[t.key] = role === "ADMIN" || t.roles.includes(role) ? viewOnly() : emptyPerm();
  if (role === "ADMIN") all.clientVpn = { view: true, add: false, edit: true, delete: false };
  else all.clientVpn = emptyPerm();
  return all;
}

export function parsePermissions(raw?: string | null): PermissionsMap {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as PermissionsMap;
  } catch {
    return {};
  }
}

export function stringifyPermissions(p: PermissionsMap): string {
  return JSON.stringify(p);
}

const ASSIGNABLE_ROLES = new Set(["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"]);

export function assertStaffRole(role: string) {
  const name = String(role || "").trim().toUpperCase();
  if (!ASSIGNABLE_ROLES.has(name)) throw new Error("Invalid role.");
  return name;
}

export function hasPerm(
  raw: string | null | undefined,
  module: ModuleKey,
  action: ActionKey,
  role?: string,
): boolean {
  if (role === "SUPERADMIN") return true;
  // Community Edition: "database" (the Admin tools) is the administrator's.
  if (module === "database") return role === "ADMIN";
  if (role === "ADMIN") return true;
  if (module === "partyLists") {
    // Not in the module list: a user without a saved choice keeps the smart lists; the administrator can untick it per user.
    const mapLists = parsePermissions(raw);
    return mapLists.partyLists ? Boolean(mapLists.partyLists.view) : true;
  }
  const tick = TICK_BY_KEY.get(module);
  if (tick) {
    // one tick (stored as View). A user saved before the tick existed gets the default of the role.
    const saved = parsePermissions(raw)[module];
    return saved ? Boolean(saved.view) : tick.roles.includes(String(role || ""));
  }
  if (module === "hiSec") {
    const mapHi = parsePermissions(raw);
    return Boolean(mapHi.hiSec?.delete);
  }
  if (module === "clientVpn") {
    const flags = clientVpnAccess(raw, role);
    if (action === "view") return flags.view;
    if (action === "edit") return flags.edit;
    return false;
  }
  if (role === "SALES" && PAYROLL_MODULES.includes(module)) return false;
  const map = parsePermissions(raw);
  if (map[module]) return Boolean(map[module]?.[action]);
  // Fix 686: never saved for this user: keeps what Settings / Company gave
  if (module === "taxSettings" && map.settings) return Boolean(map.settings[action]);
  if (module === "deliveryNotes" && map.invoices) return Boolean(map.invoices[action]);
  if (module === "pdc" && (map.journals || map.receipts || map.vendorPayments)) {
    return Boolean(map.journals?.[action] || map.receipts?.[action] || map.vendorPayments?.[action]);
  }
  if (module === "chequePrint" && (map.settings || map.accounts || map.vendorPayments)) {
    return Boolean(map.settings?.[action] || map.accounts?.[action] || map.vendorPayments?.[action]);
  }
  if (module === "debitNotes") return Boolean(map.purchases?.[action]);
  if (module === "quotations") return Boolean(map.proformas?.[action] || map.quotations?.[action]);
  if (module === "invoiceDesign" || module === "backup" || module === "network") {
    return Boolean(map.settings?.[action]);
  }
  if (module === "pos" && map.invoices) return Boolean(map.invoices[action]);
  if (module === "barcode" && map.inventory) return Boolean(map.inventory[action]);
  if (module === "logs") return Boolean(map.settings?.view || map.users?.view);
  // Fix 143: modules split from an older one. A user saved before keeps what the older module gave.
  if (module === "yearEnd" && map.journals) return Boolean(map.journals[action]);
  if (module === "gstReturns" && map.reports) return Boolean(map.reports[action]);
  if (module === "inventoryAdjustments" && map.inventory) return Boolean(map.inventory[action]);
  if (module === "cloudBackup" && (map.backup || map.settings)) return Boolean((map.backup ?? map.settings)?.[action]);
  const fallback = defaultsForRole(role || "VIEWER");
  return Boolean(fallback[module]?.[action]);
}
