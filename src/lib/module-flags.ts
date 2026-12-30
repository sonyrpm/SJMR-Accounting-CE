import { MODULES, type ModuleKey } from "@/lib/permissions";

export type ExportScreen = "customers" | "vendors" | "employees" | "accounts" | "inventory";

export const EXPORT_SCREENS: { key: ExportScreen; label: string }[] = [
  { key: "customers", label: "Customers" },
  { key: "vendors", label: "Suppliers" },
  { key: "employees", label: "Employees" },
  { key: "accounts", label: "Chart of Accounts" },
  { key: "inventory", label: "Inventory" },
];

/** Master switches. Developer itself stays available so a module can be turned back on.
 *  Every module in MODULES except Developer is a company On/Off switch.
 *  A missing key stays On, except Job Work, so an existing company is not rewritten on upgrade.
 *  A new company writes defaultModuleFlags() explicitly. Off hides the menu and blocks the route.
 *  Posted history stays in the ledger. */
export const TOGGLE_MODULES = MODULES.filter((m) => m.key !== "database");

/** New company, and the Developer Default button. Job Work, PDC, cheque printing, payroll tools, audit, WhatsApp, POS and barcode start off.
 *  Community edition: Network stays on, so the administrator finds the office LAN switch (the LAN itself starts off). */
export const DEFAULT_OFF_MODULES: ModuleKey[] = [
  "chequePrint",
  "advances",
  "employeePayments",
  "pdc",
  "timesheets",
  "payroll",
  "logs",
  "barcode",
  "pos",
  "jobs",
  "whatsapp",
];

const DEFAULT_OFF = new Set<ModuleKey>(DEFAULT_OFF_MODULES);

/** Licence allow-list. null means every module (old installs and trials). */
const LICENCE_ALWAYS = new Set<ModuleKey>(["settings", "taxSettings", "users", "backup", "database"]);
let licenceList: string[] | null = null;

export function setLicensedModules(list: string[] | null) {
  licenceList = list;
}

/** Modules the owner switched off from the licence admin feature table (kept beside the licence on this PC). */
let licenceOff: string[] = [];

export function setLicenceModuleOff(list: string[] | null | undefined) {
  licenceOff = Array.isArray(list) ? list : [];
}

/** Fix 186: permissions granted to this PC from the licence admin feature table. */
let licenceOn: string[] = [];

export function setLicenceModuleOn(list: string[] | null | undefined) {
  licenceOn = Array.isArray(list) ? list : [];
}

export function licenceModuleOn(): string[] {
  return licenceOn;
}

export function licenceModuleOff(): string[] {
  return licenceOff;
}

export function licensedModules(): string[] | null {
  return licenceList;
}

/** Modules added in Fix 143. A licence list without the mark was issued before them: they count as on, so nobody loses a screen. */
export const COUNTRY_MODULES = ["countryAE", "countryIN"] as const;
// countryGEN (Fix 639) is checked by its own V7 rule above, so it is not in this V2 list.
export const NEW_LICENCE_MODULES: string[] = ["yearEnd", "gstReturns", "inventoryAdjustments", "companies", "cloudBackup", ...COUNTRY_MODULES];
export const LICENCE_MODULES_MARK = "licenceV2";
/** Fix 277: UAE e-invoicing is a licence module. A list saved before it existed (no V3 mark) counts it as on. */
export const LICENCE_MODULES_MARK_V3 = "licenceV3";
export const NEW_LICENCE_MODULES_V3: string[] = ["einvoiceAE"];
/** Fix 286: the e-invoicing providers are licence modules. A list saved before them (no V4 mark) counts all of them as on. */
export const LICENCE_MODULES_MARK_V4 = "licenceV4";
export const NEW_LICENCE_MODULES_V4: string[] = ["einvAigentrix", "einvAzdan", "einvAzdanDev"];
/** Fix 366: India e-invoicing (GST portal) is a licence module. A list saved before it (no V5 mark) counts it as on. */
export const LICENCE_MODULES_MARK_V5 = "licenceV5";
export const NEW_LICENCE_MODULES_V5: string[] = ["einvoiceIN"];
/** Fix 385: Administrators may edit / delete journals is a licence module. A list saved before it (no V6 mark) counts it as on. */
export const LICENCE_MODULES_MARK_V6 = "licenceV6";
export const NEW_LICENCE_MODULES_V6: string[] = ["adminJournalEdit"];
/** Fix 639: the General country is a licence module. A list saved before it (no V7 mark) counts it as on. */
export const LICENCE_MODULES_MARK_V7 = "licenceV7";
export const NEW_LICENCE_MODULES_V7: string[] = ["countryGEN"];
/** Fix 761: PostgreSQL is the default database of every licence. A list saved before it (no V8 mark) counts it as on; a marked list means what it ticks. */
export const LICENCE_MODULES_MARK_V8 = "licenceV8";
export const NEW_LICENCE_MODULES_V8: string[] = ["postgresEngine"];
/** Fix 764: Manufacturing, Supplier e-invoices, COH Excel, Business Health and Expense Entry got their own boxes. A list saved before (no V9 mark) counts them as on. */
export const LICENCE_MODULES_MARK_V9 = "licenceV9";
export const NEW_LICENCE_MODULES_V9: string[] = ["manufacturing", "supplierEinvoices", "cohExcel", "businessHealth", "expenseEntry"];

