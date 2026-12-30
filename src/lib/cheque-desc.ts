export function isChequeMethod(method?: string | null) {
  return /^(cheque|pdc)$/i.test(String(method || "").trim());
}

export function requireChequeDetails(method: string, chequeNo: string, chequeDate: string) {
  if (!isChequeMethod(method)) return "";
  if (!String(chequeNo || "").trim() || !String(chequeDate || "").trim()) {
    return "Enter Cheque Number and Cheque Date.";
  }
  return "";
}

export function appendChequeToDescription(base: string, chequeNo: string, chequeDate: string) {
  const d = String(base || "").trim();
  const no = String(chequeNo || "").trim();
  const dt = String(chequeDate || "").trim();
  if (!no && !dt) return d;
  if (/- Chq/i.test(d)) return d;
  return `${d} - Chq${no || "-"} - ${dt}`.replace(/\s+/g, " ").trim();
}

export function cohRowDescription(partyName: string, voucherNo: string, chequeNo: string, chequeDate: string) {
  const party = String(partyName || "").trim();
  const voucher = String(voucherNo || "").trim();
  const no = String(chequeNo || "").trim();
  const dt = String(chequeDate || "").trim();
  if (!no && !dt) return `${party}-${voucher}`;
  return `${party}-${voucher}-Chq${no || "-"}-${dt}`;
}

/** Cash-sheet column B for a receipt: Customer:RV-82(INV-1, INV-2). No parentheses when nothing is allocated. */
export function cohReceiptDescription(partyName: string, voucherNo: string, invoiceNos: string[]) {
  const party = String(partyName || "").trim();
  const voucher = String(voucherNo || "").trim();
  const seen = new Set<string>();
  const docs: string[] = [];
  for (const raw of invoiceNos || []) {
    const no = String(raw || "").trim();
    if (!no || seen.has(no)) continue;
    seen.add(no);
    docs.push(no);
  }
  const head = `${party}:${voucher}`;
  return docs.length ? `${head}(${docs.join(", ")})` : head;
}

export function isPdcCashAccount(cashAccount: string) {
  return /pdc/i.test(String(cashAccount || ""));
}
