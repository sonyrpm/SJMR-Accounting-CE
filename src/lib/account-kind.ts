export type AccountKind = "bank" | "cash" | "loan-payable" | "loan-receivable" | "fixed-asset" | "accum-dep" | "heading" | "";

const KNOWN: Record<string, { type: string; kind: Exclude<AccountKind, ""> }> = {
  "1000": { type: "ASSET", kind: "heading" },
  "1001": { type: "ASSET", kind: "bank" },
  "1002": { type: "ASSET", kind: "cash" },
  "1003": { type: "ASSET", kind: "cash" },
  "1004": { type: "ASSET", kind: "cash" },
  "1006": { type: "ASSET", kind: "bank" },
  "4000": { type: "ASSET", kind: "heading" },
  "4001": { type: "ASSET", kind: "fixed-asset" },
  "4002": { type: "ASSET", kind: "fixed-asset" },
  "4003": { type: "ASSET", kind: "fixed-asset" },
  "4004": { type: "ASSET", kind: "accum-dep" },
  "7000": { type: "LIABILITY", kind: "loan-payable" },
};

const RANGES: Record<string, { start: number; end: number; reserved: string[] }> = {
  bank: { start: 1008, end: 1099, reserved: ["1000", "1001", "1002", "1003", "1004", "1005", "1006", "1007"] },
  cash: { start: 1008, end: 1099, reserved: ["1000", "1001", "1002", "1003", "1004", "1005", "1006", "1007"] },
  "fixed-asset": { start: 4005, end: 4098, reserved: ["4000", "4001", "4002", "4003", "4004"] },
  "accum-dep": { start: 4100, end: 4499, reserved: ["4004"] },
  "loan-payable": { start: 7001, end: 7099, reserved: ["7000"] },
  "loan-receivable": { start: 2100, end: 2199, reserved: [] },
};

export function knownAccountKind(code: string, type: string): AccountKind {
  const row = KNOWN[String(code || "").trim()];
  if (!row || row.type !== String(type || "").trim()) return "";
  return row.kind;
}

export function typeForKind(kind: string): string {
  if (kind === "loan-payable") return "LIABILITY";
  if (kind === "bank" || kind === "cash" || kind === "fixed-asset" || kind === "accum-dep" || kind === "heading" || kind === "loan-receivable") return "ASSET";
  return "";
}

export function reportGroupForKind(kind: string): string {
  if (kind === "bank" || kind === "cash") return "asset.current.cash";
  if (kind === "fixed-asset" || kind === "accum-dep") return "asset.fixed";
  if (kind === "loan-payable") return "liability.long";
  if (kind === "loan-receivable") return "asset.other";
  return "";
}

export function nextAccountCode(kind: string, used: Iterable<string>): string {
  const range = RANGES[kind];
  if (!range) return "";
  const reserved = new Set(range.reserved);
  const taken = new Set<string>();
  let max = range.start - 1;
  let found = false;
  for (const raw of used) {
    const code = String(raw || "").trim();
    if (!code) continue;
    taken.add(code);
    if (reserved.has(code) || !/^\d+$/.test(code)) continue;
    const n = Number(code);
    if (n < range.start || n > range.end) continue;
    found = true;
    if (n > max) max = n;
  }
  let n = found ? max + 1 : range.start;
  while (n <= range.end) {
    const code = String(n);
    if (!taken.has(code) && !reserved.has(code)) return code;
    n += 1;
  }
  return "";
}

export function accountCodeAllowed(kind: string, code: string, used: Iterable<string>): boolean {
  const range = RANGES[kind];
  const clean = String(code || "").trim();
  if (!range || !/^\d+$/.test(clean)) return false;
  const n = Number(clean);
  if (n < range.start || n > range.end || range.reserved.includes(clean)) return false;
  return ![...used].includes(clean);
}

export function normAccountLabel(value: string): string {
  return String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

export function maskAccountNo(value: string): string {
  const clean = String(value || "").replace(/\s+/g, "");
  if (clean.length <= 4) return clean;
  return `${"*".repeat(Math.min(8, clean.length - 4))}${clean.slice(-4)}`;
}

export function matchMoneyAccount(
  label: string,
  accounts: Array<{ code: string; name: string; kind: string; active: boolean }>,
  want: "cash" | "bank",
): { code: string } | { error: string } {
  const key = normAccountLabel(label);
  if (!key) return { error: `Choose a ${want} account.` };
  const pool = accounts.filter((row) => row.active && row.kind === want);
  const byCode = pool.filter((row) => normAccountLabel(row.code) === key);
  if (byCode.length === 1) return { code: byCode[0].code };
  const byName = pool.filter((row) => normAccountLabel(row.name) === key);
  if (byName.length === 1) return { code: byName[0].code };
  if (byName.length > 1) return { error: `${label.trim()} matches more than one ${want} account. Choose the account code.` };
  return { error: `${label.trim() || "That choice"} is not an active ${want} account.` };
}
