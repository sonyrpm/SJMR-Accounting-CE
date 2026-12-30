import type { BooksFile } from "@/lib/local-backup";
import { resetBoundCompany } from "@/lib/company-binding";
import { isKnownBackupApp } from "@/lib/legacy-ids";
import { assertBackupCountry, backupCountryOf } from "@/lib/tax/backup-country";
import type { Sql } from "@/lib/db";
import { countryChoice, PACK_META } from "@/lib/tax/meta";
import { checkCompanyTax } from "@/lib/tax/party-tax";
import { writeCountryOnce } from "@/lib/tax/profile";
import { checkCurrencyChoice, writeCurrencyChoice } from "@/lib/currency-settings";
import { checkBrandImages } from "@/lib/company-brand";
import { checkGeneralTax, type GeneralTax } from "@/lib/tax/packs/gen/profile";
import { currencyInfo } from "@/lib/currency";

export type CompanyRow = { id: string; name: string; country?: string; createdAt?: string; demo?: boolean; /** the company's database: PostgreSQL ("native") or the standard PGlite; shown as PST / PGL */ engine?: "pglite" | "native" };
export const engineMark = (row: { engine?: string }) => (row.engine === "native" ? { code: "PST", title: "PostgreSQL database" } : { code: "PGL", title: "PGlite, the standard database" });
export type CompanyList = {
  active?: string;
  companies?: CompanyRow[];
  id?: string;
  pending?: boolean;
  limit?: number;
  /** Fix 177: the main PC's "remember sign-in when switching companies" setting and the sign-ins it still holds per company. */
  remember?: { enabled?: boolean; hours?: number };
  parked?: Record<string, { until?: string; users?: string[] }>;
  /** Fix 177: users signed in elsewhere right now (other PCs, phones); a company switch signs them out. */
  others?: Array<{ name: string; where?: string }>;
};
export type DeletedCopy = { key: string; name: string; country: string; deletedAt: string; by: string; size: number };

type Office = { hostPdfToken?: () => Promise<string>; isClient?: boolean; license?: unknown };

async function desktopHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (typeof window === "undefined") return headers;
  const office = (window as Window & { sjmrOffice?: Office }).sjmrOffice;
  if (office?.hostPdfToken) {
    try {
      const token = String((await office.hostPdfToken()) || "");
      if (token) headers["x-sjmr-host-token"] = token;
    } catch {
      /* the main PC token is missing */
    }
  }
  try {
    const auth = await import("@/lib/local-auth");
    const net = auth.netSessionId();
    if (net) headers["x-sjmr-net-session"] = net;
  } catch {
    /* sign-in is not open yet */
  }
  try {
    const superSession = window.sessionStorage.getItem("sjmr.superadmin-session") || "";
    if (superSession) headers["x-sjmr-superadmin-session"] = superSession;
  } catch {
    /* the SuperAdmin session is not available */
  }
  return headers;
}

export async function companyRequest(path: string, body?: unknown): Promise<CompanyList> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    headers: await desktopHeaders(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as CompanyList & { ok?: boolean; error?: string };
  if (!res.ok || json.ok === false) throw new Error(json.error || "Could not change company");
  if (body !== undefined) resetBoundCompany();
  return json;
}

/** Sign-in screen "Create new company": shown only while every company on this PC is a demo company (the server checks it too). */
export function onlyDemoCompanies(list: { companies?: CompanyRow[] } | null | undefined): boolean {
  const rows = list?.companies || [];
  return rows.length > 0 && rows.every((row) => row.demo === true);
}

export async function listCompanies(): Promise<CompanyList> {
  return companyRequest("/__desktop/companies");
}

/** Who is signed in on other PCs and phones, for the question before a switch: "Rashid (office network)". */
export function otherUsers(list: CompanyList, leaveOut = ""): string[] {
  return (list.others || []).filter((item) => item.name && !(leaveOut && item.where === leaveOut)).map((item) => (item.where ? `${item.name} (${item.where})` : item.name));
}

export async function openCompanyOnServer(input: { id: string; username: string; password: string; pin?: string }) {
  return companyRequest("/__desktop/companies/open", input);
}

