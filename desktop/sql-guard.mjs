import fs from "node:fs";
import path from "node:path";

/**
 * Fix 53 — interim guard for SQL sent by staff logins to /__desktop/sql.
 * The main PC (host token) and SuperAdmin are not limited here.
 * 1. Only normal data statements and additive schema statements are accepted.
 * 2. Posted journals cannot be deleted or have their amounts, voucher or date changed (Admin excepted).
 * 3. Sales cannot write payroll / employee tables.
 * 4. A company's country, tax rules and currency precision are written once (the one statement below, only while empty).
 * 5. (Fix 93) The audit trail is append-only for staff; the Developer's module switches, Excel export access, Hi-Sec PIN and
 *    tax engine mode are not written by staff SQL (the Settings screen never sends them).
 * 6. (Fix 111) A customer's or supplier's stored balance is only moved by an amount ("balance = balance + x"), never set to a figure;
 *    only an administrator removes every row of an accounting table. Safety nets for accidents: a hand-written statement that moves
 *    a balance by an amount, or deletes with a real WHERE, still passes (closing that needs server-owned commands).
 * The text check is microseconds per statement; it never queries the books.
 */

export const SQL_GUARD_ERROR = "Not allowed. This change can only be made from the main PC or by an administrator. The books were not changed.";

const YEAR_END_TABLES = ["year_end_config", "year_end_guard", "year_end_periods", "year_end_runs", "year_end_legacy"];
const PAYROLL_TABLES = [
  "employees",
  "employee_advances",
  "employee_payments",
  "employee_timesheets",
  "payroll_runs",
  "payroll_run_lines",
  "advance_recoveries",
  "company_holidays",
];

/**
 * Text used for checks: no comments, no string or dollar-quoted literals, no identifier quotes or public. prefix.
 * One left-to-right pass, so whichever token opens first closes first: a "--" or "$$" inside a string
 * can never hide the SQL that follows it (Fix 59).
 */
const SHAPE_TOKENS = /\b[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|\$([A-Za-z_]*)\$[\s\S]*?\$\1\$|"((?:[^"]|"")*)"|--[^\n]*|\/\*[\s\S]*?\*\//g;

