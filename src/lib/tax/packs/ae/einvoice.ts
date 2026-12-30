/**
 * UAE e-invoicing (PINT AE through accredited service providers) is mandatory from 2027 (dates to be confirmed
 * officially). This stub keeps the place for it: it is never applicable and builds nothing.
 */
import type { EInvoiceAdapter } from "../../types.ts";

export const AE_EINVOICE_STUB: EInvoiceAdapter = {
  id: "ae-peppol-pint",
  name: "UAE e-invoice (PINT AE) - not available yet",
  applicable: () => false,
  build: () => {
    throw new Error("UAE e-invoicing is not available in this version.");
  },
};
