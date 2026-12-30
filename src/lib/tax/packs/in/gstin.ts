import { gstState } from "./states.ts";

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** The check character of the first 14 characters of a GSTIN (base 36, alternate weights 1 and 2). */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const value = CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(value / 36) + (value % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36];
}

export type GstinParts = { gstin: string; stateCode: string; pan: string };

/** The parts of a valid GSTIN, or a reason it is not valid. Nothing is looked up online. */
export function parseGstin(raw: unknown): { ok: true; value: GstinParts } | { ok: false; error: string } {
  const gstin = String(raw ?? "").replace(/\s+/g, "").toUpperCase();
  if (gstin.length !== 15) return { ok: false, error: "A GSTIN has 15 characters." };
  if (!SHAPE.test(gstin)) return { ok: false, error: "This is not in the GSTIN format (2 digits, PAN, entity number, Z, check character)." };
  if (!gstState(gstin.slice(0, 2)) || gstin.startsWith("96")) return { ok: false, error: `State code ${gstin.slice(0, 2)} is not a GST state code.` };
  if (gstinCheckChar(gstin) !== gstin[14]) return { ok: false, error: "The GSTIN check character is wrong. Check the number." };
  return { ok: true, value: { gstin, stateCode: gstin.slice(0, 2), pan: gstin.slice(2, 12) } };
}
