/**
 * Seed of pack IN (India GST). The chart is the shared chart (the fixed codes the program posts to stay the same:
 * receivables 2000, payables 5000, inventory 3000, sales 10000, cost of goods 12000, round off 11046 ...) with
 *  - the UAE tax accounts (2010, 6014, 6015) replaced by the GST accounts,
 *  - UAE names (a named UAE bank, visa, trade licence, end of service) made neutral.
 * Accounting choices (P2): reverse charge uses the output accounts of the same component; the net GST payable account
 * is for the settlement journal only. Not offered to companies until the pack is registered (P3).
 */
import { COA, type CoaRow } from "../../../coa.ts";
import type { PackSeed, SeedTaxRate } from "../../seed.ts";
import { IN_META } from "./meta.ts";
import { GST_STATES, RETIRED_STATE_CODES } from "./states.ts";

const DROP = new Set(["2010", "6014", "6015"]);
const RENAME: Record<string, string> = {
  "1001": "Bank Account-1",
  "1006": "Bank Account-2",
  "6004": "Gratuity Payable",
  "11004": "Leave Salary",
  "11012": "Fees and Licences",
  "11021": "Travel Expenses",
  "11026": "Vehicle Registration & Renewal",
  "11028": "Licence & Government Fees",
};

const GST_ACCOUNTS: CoaRow[] = [
  { code: "2010", name: "Input CGST", type: "ASSET", isSystem: true },
  { code: "2011", name: "Input SGST", type: "ASSET", isSystem: true },
  { code: "2012", name: "Input UTGST", type: "ASSET", isSystem: true },
  { code: "2013", name: "Input IGST", type: "ASSET", isSystem: true },
  { code: "6014", name: "Output CGST", type: "LIABILITY", isSystem: true },
  { code: "6015", name: "GST Payable (net)", type: "LIABILITY" },
  { code: "6016", name: "Output SGST", type: "LIABILITY", isSystem: true },
  { code: "6017", name: "Output UTGST", type: "LIABILITY", isSystem: true },
  { code: "6018", name: "Output IGST", type: "LIABILITY", isSystem: true },
];

const byCode = (a: CoaRow, b: CoaRow) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);

/** The shared chart in the order of the UAE chart, with the GST accounts in their code order among the others. */
export function indiaChart(): CoaRow[] {
  const base = COA.filter((row) => !DROP.has(row.code)).map((row) => (RENAME[row.code] ? { ...row, name: RENAME[row.code] } : row));
  return [...base, ...GST_ACCOUNTS].sort(byCode);
}

const rate = (id: string, name: string, pct: number, isDefault = false, isActive = true): SeedTaxRate => ({ id, name, rate: pct, isDefault, isActive });

export const IN_SEED: PackSeed = {
  regime: IN_META.id,
  currency: IN_META.currency,
  chart: indiaChart(),
  reportGroups: {
    "2010": "asset.current.tax",
    "2011": "asset.current.tax",
    "2012": "asset.current.tax",
    "2013": "asset.current.tax",
    "6014": "liability.current.tax",
    "6015": "liability.current.tax",
    "6016": "liability.current.tax",
    "6017": "liability.current.tax",
    "6018": "liability.current.tax",
  },
  renames: [],
  added: [],
  descriptions: {
    "6014": "Output CGST on sales. This is not the net GST payable.",
    "6016": "Output SGST on sales. This is not the net GST payable.",
    "6017": "Output UTGST on sales (union territory without a legislature).",
    "6018": "Output IGST on sales between states.",
    "6015": "Net GST payable after a settlement journal. Sales invoices do not post here.",
  },
  // "Exempt / Nil rated" keeps the word Exempt so the program reads it as exempt; any other 0% is read as zero-rated.
  taxRates: [
    rate("tax-gst18", "GST@18%", 18, true),
    rate("tax-gst5", "GST@5%", 5),
    rate("tax-gst40", "GST@40%", 40),
    rate("tax-gst3", "GST@3%", 3),
    rate("tax-gst025", "GST@0.25%", 0.25),
    rate("tax-exempt", "Exempt / Nil rated", 0),
    rate("tax-zero", "Zero rated (export / SEZ)", 0),
    rate("tax-gst12", "GST@12% (until 21 Sep 2025)", 12, false, false),
    rate("tax-gst28", "GST@28% (until 21 Sep 2025)", 28, false, false),
  ],
  // Place of supply = the GST state. Id and code follow the GST state code, so a GSTIN finds its state without a lookup
  // table. 25 (Daman and Diu, merged into 26) and 28 (Andhra Pradesh before the 2014 split) stay only to read old GSTINs.
  places: GST_STATES.map((s, i) => ({ id: `place-in-${s.code}`, name: s.name, code: s.code, sort: i + 1, active: !RETIRED_STATE_CODES.includes(s.code) })),
  defaultRatePct: IN_META.standardRatePct,
};
