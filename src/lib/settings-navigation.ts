import type { ModuleKey } from "./permissions";

/** Fix 928: the groups of Settings. Every setting has one place and one name. */
export const SETTINGS_GROUPS = [
  "Company", "Sales & stock", "Documents & print", "People", "PC & backup", "My settings",
] as const;

export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];
const [COMPANY, SALES, DOCUMENTS, PEOPLE, PC, MINE] = SETTINGS_GROUPS;

const entries = [
  { id: "home", label: "Overview", group: "" },
  { id: "company", label: "Company profile", group: COMPANY, hint: "Name, address, tax number, logo" },
  { id: "currency", label: "Currency & financial year", group: COMPANY, hint: "Currency, symbol, decimals, year start" },
  { id: "tax", label: "Tax", group: COMPANY, hint: "Tax rates, round off, places" },
  { id: "einvoicing", label: "E-invoicing", group: COMPANY, hint: "Providers and registration" },
  { id: "companies", label: "Companies", group: COMPANY, path: "/companies", module: "companies", hint: "Create, open, delete" },
  { id: "sales", label: "Sales & purchases", group: SALES, hint: "Credit limit, price lists, reminders, bank reconciliation" },
  { id: "inventory", label: "Stock & items", group: SALES, hint: "Below zero, valuation, units" },
  { id: "petty-cash", label: "Petty cash", group: SALES, hint: "Sheets, limits, approval" },
  { id: "jobs", label: "Job work", group: SALES, hint: "Billing and accounts" },
  { id: "modules", label: "Manufacturing", group: SALES, hint: "Switches" },
  { id: "numbering", label: "Numbers & prefixes", group: DOCUMENTS, hint: "Every document series" },
  { id: "invoice-layout", label: "Invoice design", group: DOCUMENTS, path: "/invoice-design", hash: "invoice-layout", module: "invoiceDesign", hint: "Layout, colours, columns" },
  { id: "voucher", label: "Voucher design", group: DOCUMENTS, path: "/invoice-design", hash: "voucher", module: "invoiceDesign", hint: "Receipts and payments" },
  { id: "design", label: "Titles & bank details", group: DOCUMENTS, hint: "Printed text" },
  { id: "report-design", label: "Report design", group: DOCUMENTS, hint: "Print, PDF and Excel" },
  { id: "cheque-templates", label: "Cheques", group: DOCUMENTS, path: "/cheque-templates", module: "chequePrint", hint: "Layouts and printer" },
  { id: "pdf", label: "Print & PDF", group: DOCUMENTS, hint: "PDF folder" },
  { id: "users", label: "Users & access", group: PEOPLE, path: "/users", module: "users", hint: "People, roles, sign-in, PIN" },
  { id: "staff", label: "Leave & gratuity", group: PEOPLE, hint: "Leave days, end of service" },
  { id: "backup", label: "Backup", group: PC, path: "/backup", module: "backup", hint: "Folder, schedule, restore" },
  { id: "network", label: "Network & internet", group: PC, path: "/network", module: "network", hint: "Office PCs and sign-in" },
  { id: "system", label: "This installation", group: PC, hint: "Free registration, install count" },
  { id: "ui", label: "Display", group: MINE, hint: "Menu size, forms, windows" },
  { id: "dashboard-settings", label: "Dashboard", group: MINE, path: "/dashboard-settings", hint: "Cards and tables" },
  { id: "shortcuts", label: "Keyboard shortcuts", group: MINE, path: "/shortcuts", hint: "Your keys" },
] as const;

export type SettingsSectionId = (typeof entries)[number]["id"];
type SettingsPath = Extract<(typeof entries)[number], { path: string }>["path"];
export type SettingsEntry = { id: SettingsSectionId; label: string; group: SettingsGroup | ""; path?: SettingsPath; hash?: string; module?: ModuleKey; hint?: string };
export const SETTINGS_SECTIONS: readonly SettingsEntry[] = entries;

export type SettingsAccess = {
  canView: (module: ModuleKey) => boolean;
  isEnabled: (module: ModuleKey) => boolean;
  role: string;
  office: boolean;
  einvoicing: boolean;
};

export function visibleSettingsSections(access: SettingsAccess): SettingsEntry[] {
  const admin = access.role === "ADMIN" || access.role === "SUPERADMIN";
  const available = (module: ModuleKey) => access.canView(module) && access.isEnabled(module);
  return SETTINGS_SECTIONS.filter((entry) => {
    switch (entry.id) {
      case "home": return true;
      case "petty-cash": return admin && available("settings") && available("pettyCash");
      case "tax": return access.canView("taxSettings");
      case "einvoicing": return access.canView("taxSettings") && access.einvoicing;
      case "companies": return admin && access.office && available("companies");
      case "staff": return available("settings") && access.isEnabled("payroll");
      case "jobs": return available("settings") && access.isEnabled("jobs");
      case "report-design":
      case "modules": return available("settings") && admin;
      case "ui":
      case "shortcuts":
      case "dashboard-settings": return Boolean(access.role);
      default: return entry.module ? available(entry.module) : available("settings");
    }
  });
}

/** Keep existing direct URLs and window/route guards while showing the screens inside Settings. */
export function settingsSectionForRoute(pathname: string, hash = ""): SettingsEntry | undefined {
  const path = pathname.replace(/\/$/, "");
  if (path === "/invoice-design" && hash === "voucher") return SETTINGS_SECTIONS.find((entry) => entry.id === "voucher");
  return SETTINGS_SECTIONS.find((entry) => entry.path === path);
}

/** The address of a line of Settings, with the place on that page when it is given. */
export function settingsHref(entry: Pick<SettingsEntry, "id" | "path" | "hash">, anchor = ""): string {
  if (entry.path) return `${entry.path}${anchor || entry.hash ? `#${anchor || entry.hash}` : ""}`;
  return entry.id === "home" ? "/settings" : `/settings#${entry.id}${anchor ? `/${anchor}` : ""}`;
}

export const groupSlug = (group: string) => group.toLowerCase().replace(/[^a-z]+/g, "-");
export const groupOfSlug = (slug: string): SettingsGroup | "" => SETTINGS_GROUPS.find((group) => groupSlug(group) === slug) ?? "";

/** Fix 928: pages that were moved or merged. An old link (saved, or printed in a manual) opens the new place. */
const MOVED: Record<string, { id: SettingsSectionId; anchor?: string } | { href: string }> = {
  "my-prefs": { id: "ui", anchor: "display-mine" },
  "backup-folder": { id: "backup", anchor: "backup-folder" },
  admin: { href: "/users?tab=switches" },
  "company/company-currency": { id: "currency", anchor: "company-currency" },
  "numbering/financial-year-start": { id: "currency", anchor: "financial-year-start" },
};

/** What a `/settings#...` link means now: a page of Settings (with a place on it), or the address of another screen. */
export function settingsLink(link: string): { id: string; anchor: string } | { href: string } {
  const [id = "", anchor = ""] = link.split("/", 2);
  const moved = MOVED[`${id}/${anchor}`] ?? MOVED[id];
  if (!moved) return { id, anchor };
  return "href" in moved ? moved : { id: moved.id, anchor: moved.anchor ?? "" };
}
