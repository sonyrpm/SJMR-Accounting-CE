/**
 * Fix 179: the two demo companies that ship with the program (public/demo/*.json, ordinary SJMR backups made with the real program).
 * A new installation, or the Companies screen, can create a company from one of them to try SJMR with data.
 * Every demo has 5 customers, 5 vendors, 7 items, 2 employees, 3 users and sample documents of every kind.
 */
import type { CompanyRow } from "@/lib/companies";

export type DemoUser = { username: string; password: string; role: string; about: string };
export type DemoCompany = {
  id: "uae" | "india" | "kerala" | "general";
  country: "AE" | "IN" | "GEN";
  /** The company name inside the file; the server checks it, so it cannot be changed. */
  name: string;
  title: string;
  /** Fix 363: the short name of the compact picker list, and a one-line note under it. */
  listName: string;
  listNote: string;
  /** Short facts shown as chips when the demo is picked. */
  chips: string[];
  taxName: string;
  file: string;
  has: string[];
  users: DemoUser[];
};

const USERS: DemoUser[] = [
  { username: "admin", password: "admin", role: "ADMIN", about: "Everything, including users and settings" },
  { username: "accountant", password: "accountant", role: "ACCOUNTANT", about: "Accounts and reports" },
  { username: "sales", password: "sales", role: "SALES", about: "Quotations, invoices, receipts and customers" },
];

export const DEMO_COMPANIES: DemoCompany[] = [
  {
    id: "uae",
    country: "AE",
    name: "SJMR Demo UAE LLC",
    title: "UAE demo company",
    listName: "UAE demo",
    listNote: "VAT 5% · AED",
    chips: ["5 customers", "5 vendors", "7 items", "Invoices, receipts, bills", "Credit and debit note", "Salary run"],
    taxName: "VAT 5%, AED",
    file: "/demo/sjmr-demo-uae.json",
    has: ["5 customers and 5 vendors", "7 items with stock", "Quotations, proformas, tax invoices, receipts", "Purchase orders, bills, payments", "Credit note, debit note, POS sale", "Cheque, journal, stock adjustment", "2 employees and a salary run"],
    users: USERS,
  },
  {
    id: "india",
    country: "IN",
    name: "SJMR Demo India Pvt Ltd",
    title: "India demo company (Maharashtra)",
    listName: "India demo · Maharashtra",
    listNote: "GST · INR",
    chips: ["5 customers", "5 vendors", "7 items with HSN / SAC", "9 tax invoices", "Credit and debit note", "Salary run"],
    taxName: "GST (CGST, SGST, IGST), INR",
    file: "/demo/sjmr-demo-india.json",
    has: ["5 customers and 5 vendors in different states", "7 items with HSN / SAC codes", "Quotations, proformas, tax invoices, receipts", "Purchase orders, bills, payments", "Credit note, debit note, POS sale", "Cheque, journal, stock adjustment", "2 employees and a salary run"],
    users: USERS,
  },
  {
    id: "kerala",
    country: "IN",
    name: "SJMR Demo Kerala Pvt Ltd",
    title: "India demo company (Kerala, e-invoice ready)",
    listName: "India demo · Kerala",
    listNote: "GST + e-invoice ready · INR",
    chips: ["5 customers", "5 vendors", "7 items with HSN / SAC", "12 tax invoices", "Receipts, bills, payments", "Credit and debit note", "Ship-to, vehicle and e-way bill details"],
    taxName: "GST (CGST + SGST inside Kerala, IGST for other states), INR",
    file: "/demo/sjmr-demo-india-kerala.json",
    has: ["Kerala trading company (rubber, spices, cashew) with a valid GSTIN", "5 customers and 5 vendors in Kerala, Karnataka, Tamil Nadu and Maharashtra, all with valid GSTINs", "7 items with HSN / SAC codes (5 goods in kg, 2 services)", "12 tax invoices, every one passes the e-invoice check (the portal JSON can be made, and it can be sent to the WhiteBooks sandbox)", "Ship-to, vehicle and e-way bill details on goods invoices", "Purchase bills with stock, receipts, vendor payments", "A credit note and a debit note with returned goods"],
    users: USERS,
  },
  {
    // Fix 641: a General (any country) company with its own tax setup
    id: "general",
    country: "GEN",
    name: "SJMR Demo General Ltd",
    title: "General demo company (no country, no tax)",
    listName: "General demo · no tax",
    listNote: "No country · no tax · no currency mark",
    chips: ["4 customers", "3 vendors", "5 items", "7 invoices", "Credit and debit note", "No tax"],
    taxName: "No tax",
    file: "/demo/sjmr-demo-general.json",
    has: ["Trading company with country None (General country)", "No tax on any document; tax can be switched on later in Settings", "No currency mark on prints", "4 customers and 3 vendors", "5 items (4 goods with stock, 1 service)", "7 invoices (one cash sale), receipts, bills and vendor payments", "A credit note and a debit note with returned goods", "The Classic General invoice layout"],
    users: USERS,
  },
];

/** Shown with every demo: the Hi-Sec PIN is the standard one of a new company. */
export const DEMO_PIN = "1234";

export function demoByCountry(code: string): DemoCompany | undefined {
  return DEMO_COMPANIES.find((d) => d.country === code);
}

/** True when the company list already holds this demo. */
export function demoCreated(rows: CompanyRow[], demo: DemoCompany): boolean {
  // Fix 363: one of each demo (India has two): the company list holds the demo by its name
  return rows.some((row) => row.demo === true && (row.country || "AE") === demo.country && String(row.name || "").trim() === demo.name);
}

/** The bundled backup as a file, ready for the same restore path as any other backup. */
export async function loadDemoFile(demo: DemoCompany): Promise<File> {
  const res = await fetch(demo.file, { cache: "no-store" });
  if (!res.ok) throw new Error("The demo company file could not be loaded. Reinstall the program or try again.");
  const text = await res.text();
  return new File([text], `${demo.id}-demo.json`, { type: "application/json" });
}

/** Remembered for the sign-in page that opens after a demo company was created. */
export const DEMO_HINT_KEY = "sjmr.demo-hint";

export function noteDemoCreated(demo: DemoCompany) {
  try {
    sessionStorage.setItem(DEMO_HINT_KEY, demo.id);
  } catch {
    /* the hint is only a convenience */
  }
}

export function readDemoHint(): DemoCompany | null {
  try {
    const id = sessionStorage.getItem(DEMO_HINT_KEY);
    return DEMO_COMPANIES.find((d) => d.id === id) ?? null;
  } catch {
    return null;
  }
}

export function clearDemoHint() {
  try {
    sessionStorage.removeItem(DEMO_HINT_KEY);
  } catch {
    /* ignore */
  }
}