/** Fix 218: state of one company's books. ok / open (working now) / lock (only a leftover lock file) / damaged / missing / unknown (could not be tested). */
export async function forgetCompanySignIn(id: string) {
  return companyRequest("/__desktop/companies/forget", { id });
}

export async function abortNewCompany() {
  return companyRequest("/__desktop/companies/abort", {});
}

export async function registerNewCompany(name: string) {
  return companyRequest("/__desktop/companies/confirm", { name, restored: true });
}

/** The main PC browser fills the empty company, then the server registers it. */
export type NewCompanyProfile = {
  databaseEngine?: "pglite" | "native";
  name: string;
  trn?: string;
  address?: string;
  phone?: string;
  email?: string;
  fyStart?: string;
  country?: string;
  /** Packs with party states (India): GST state code and registered legal name of the company. */
  stateCode?: string;
  legalName?: string;
  /** Currency, symbol printed on invoices and invoice decimals chosen on the Companies screen (empty = the country's own). */
  currency?: string;
  currencySymbol?: string;
  invoiceDecimals?: string | number | null;
  /** Fix 639: General country: the company's own tax setup as JSON text (tax/packs/gen/profile.ts). */
  generalTax?: string;
  /** Optional pictures (image data URLs). Left empty = the neutral placeholders stay. */
  logoUrl?: string;
  stampUrl?: string;
  signatureUrl?: string;
};

async function saveNewCompanyProfile(profile: NewCompanyProfile) {
  const country = countryChoice(profile.country);
  if (!country) throw new Error("This country is not available in this version of the program.");
  const gst = PACK_META[country.regime]?.partyState === true;
  // Checked before anything is written: the tax number must be valid and agree with the state.
  const companyTax = checkCompanyTax(country.regime, { taxId: profile.trn, stateCode: profile.stateCode });
  if (!companyTax.ok) throw new Error(companyTax.error);
  const currencyChoice = checkCurrencyChoice(profile);
  if (!currencyChoice.ok) throw new Error(currencyChoice.error);
  const brand = checkBrandImages(profile);
  if (!brand.ok) throw new Error(brand.error);
  // Fix 639: a General company must come with its tax setup (tax on with a name and rate, or tax off); checked before anything is written.
  let general: GeneralTax | null = null;
  if (country.regime === "GEN") {
    let input: Record<string, unknown> = {};
    try {
      input = JSON.parse(String(profile.generalTax || "{}")) as Record<string, unknown>;
    } catch {
      input = {};
    }
    const checked = checkGeneralTax(input);
    if (!checked.ok) throw new Error(checked.error);
    general = checked.value;
  }
  const { lanSql } = await import("@/lib/lan-sql");
  const sql = lanSql() as Sql;
  const auth = await import("@/lib/ensure-auth");
  await auth.ensureAuthReady(sql, { regime: country.regime });
  await auth.applyNewCompanyDefaults(sql);
  await auth.ensureLocalAdmin(sql, { desktopMain: true });
  try {
    await sql.query("alter table settings add column if not exists fy_start text");
  } catch {
    /* the column may already exist */
  }
  await sql.query(
    "update settings set company_name = $1, vat_trn = $2, address = $3, phone = $4, email = $5, fy_start = $6 where id = 'company'",
    [
      profile.name,
      companyTax.taxId,
      profile.address || "",
      profile.phone || "",
      profile.email || "",
      profile.fyStart || "",
    ],
  );
  // Country, tax rules and currency precision are written once, only while they are still empty (the lock, see saveSettings).
  // Fix 639: a General company's books use the decimals of the currency it chose (for example 3 for KWD).
  const chosen = general && profile.currency ? currencyInfo(profile.currency) : null;
  await writeCountryOnce(sql, chosen ? { ...country, currency: chosen.code, currencyDecimals: chosen.decimals } : country);
  // Fix 643: a company outside the UAE and India starts with no currency mark (the person may pick one)
  await writeCurrencyChoice(sql, country.regime === "GEN" && !String(profile.currencySymbol || "").trim() ? { ...profile, currencySymbol: "none" } : profile);
  for (const [column, url] of Object.entries(brand.set)) await sql.query(`update settings set ${column} = $1 where id = 'company'`, [url]);
  if (general) {
    // General: its own tax setup and rate list; no places (no emirates or states), English print.
    const { writeGeneralSetup } = await import("@/lib/general-tax-setup");
    await writeGeneralSetup(sql, general, { creating: true });
    await sql.query("update settings set invoice_lang = 'en' where id = 'company'").catch(() => undefined);
  } else if (gst) {
    // India: state and legal name, the states as places of supply (this company's own list, not the open company's), the
    // company's state as the default place, and the place of supply shown on sales documents.
    await sql.query("update settings set state_code = $1, legal_name = $2, place_of_supply = true where id = 'company'", [companyTax.stateCode || null, (profile.legalName || "").trim() || null]);
    // The place of supply prints on a GST invoice: switch it on in the invoice print options.
    const printRows = await sql.query<{ invoice_print_opts: string | null }>("select invoice_print_opts from settings where id = 'company'").catch(() => []);
    let printOpts: Record<string, unknown>;
    try {
      printOpts = JSON.parse(String(printRows[0]?.invoice_print_opts || "{}")) as Record<string, unknown>;
    } catch {
      printOpts = {};
    }
    // An India company prints in English only (the bilingual Arabic default is for UAE companies).
    await sql.query("update settings set invoice_lang = 'en' where id = 'company'").catch(() => undefined);
    await sql.query("update settings set invoice_print_opts = $1 where id = 'company'", [JSON.stringify({ ...printOpts, showPlaceOfSupply: true })]).catch(() => undefined);
    const places = await import("@/lib/places-schema");
    await places.ensurePlaces(sql, country.regime);
    await places.defaultPlaceFromState(sql, companyTax.stateCode);
  } else {
    // UAE: the emirate in the address (if it names one) is the default place, so the first invoice is not refused.
    const places = await import("@/lib/places-schema");
    await places.ensurePlaces(sql, country.regime);
    await places.defaultPlaceFromAddress(sql, profile.address || "");
  }
}

