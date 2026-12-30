/**
 * Seed of pack AE: exactly the data the program has always used for a new UAE company (the shared chart, the three seeded
 * tax rates, the renames and added accounts of chart-setup). Nothing here is new.
 */
import { COA } from "../../../coa.ts";
import { UAE_PLACES } from "../../../places.ts";
import { ADDED_ACCOUNTS, CONDITIONAL_RENAMES } from "../../../chart-setup.ts";
import type { PackSeed } from "../../seed.ts";
import { AE_META } from "./meta.ts";

export const AE_SEED: PackSeed = {
  regime: AE_META.id,
  currency: AE_META.currency,
  chart: COA,
  reportGroups: {},
  renames: CONDITIONAL_RENAMES,
  added: ADDED_ACCOUNTS,
  descriptions: {
    "6014": "Sales output VAT. This is not the net amount due to the Federal Tax Authority.",
    "6015": "Net VAT payable after a settlement journal. Sales invoices do not post here.",
  },
  taxRates: [
    { id: "tax-vat5", name: "VAT@5%", rate: 5, isDefault: true, isActive: true },
    { id: "tax-exempt", name: "Exempt", rate: 0, isDefault: false, isActive: true },
    { id: "tax-zero", name: "VAT 0%", rate: 0, isDefault: false, isActive: true },
  ],
  places: UAE_PLACES.map((p) => ({ id: p.id, name: p.name, code: p.code, sort: p.sort })),
  defaultRatePct: AE_META.standardRatePct,
};