/** Fix 184: permissions the licence admin ticks for ONE licence. Never on for a missing or "all modules" list, never on for an older list. */
export const PERMISSION_MODULES: string[] = ["companyDelete", "pgMove"];

export function moduleInLicence(key: string): boolean {
  if (LICENCE_ALWAYS.has(key as ModuleKey)) return true;
  if (key === "einvWafeqSandbox" || key === "einvWafeqLive" || PERMISSION_MODULES.includes(key)) return !licenceOff.includes(key) && (licenceOn.includes(key) || (licenceList !== null && licenceList.includes(key)));
  if (licenceOff.includes(key)) return false;
  if (key === "postgresEngine" && licenceOn.includes(key)) return true; // granted to this PC from the licence admin feature table
  if (licenceList === null) return true;
  if (!licenceList.includes(LICENCE_MODULES_MARK) && NEW_LICENCE_MODULES.includes(key)) return true;
  if (!licenceList.includes(LICENCE_MODULES_MARK_V3) && NEW_LICENCE_MODULES_V3.includes(key)) return true;
  if (!licenceList.includes(LICENCE_MODULES_MARK_V4) && NEW_LICENCE_MODULES_V4.includes(key)) return true;
  if (!licenceList.includes(LICENCE_MODULES_MARK_V5) && NEW_LICENCE_MODULES_V5.includes(key)) return true;
  if (!licenceList.includes(LICENCE_MODULES_MARK_V6) && NEW_LICENCE_MODULES_V6.includes(key)) return true;
  if (!licenceList.includes(LICENCE_MODULES_MARK_V7) && NEW_LICENCE_MODULES_V7.includes(key)) return true;
  if (!licenceList.includes(LICENCE_MODULES_MARK_V8) && NEW_LICENCE_MODULES_V8.includes(key)) return true;
  if (!licenceList.includes(LICENCE_MODULES_MARK_V9) && NEW_LICENCE_MODULES_V9.includes(key)) return true;
  return licenceList.includes(key);
}

/** Fix 764: a screen with its own licence box. Throws the plain message when this licence does not include it (server actions call it first). */
export function requireLicenceScreen(key: string, what: string): void {
  if (!moduleInLicence(key)) throw new Error(`${what} is not included in your licence. Ask for it to be added.`);
}

export function defaultModuleFlags(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const mod of TOGGLE_MODULES) out[mod.key] = !DEFAULT_OFF.has(mod.key);
  return out;
}

export function allModulesOn(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const mod of TOGGLE_MODULES) out[mod.key] = true;
  return out;
}

export function parseFlagMap(raw?: string | null): Record<string, boolean> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed || {})) out[key] = value !== false;
    return out;
  } catch {
    return {};
  }
}

export function isModuleEnabled(_raw: string | null | undefined, key: ModuleKey): boolean {
  if (key === "database") return true;
  return moduleInLicence(key);
}

/** Fix 862: Job Work shows only when the licence has it AND the company switched it on (Settings > Job Work > Enable Job Work, default off). */
export function jobWorkOn(settings: { module_flags?: string | null; job_work_enabled?: boolean | null } | null | undefined): boolean {
  return Boolean(settings) && isModuleEnabled(settings?.module_flags, "jobs") && settings?.job_work_enabled === true;
}

export function exportAllowedForAdmin(_raw: string | null | undefined, _screen: ExportScreen): boolean {
  // Community Edition: the administrator may always export to Excel (with the Hi-Sec PIN).
  return true;
}

export function masterExportBlock(role: string, active: boolean, flags: string | null | undefined, screen: ExportScreen): string {
  if (active === false) return "This account is disabled";
  if (role === "SUPERADMIN") return "";
  if (role === "ADMIN") {
    if (!exportAllowedForAdmin(flags, screen)) return "Export to Excel is not enabled for Admin on this screen";
    return "pin";
  }
  return "Export to Excel is available to the administrator";
}

/** Fix 143: the Country step offers only the countries the licence includes (no list or an older licence = all). */
export function licensedCountries<T extends { code: string }>(list: T[]): T[] {
  return list.filter((c) => moduleInLicence(`country${c.code}`));
}
