/**
 * Which modules and countries the licence on this PC allows, for the books server (it cannot import the app's TypeScript).
 * Same rules as `moduleInLicence` in src/lib/module-flags.ts (a test keeps the two equal on many cases):
 * a list without the mark "licenceV2" was issued before the Fix 143 modules, so those count as on; a module the owner switched off
 * in the licence admin feature table (kept beside the licence on this PC) is off; no list at all (old installs, trials) = everything.
 */
const ALWAYS = new Set(["settings", "users", "backup", "database"]);
const MARK = "licenceV2";
const NEWER = ["yearEnd", "gstReturns", "inventoryAdjustments", "companies", "cloudBackup", "countryAE", "countryIN"];
// Fix 277: UAE e-invoicing became a module; a list saved before it (no "licenceV3") counts it as on.
const MARK_V3 = "licenceV3";
const NEWER_V3 = ["einvoiceAE"];
// Fix 286: the e-invoicing providers are modules; a list saved before them (no "licenceV4") counts all of them as on.
const MARK_V4 = "licenceV4";
const NEWER_V4 = ["einvAigentrix", "einvAzdan", "einvAzdanDev"];
// Fix 366: India e-invoicing (GST portal) is a module; a list saved before it (no "licenceV5") counts it as on.
const MARK_V5 = "licenceV5";
const NEWER_V5 = ["einvoiceIN"];
// Fix 385: Administrators may edit / delete journals is a module; a list saved before it (no "licenceV6") counts it as on.
const MARK_V6 = "licenceV6";
const NEWER_V6 = ["adminJournalEdit"];
// Fix 639: the General country is a module; a list saved before it (no "licenceV7") counts it as on.
const MARK_V7 = "licenceV7";
const NEWER_V7 = ["countryGEN"];
// Fix 761: PostgreSQL is the default database of every licence; a list saved before it (no "licenceV8") counts it as on.
const MARK_V8 = "licenceV8";
const NEWER_V8 = ["postgresEngine"];
// Fix 764: Manufacturing, Supplier e-invoices, COH Excel, Business Health, Expense Entry have their own boxes; a list without "licenceV9" counts them as on.
const MARK_V9 = "licenceV9";
const NEWER_V9 = ["manufacturing", "supplierEinvoices", "cohExcel", "businessHealth", "expenseEntry"];

/** @param {{modules?: string[] | null, moduleOff?: string[] | null} | null | undefined} lic */
export function moduleAllowed(lic, key) {
  const k = String(key || "");
  if (ALWAYS.has(k)) return true;
  const off = Array.isArray(lic?.moduleOff) ? lic.moduleOff : [];
  if (off.includes(k)) return false;
  const list = Array.isArray(lic?.modules) ? lic.modules : null;
  if (k === "einvWafeqSandbox" || k === "einvWafeqLive") return permissionAllowed(lic, k);
  if (list === null) return true;
  if (!list.includes(MARK) && NEWER.includes(k)) return true;
  if (!list.includes(MARK_V3) && NEWER_V3.includes(k)) return true;
  if (!list.includes(MARK_V4) && NEWER_V4.includes(k)) return true;
  if (!list.includes(MARK_V5) && NEWER_V5.includes(k)) return true;
  if (!list.includes(MARK_V6) && NEWER_V6.includes(k)) return true;
  if (!list.includes(MARK_V7) && NEWER_V7.includes(k)) return true;
  if (!list.includes(MARK_V8) && NEWER_V8.includes(k)) return true;
  if (!list.includes(MARK_V9) && NEWER_V9.includes(k)) return true;
  return list.includes(k);
}

/** Fix 184: a permission ticked for this licence only (never granted by "all modules", an older list or no list). */
export function permissionAllowed(lic, key) {
  const off = Array.isArray(lic?.moduleOff) ? lic.moduleOff : [];
  if (off.includes(String(key))) return false;
  if (Array.isArray(lic?.moduleOn) && lic.moduleOn.includes(String(key))) return true; // granted to this PC from the licence admin feature table
  return Array.isArray(lic?.modules) && lic.modules.includes(String(key));
}

/** Administrators of this licence may delete any company (not only demo companies). */
export function adminMayDeleteCompanies(lic) {
  return permissionAllowed(lic, "companyDelete");
}

/**
 * Fix 761: PostgreSQL is the default database of every licence and trial. Only a licence list that carries the V8 mark and does not tick it
 * (or a PC switched Off from the licence admin feature table) is limited to Standard (PGlite). A PC switched On from the feature table may use it.
 */
export function postgresAllowed(lic) {
  const off = Array.isArray(lic?.moduleOff) ? lic.moduleOff : [];
  if (off.includes("postgresEngine")) return false;
  if (Array.isArray(lic?.moduleOn) && lic.moduleOn.includes("postgresEngine")) return true;
  return moduleAllowed(lic, "postgresEngine");
}

/** Customers (Admin role) may move companies to PostgreSQL: a permission, off unless this licence or this PC ticks it. The Developer is never limited by it. */
export function pgMoveAllowed(lic) {
  return permissionAllowed(lic, "pgMove");
}

export const COUNTRY_NOT_LICENSED = "Your licence allows other countries only. Ask for this country to be added to the licence.";

/** @param {string} code */
export function countryAllowed(lic, code) {
  return moduleAllowed(lic, `country${String(code || "").trim().toUpperCase()}`);
}
