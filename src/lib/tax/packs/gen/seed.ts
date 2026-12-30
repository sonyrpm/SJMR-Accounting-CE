/**
 * Seed of pack GEN (General, any country), Fix 639: the shared chart with the UAE names made neutral (like India) and the three tax
 * accounts named for any tax. No tax rates and no places: the company's own rates are written from its setup when it is created
 * (companies.ts), so a company with no tax has an empty rate list.
 */
import { COA } from "../../../coa.ts";
import type { PackSeed } from "../../seed.ts";
import { GEN_META } from "./meta.ts";

const RENAME: Record<string, string> = {
  "1001": "Bank Account-1",
  "1006": "Bank Account-2",
  "2010": "Input tax (recoverable)",
  "6004": "Gratuity Payable",
  "6014": "Output tax",
  "6015": "Tax payable (net)",
  "11004": "Leave Salary",
  "11012": "Fees and Licences",
  "11021": "Travel Expenses",
  "11026": "Vehicle Registration & Renewal",
  "11028": "Licence & Government Fees",
};

export const GEN_SEED: PackSeed = {
  regime: GEN_META.id,
  currency: GEN_META.currency,
  chart: COA.map((row) => (RENAME[row.code] ? { ...row, name: RENAME[row.code] } : row)),
  reportGroups: { "2010": "asset.current.tax", "6014": "liability.current.tax", "6015": "liability.current.tax" },
  renames: [],
  added: [],
  descriptions: {
    "6014": "Output tax on sales. This is not the net tax payable.",
    "6015": "Net tax payable after a settlement journal. Sales invoices do not post here.",
  },
  taxRates: [],
  places: [],
  defaultRatePct: 0,
};