export function sqlShape(text) {
  return String(text || "")
    .replace(SHAPE_TOKENS, (tok, _tag, ident) => {
      if (ident !== undefined) return ident.replace(/""/g, '"');
      if (tok.startsWith("--") || tok.startsWith("/*")) return " ";
      return " '' ";
    })
    .replace(/\bpublic\./gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** "column = value" text of every assignment in each "update <table> ... set <list>" (SET list only, not WHERE). */
function updateAssignments(shape, table) {
  const out = [];
  const re = new RegExp(`\\bupdate (?:only )?${table}\\b`, "g");
  let m;
  while ((m = re.exec(shape))) {
    const at = shape.indexOf(" set ", m.index);
    if (at < 0) continue;
    let depth = 0;
    let part = "";
    for (let i = at + 5; i < shape.length; i += 1) {
      const ch = shape[i];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      if (depth <= 0 && (ch === ";" || /^ (where|from|returning) /.test(shape.slice(i, i + 11)))) break;
      if (depth === 0 && ch === ",") {
        out.push(part);
        part = "";
        continue;
      }
      part += ch;
    }
    out.push(part);
  }
  return out;
}

/** Column names assigned by every "update <table> ... set <list>" in the statement (SET list only, not WHERE). */
function updateTargets(shape, table) {
  // target = text left of the first top-level "=" of each assignment
  return updateAssignments(shape, table).map((a) => a.split("=")[0]).join(" , ");
}

function assigns(targets, columns) {
  return new RegExp(`(^|[\\s,(])(${columns})(?=[\\s,)]|$)`).test(targets);
}

function firstWords(shape) {
  return shape.replace(/^\(+\s*/, "");
}

const ALLOWED_STATEMENTS = [
  /^(select|with|insert|update|delete|values|table|show)\b/,
  /^(begin|start transaction|commit|end|rollback|savepoint|release)\b/,
  /^set constraints\b/,
  /^lock table [a-z_][a-z0-9_]* in [a-z ]+ mode$/,
  /^create (unique )?index if not exists\b/,
  /^create table if not exists\b/,
  /^alter table [a-z_][a-z0-9_]* add column if not exists\b/,
  /^drop index if exists [a-z_][a-z0-9_]*$/,
];

/**
 * The only statement that may set country_code / tax_regime / currency_decimals for a staff login: it matches a company
 * whose country is still empty. Repeated in the app's writeCountryOnce (tax profile.ts); a test keeps the two equal.
 */
export const COUNTRY_ONCE_SQL =
  "update settings set country_code = $1, tax_regime = $2, currency = $3, currency_decimals = $4 where id = 'company' and country_code = '' returning country_code";

function isCountryOnce(text) {
  return String(text || "").replace(/\s+/g, " ").trim().replace(/;$/, "").toLowerCase() === COUNTRY_ONCE_SQL;
}

/**
 * Settings columns only the Developer (SuperAdmin or the main PC) changes. The Settings screen never sends these four
 * (settings.tsx removes the two flag maps; the PIN and tax engine mode have their own Developer screens). hide_delete_buttons,
 * tally_admin_enabled and wa_user_enabled are NOT listed: the Settings screen sends their unchanged value with every save.
 */
const DEVELOPER_SETTINGS = "module_flags|export_admin_flags|hi_sec_pin|tax_engine_mode|admin_locked_edit_enabled|admin_journal_edit_enabled";

const DANGEROUS_CALLS = /\b(set_config|pg_[a-z_]+|lo_[a-z_]+|dblink[a-z_]*|current_setting)\s*\(/;

/** "balance + x", "balance - x", "coalesce(balance, 0) + x": the amount-moving forms the program uses. */
const MOVES_BALANCE = /^(balance|coalesce\(balance\s*,\s*0\))\s*[-+]\s*\S/;

/** Accounting tables whose rows are never all deleted by a normal save. */
const ACCOUNTING_TABLES =
  "invoices|invoice_items|receipts|receipt_allocations|purchases|purchase_items|vendor_payments|vendor_payment_allocations|credit_notes|credit_note_items|debit_notes|customers|suppliers|accounts|items|vouchers|voucher_lines|document_tax|stock_layers|stock_movements|inventory_adjustments|inventory_adjustment_lines";

/** "delete from <accounting table>" with no WHERE, or a WHERE that is always true. */
function wipesAccountingTable(shape) {
  const re = new RegExp(`\\bdelete from (?:only )?(?:${ACCOUNTING_TABLES})\\b([^;]*)`, "g");
  let m;
  while ((m = re.exec(shape))) {
    const rest = m[1];
    const where = rest.match(/\bwhere\b([\s\S]*)/);
    if (!where) return true;
    if (/^\s*\(*\s*(true|1\s*=\s*1)\s*\)*\s*(returning\b|$|\))/.test(where[1])) return true;
  }
  return false;
}

function writesTable(shape, table) {
  const t = `${table}\\b`;
  return new RegExp(`\\b(insert into|update|delete from|truncate( table)?) (only )?${t}`).test(shape);
}

export function staffSqlGuard({ role, text }) {
  const who = String(role || "").toUpperCase();
  if (who === "SUPERADMIN") return { ok: true };
  const shape = sqlShape(text);
  const head = firstWords(shape);
  if (!head) return { ok: true };
  if (/;\s*\S/.test(shape)) return { ok: false, error: SQL_GUARD_ERROR, rule: "multiple" };
  if (!ALLOWED_STATEMENTS.some((rule) => rule.test(head))) return { ok: false, error: SQL_GUARD_ERROR, rule: "statement" };
  if (DANGEROUS_CALLS.test(shape)) return { ok: false, error: SQL_GUARD_ERROR, rule: "function" };
  if (/^select\b/.test(head) && /\binto\b/.test(shape) && !/\binsert into\b/.test(shape)) {
    return { ok: false, error: SQL_GUARD_ERROR, rule: "select-into" };
  }
  if (writesTable(shape, "expense_entry_groups") || writesTable(shape, "expense_entry_requests") || writesTable(shape, "expense_entry_preferences")) return { ok: false, error: SQL_GUARD_ERROR, rule: "expense-server-only" };
  // Phase 2b: save request rows are written only by the main PC inside the save's own transaction; a window can never forge one.
  if (writesTable(shape, "save_requests")) return { ok: false, error: SQL_GUARD_ERROR, rule: "save-requests-server-only" };
  if (who !== "ADMIN") {
    if (/\bdelete from (only )?(vouchers|voucher_lines)\b/.test(shape)) return { ok: false, error: SQL_GUARD_ERROR, rule: "journal" };
    if (/\binsert into (only )?(vouchers|voucher_lines)\b/.test(shape) && /\bon conflict\b[^;]*\bdo update\b/.test(shape)) {
      return { ok: false, error: SQL_GUARD_ERROR, rule: "journal" };
    }
    if (assigns(updateTargets(shape, "voucher_lines"), "debit|credit|voucher_id")) {
      return { ok: false, error: SQL_GUARD_ERROR, rule: "journal" };
    }
    if (assigns(updateTargets(shape, "vouchers"), "voucher_date|entry_no|voucher_type")) {
      return { ok: false, error: SQL_GUARD_ERROR, rule: "journal" };
    }
  }
  // Fix 111: two things the program itself never sends. They stop an accident or a careless statement; they do not stop a
  // determined user (the table-level text check cannot tell the program's own saves from a hand-written one).
  // (a) A customer's or supplier's stored balance is only ever moved by an amount ("balance = balance + x"), never set to a figure.
  for (const table of ["customers", "suppliers"]) {
    for (const assignment of updateAssignments(shape, table)) {
      const eq = assignment.indexOf("=");
      if (eq < 0 || assignment.slice(0, eq).trim() !== "balance") continue;
      if (!MOVES_BALANCE.test(assignment.slice(eq + 1).trim())) return { ok: false, error: SQL_GUARD_ERROR, rule: "balance" };
    }
  }
  // (b) Nobody but an administrator removes every row of an accounting table (a restore does; a screen never does).
  if (who !== "ADMIN" && wipesAccountingTable(shape)) return { ok: false, error: SQL_GUARD_ERROR, rule: "wipe" };
  const touchesCountry = (targets) => assigns(targets, "country_code|tax_regime|currency_decimals");
  if (touchesCountry(updateTargets(shape, "settings")) && !isCountryOnce(text)) {
    return { ok: false, error: SQL_GUARD_ERROR, rule: "country" };
  }
  if (/\binsert into (only )?settings\b/.test(shape) && /\bon conflict\b[^;]*\bdo update\b/.test(shape) && /\b(country_code|tax_regime|currency_decimals)\b/.test(shape)) {
    return { ok: false, error: SQL_GUARD_ERROR, rule: "country" };
  }
  // Audit trail: staff add rows. Nobody but the Developer changes a row or removes some of them. The one thing an Administrator
  // may send is the whole-table "delete from audit_logs" a restore starts with (the restore writes its own audit entry).
  const wholeTableRestoreDelete = who === "ADMIN" && shape.replace(/;$/, "") === "delete from audit_logs";
  if (!wholeTableRestoreDelete && (/\b(update|delete from) (only )?audit_logs\b/.test(shape) || (/\binsert into (only )?audit_logs\b/.test(shape) && /\bon conflict\b[^;]*\bdo update\b/.test(shape)))) {
    return { ok: false, error: SQL_GUARD_ERROR, rule: "audit" };
  }
  const upsertSettings = /\binsert into (only )?settings\b/.test(shape) && /\bon conflict\b[^;]*\bdo update\b/.test(shape);
  const settingsTargets = updateTargets(shape, "settings");
  if ((/\binsert into (only )?settings\b/.test(shape) && /\b(?:admin_locked_edit_enabled|admin_journal_edit_enabled)\b/.test(shape)) || assigns(settingsTargets, DEVELOPER_SETTINGS) || (upsertSettings && new RegExp(`\\b(${DEVELOPER_SETTINGS})\\b`).test(shape))) {
    return { ok: false, error: SQL_GUARD_ERROR, rule: "settings-developer" };
  }
  // The Developer's own action record is not for any staff role, not even to read.
  if (/\bdeveloper_actions\b/.test(shape)) return { ok: false, error: SQL_GUARD_ERROR, rule: "developer-record" };
  // Year-end history and period locks: only an administrator (through Year-End Closing) writes them; the database adds its own checks.
  if (who !== "ADMIN" && YEAR_END_TABLES.some((table) => writesTable(shape, table))) {
    return { ok: false, error: SQL_GUARD_ERROR, rule: "year-end" };
  }
  if (who === "SALES" && PAYROLL_TABLES.some((table) => writesTable(shape, table))) {
    return { ok: false, error: SQL_GUARD_ERROR, rule: "payroll" };
  }
  return { ok: true };
}

/** insert / update / delete statements (including inside WITH). */
export function sqlWriteKind(text) {
  const shape = sqlShape(text);
  const m = shape.match(/\b(insert into|update|delete from)\b/);
  if (!m) return "";
  return m[1].split(" ")[0];
}

export function sqlWriteTables(text) {
  const shape = sqlShape(text);
  const out = new Set();
  const re = /\b(?:insert into|update|delete from) (?:only )?([a-z_][a-z0-9_]*)/g;
  let m;
  while ((m = re.exec(shape))) out.add(m[1]);
  return [...out];
}

const LOG_MAX = 10 * 1024 * 1024;
let appendsSinceCheck = 0;

export function sqlWriteLogPath(root) {
  return path.join(String(root || ""), "books", "sql-write-log.jsonl");
}

/**
 * Append-only record of staff writes on the main PC (outside the books, so SQL cannot remove it).
 * Values (params) are not stored. Rotates once at 10 MB to sql-write-log.1.jsonl.
 */
export function logSqlWrite(root, entry) {
  const kind = sqlWriteKind(entry.text);
  if (!kind) return false;
  const file = sqlWriteLogPath(root);
  const row = {
    at: new Date().toISOString(),
    user: String(entry.user || ""),
    role: String(entry.role || ""),
    ip: String(entry.ip || ""),
    company: String(entry.company || ""),
    kind,
    tables: sqlWriteTables(entry.text),
    sql: String(entry.text || "").replace(/\s+/g, " ").trim().slice(0, 300),
    ok: entry.ok !== false,
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    appendsSinceCheck += 1;
    if (appendsSinceCheck >= 200) {
      appendsSinceCheck = 0;
      const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
      if (size > LOG_MAX) fs.renameSync(file, file.replace(/\.jsonl$/, ".1.jsonl"));
    }
    fs.appendFile(file, JSON.stringify(row) + "\n", () => undefined);
    return true;
  } catch {
    return false;
  }
}
