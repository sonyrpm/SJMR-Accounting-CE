import { packFeatures } from "@/lib/tax/party-tax";

/** The open company's tax number label for printed headers: TRN for the UAE, GSTIN for India. */
export function taxIdLabel(): string {
  try {
    return packFeatures("").taxIdLabel || "TRN";
  } catch {
    return "TRN";
  }
}
