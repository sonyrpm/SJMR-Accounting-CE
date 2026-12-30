/**
 * Pack IN (India GST). The calculation is computeGst (gst.ts); the facts come from meta.ts.
 * Registered with the tax engine in P5: documents of an India company are worked out per line and per component
 * (CGST, SGST / UTGST, IGST) and posted to the component accounts.
 */
import { computeGst, GST_PACK_VERSION } from "./gst.ts";
import { IN_META } from "./meta.ts";
import type { RegimePack } from "../../types.ts";

export const IN_PACK: RegimePack = {
  id: IN_META.id,
  version: GST_PACK_VERSION,
  name: IN_META.name,
  accounts: IN_META.accounts,
  standardRatePct: IN_META.standardRatePct,
  computeDocument: computeGst,
};
