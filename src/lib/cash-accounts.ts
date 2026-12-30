export function cashAccountChoices(raw: string | null | undefined): string[] {
  return String(raw || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

const CASH_ALIAS = /petty|adcb|unb|wio|\bpdc\b|pdcr/i;

export function cashTokenKnown(token: string, accounts?: { code?: string; name?: string }[]): boolean {
  const name = token.trim().toLowerCase();
  if (!name) return false;
  if (CASH_ALIAS.test(name)) return true;
  return (accounts || []).some((row) => {
    const code = String(row.code || "").trim().toLowerCase();
    const label = String(row.name || "").trim().toLowerCase();
    return code === name || label === name;
  });
}

export function cohSettingsError(input: {
  cash_accounts?: unknown;
  coh_xlsx_path?: unknown;
  coh_cash_sheet?: unknown;
  coh_pdc_sheet?: unknown;
  pdc_alert_days?: unknown;
  coh_target_type?: unknown;
  coh_cash_table?: unknown;
  coh_pdc_table?: unknown;
}, accounts?: { code?: string; name?: string }[]): string {
  if (input.coh_target_type != null && !["worksheet", "table"].includes(String(input.coh_target_type))) return "Choose Excel Table or Normal Worksheet.";
  for (const value of [input.coh_cash_table, input.coh_pdc_table]) {
    if (value != null && String(value).trim() && (!/^[a-zA-Z_\\][a-zA-Z0-9_.\\]{0,254}$/.test(String(value).trim()) || /^[A-Za-z]{1,3}[1-9][0-9]*$/.test(String(value).trim()) || /^[Rr][0-9]+[Cc][0-9]+$/.test(String(value).trim()))) return "Enter the Excel table name, without spaces or a cell address.";
  }
  const cashRaw = String(input.cash_accounts ?? "");
  const path = String(input.coh_xlsx_path ?? "").trim();
  const cashSheet = String(input.coh_cash_sheet ?? "").trim();
  const pdcSheet = String(input.coh_pdc_sheet ?? "").trim();
  const days = input.pdc_alert_days;
  const tokens = cashRaw.split(",").map((part) => part.trim());
  if (cashRaw.includes(",") && tokens.some((part) => !part)) return "Cash accounts cannot include a blank name.";
  const names = tokens.filter(Boolean);
  const folded = names.map((name) => name.toLowerCase());
  if (new Set(folded).size !== folded.length) return "Cash account names are duplicated.";
  const configuring = Boolean(path || cashSheet || pdcSheet);
  if (configuring) {
    if (!path) return "Enter the COH Excel file path.";
    if (!/\.xlsx$/i.test(path) || /[<>"|?*]/.test(path)) return "COH Excel file must be a local .xlsx path.";
    if (!cashSheet) return "Enter the COH Cash & Bank sheet name.";
    if (!pdcSheet) return "Enter the COH PDC sheet name.";
    const unknown = names.filter((name) => !cashTokenKnown(name, accounts));
    if (unknown.length) return `Unknown cash account: ${unknown[0]}. Use an account name or code from the chart.`;
  }
  if (days !== "" && days != null) {
    const text = String(days).trim();
    if (text && !/^\d+$/.test(text)) return "PDC due-soon days must be a whole number from 0 up.";
    const n = Number(days);
    if (!Number.isInteger(n) || n < 0 || n > 366) return "PDC due-soon days must be a whole number from 0 up.";
  }
  return "";
}

export const CASH_ACCOUNT_HINT = "Enter account names separated by commas, e.g. Cash Account-1, Cash Account-2";
export const COH_FILE_HINT = "Full path to the Excel workbook, e.g. D:\\SJMR BOOKS\\CompanyName\\COH.xlsx";
export const COH_SHEET_HINT = "Exact sheet name inside the Excel file (case-sensitive)";
export const PDC_DAYS_HINT = "Enter a non-negative whole number of days";