type SetupCredentials = { adminPassword: string; hiSecPin: string };

export async function finishNewCompany(profile: NewCompanyProfile, credentials: SetupCredentials) {
  await saveNewCompanyProfile(profile);
  return companyRequest("/__desktop/companies/confirm", { name: profile.name, ...credentials });
}

export async function finishFirstCompany(profile: NewCompanyProfile, credentials: SetupCredentials) {
  // The server checks main-PC trust, licence write access and empty books before any seed is written.
  await companyRequest("/__desktop/first-company", { action: "start", profile });
  await saveNewCompanyProfile(profile);
  await companyRequest("/__desktop/first-company", { action: "finish", ...credentials });
}

/** Read/decrypt for the first-launch review. No books are opened or changed. */
export async function readFirstCompanyBackup(file: File, password: string) {
  const { decryptBooksJson } = await import("@/lib/db-manage");
  const plain = await decryptBooksJson(await file.text(), password);
  const books = JSON.parse(plain) as BooksFile;
  if (!books || !isKnownBackupApp(books.app) || !books.tables || Array.isArray(books.tables)) throw new Error("Choose an SJMR company backup file.");
  const settings = books.tables.settings;
  const row = Array.isArray(settings) ? settings.find(r => r?.id === "company") : null;
  const name = String(row?.company_name || "").trim();
  if (!name) throw new Error("The backup has no company details.");
  const detected = backupCountryOf(books), country = countryChoice(detected.code);
  if (!country || country.regime !== detected.regime) throw new Error("This backup's country is not supported by this SJMR version.");
  assertBackupCountry({ tables: books.tables }, detected);
  return { books, name, country, exportedAt: String(books.exportedAt || "") };
}

export async function restoreFirstCompanyBackup(books: BooksFile, opts?: { demo?: boolean; databaseEngine?: "pglite" | "native" }) {
  return companyRequest("/__desktop/first-company", { action: "restore", backup: books, ...(opts?.demo ? { demo: true } : {}), databaseEngine: opts?.databaseEngine });
}

