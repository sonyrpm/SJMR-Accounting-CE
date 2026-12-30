// Community Edition: bill scanning (Azure Document Intelligence) is part of the paid edition.
const OFF = "Bill scanning is part of the paid edition.";
export const AZURE_API_VERSION = "";
export const FREE_PAGES = 0;
export const MAX_SCAN_BYTES = 0;
export function billScanningLicencePath() { return ""; }
export function readBillScanningOn() { return false; }
export function azureEndpoint() { throw new Error(OFF); }
export function invoiceText() { return ""; }
export async function scanFile() { throw new Error(OFF); }
export function createBillScanner() {
  const state = () => ({
    azureQuota: { configured: false, error: "", stale: false },
    allowed: false, enabled: false, configured: false, endpoint: "", monthUsed: 0, monthLimit: 0, dayUsed: 0,
  });
  return {
    state,
    refreshQuota: async () => state(),
    configure() { throw new Error(OFF); },
    async scan() { throw new Error(OFF); },
  };
}
