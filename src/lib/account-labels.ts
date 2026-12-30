function normLabel(value: string) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Accounts of the starting chart that got a new name: only a row that still carries the old name is renamed, a name the company chose stays.
 * No account has been renamed in this edition yet; add a row here when one is.
 */
export type AccountRename = { code: string; next: string; previous: string[] };
export const SEEDED_ACCOUNT_RENAMES: AccountRename[] = [];

export function seededAccountRename(code: string, currentName: string, renames: AccountRename[] = SEEDED_ACCOUNT_RENAMES): string {
  const row = renames.find((item) => item.code === String(code || "").trim());
  if (!row) return "";
  const now = normLabel(currentName);
  if (!now || now === normLabel(row.next)) return "";
  return row.previous.some((old) => normLabel(old) === now) ? row.next : "";
}
