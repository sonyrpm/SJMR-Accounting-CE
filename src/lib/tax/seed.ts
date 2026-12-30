/**
 * What a new company of a country starts with (Phase 1, P2): its chart of accounts, the report group of its tax
 * accounts, the tax rate list and the default rate. One seed per pack; the UAE seed is the data the program always used.
 */
import type { CoaRow } from "../coa.ts";
import { normalizeRegime } from "./meta.ts";
import { AE_SEED } from "./packs/ae/seed.ts";
import { IN_SEED } from "./packs/in/seed.ts";
import { GEN_SEED } from "./packs/gen/seed.ts";

export type SeedTaxRate = { id: string; name: string; rate: number; isDefault: boolean; isActive: boolean };

export type SeedAddedAccount = { name: string; type: string; group: string; preferred: string[] };

export type SeedPlace = { id: string; name: string; code: string; sort: number; active?: boolean };

export type PackSeed = {
  regime: string;
  currency: string;
  /** The whole chart of accounts of a new company. */
  chart: CoaRow[];
  /** Report group of the pack's own tax accounts (code to group), used when an account has none yet. */
  reportGroups: Record<string, string>;
  /** Names that were given to a shared code in older books: renamed only while the old name is still there. */
  renames: Array<{ code: string; from: string; to: string }>;
  /** Accounts added to books that do not have them yet (name, type, group, codes in order of preference). */
  added: SeedAddedAccount[];
  /** Account descriptions set while the description is empty. */
  descriptions: Record<string, string>;
  taxRates: SeedTaxRate[];
  /** Places of supply a new company starts with: emirates in the UAE, states and union territories in India. */
  places: SeedPlace[];
  /** The company's default tax rate in percent (settings.vat_rate). */
  defaultRatePct: number;
};

export const PACK_SEEDS: Record<string, PackSeed> = { AE: AE_SEED, IN: IN_SEED, GEN: GEN_SEED };

/** The seed of a regime (empty = the default regime), or null when this version has none. */
export function packSeed(regime: unknown): PackSeed | null {
  return PACK_SEEDS[normalizeRegime(regime)] ?? null;
}