/** Delete a company with all its data. The typed name must equal the company name. */
export async function deleteCompanyOnServer(input: { id: string; confirmName: string; keepCopy: boolean }) {
  return (await companyRequest("/__desktop/companies/delete", input)) as CompanyList & { keptCopy?: string; warning?: string; deletedName?: string };
}

/**
 * Creates a new company from a backup file: a pending company with the backup's country is made, the backup is restored into
 * it (same country check as every restore) and the company is registered under the chosen name. Any failure cancels the pending company.
 */
export async function createCompanyFromBackup(input: { file: File; password: string; name: string; country: string; sourceName: string; demo?: boolean }) {
  const chosen = countryChoice(input.country);
  if (!chosen) throw new Error("This backup's country is not available in this version of the program.");
  const name = input.name.trim();
  if (!name) throw new Error("Company name is required");
  const reviewed = await readFirstCompanyBackup(input.file, input.password);
  if (reviewed.country.code !== chosen.code) throw new Error("The backup country does not match the new company.");
  try { sessionStorage.setItem("sjmr.expect-company", "creating"); } catch { /* ignore */ }
  try {
    await companyRequest("/__desktop/companies/create-backup", { name, country: chosen.code, file: reviewed.books });
    try { sessionStorage.setItem("sjmr.company-changed", "1"); } catch { /* ignore */ }
  } finally {
    try { sessionStorage.removeItem("sjmr.expect-company"); } catch { /* ignore */ }
  }
}

/** Fix 179: creates a company from one of the bundled demo companies (same restore path as a backup file, country check included). */
export async function createCompanyFromDemo(demo: import("@/lib/demo-companies").DemoCompany) {
  const demos = await import("@/lib/demo-companies");
  const file = await demos.loadDemoFile(demo);
  let backup: unknown;
  try {
    backup = JSON.parse(await file.text());
  } catch {
    throw new Error("The demo company file could not be read. Reinstall the program or try again.");
  }
  // Fix 190: the main PC makes the company, loads the demo data into it and registers it in ONE step. The window only sends the file,
  // so a demo can never be restored into the company that is open, and a failure leaves the companies exactly as they were.
  try {
    sessionStorage.setItem("sjmr.expect-company", "creating");
  } catch {
    /* ignore */
  }
  try {
    await companyRequest("/__desktop/companies/create-demo", { country: demo.country, file: backup });
    try {
      sessionStorage.setItem("sjmr.company-changed", "1");
    } catch {
      /* ignore */
    }
  } finally {
    try {
      sessionStorage.removeItem("sjmr.expect-company");
    } catch {
      /* ignore */
    }
  }
  demos.noteDemoCreated(demo);
}

export type NativeProgress = { active: boolean; kind?: string; title?: string; startedAt?: number; fraction?: number | null; label?: string; last?: { kind: string; title: string; ok: boolean; error: string; endedAt: number } | null };
export async function nativeProgressRequest(): Promise<NativeProgress | null> {
  try {
    const res = await fetch("/__desktop/native-progress", { method: "POST", cache: "no-store", headers: await desktopHeaders(), body: "{}" });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as (NativeProgress & { ok?: boolean }) | null;
    return json && typeof json.active === "boolean" ? json : null;
  } catch { return null; }
}

/** About > Check this PC (advice only). */
export type PcCheckAnswer = { ok: boolean; level: "ok" | "note" | "warn" | "unknown"; summary: string; advice: { level: "ok" | "note" | "warn"; text: string }[]; facts?: Record<string, unknown> };
export async function pcCheckRequest(): Promise<PcCheckAnswer> {
  try {
    const res = await fetch("/__desktop/pc-check", { method: "POST", cache: "no-store", headers: await desktopHeaders(), body: "{}" });
    const json = (await res.json().catch(() => null)) as PcCheckAnswer | null;
    if (!json || typeof json.summary !== "string") return { ok: false, level: "unknown", summary: "The PC could not be checked.", advice: [] };
    return json;
  } catch {
    return { ok: false, level: "unknown", summary: "The PC could not be checked.", advice: [] };
  }
}
