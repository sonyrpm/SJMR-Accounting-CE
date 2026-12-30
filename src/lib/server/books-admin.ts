/**
 * Books administration as named actions (Fix 118): counts, backup export, restore, clearing and resetting the books, creating a user.
 * The window used to send the SQL of these itself (db-manage.ts, local-backup.ts, local-auth.ts). Now the SQL lives here, so the main PC
 * can run it next to the database and a staff PC does not need to send SQL at all. With the main PC's switch off it still runs in the
 * window, with the same SQL as before.
 */
import { activeEngine, assertUserRoom, countActiveStaff, userCapApplies, userCapExceeded, userLimitMessage } from "@/lib/engine-limits";
import { adminToolsRole } from "@/lib/admin-tools";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { ensureStaff, requireModule, writeAudit } from "@/lib/staff";
import { nid } from "@/lib/ids";
import { hashPassword } from "@/lib/password";
import { assertStaffRole, defaultsForRole, stringifyPermissions } from "@/lib/permissions";
import { CLEAR_EXTERNAL_NOTE, DOCUMENT_SEQUENCES, clearPlan } from "@/lib/data-class";
import { DELETE_ORDER, deleteTablesIfPresent, existingPublicTables, exportBooksFrom, importBooksInto, openBooksCountry, type BooksFile } from "@/lib/local-backup";
import type { CountryRef } from "@/lib/tax/backup-country";
import type { Sql } from "@/lib/db";

/** Tables whose rows show that the open company is in use (a company with only items or payroll is not empty). Same list as db-manage.ts (a test keeps them equal). */
export const IN_USE_TABLES = ["customers", "suppliers", "items", "invoices", "receipts", "purchases", "vendor_payments", "vouchers", "employees"];

const KEEP_SCHEMA = ["staff_users", "settings", "accounts"];

async function adminOnly(sql: Sql, userId: string, what: string) {
  const staff = await ensureStaff(sql, userId);
  if (!staff.is_active) throw new Error("This account is disabled");
  if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN") throw new Error(`Only an administrator can ${what}.`);
  return staff;
}

// Community Edition: the administrator runs these from Admin tools (with the Hi-Sec PIN on the screen).
async function superAdminOnly(sql: Sql, userId: string, what: string) {
  const staff = await ensureStaff(sql, userId);
  if (!staff.is_active) throw new Error("This account is disabled");
  if (!adminToolsRole(staff.role)) throw new Error(`Only an administrator can ${what}.`);
  return staff;
}

async function countTable(sql: Sql, table: string) {
  try {
    const rows = await sql.query<{ n: number }>(`select count(*)::int as n from ${table}`);
    return Number(rows[0]?.n || 0);
  } catch {
    return 0;
  }
}

async function sumColumn(sql: Sql, table: string, column: string) {
  try {
    const rows = await sql.query<{ n: number }>(`select coalesce(sum(${column}), 0) as n from ${table}`);
    return Number(rows[0]?.n || 0);
  } catch {
    return 0;
  }
}

/** Counts shown on the Developer and Backup screens. */
export const booksStats = createServerFn({ method: "GET", name: "books-admin.booksStats" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await ensureStaff(sql, context.userId);
    const [customers, vendors, invoices, receipts, items, journals] = await Promise.all([
      countTable(sql, "customers"),
      countTable(sql, "suppliers"),
      countTable(sql, "invoices"),
      countTable(sql, "receipts"),
      countTable(sql, "items"),
      countTable(sql, "vouchers"),
    ]);
    let updatedAt: string | null;
    try {
      const row = await sql.query<{ t: string }>(
        `select coalesce(
           (select max(updated_at)::text from settings),
           (select max(created_at)::text from invoices),
           now()::text
         ) as t`,
      );
      updatedAt = row[0]?.t || null;
    } catch {
      updatedAt = new Date().toISOString();
    }
    return { customers, vendors, invoices, receipts, items, journals, updatedAt };
  });

/** Name of the open company and whether it holds data (a restore of another company's backup is refused over data). */
export const booksIdentity = createServerFn({ method: "GET", name: "books-admin.booksIdentity" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await ensureStaff(sql, context.userId);
    let name: string;
    try {
      const rows = await sql.query<{ company_name?: string }>("select company_name from settings where id = 'company'");
      name = String(rows[0]?.company_name || "").trim();
    } catch {
      name = "";
    }
    const counts = await Promise.all(IN_USE_TABLES.map((table) => countTable(sql, table)));
    return { name, hasData: counts.some((n) => n > 0) };
  });

/** Country and tax rules of the open company (a backup of another country is refused). */
export const booksCountry = createServerFn({ method: "GET", name: "books-admin.booksCountry" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await ensureStaff(sql, context.userId);
    const country = await openBooksCountry(sql);
    return { code: country.code, regime: country.regime };
  });

/**
 * Every table of the open company as one backup file. The main PC's own window makes the automatic copies for whoever is signed in there
 * (as before); a call that reaches the main PC from a staff PC needs Backup > Add.
 */
export const booksExport = createServerFn({ method: "GET", serial: false, name: "books-admin.booksExport" })
  .middleware([authMiddleware])
  .validator((d?: { companyId?: string }) => ({ companyId: String(d?.companyId || "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (!staff.is_active) throw new Error("This account is disabled");
    const fromMainWindow = (globalThis as { __sjmrRequestFromMainWindow?: () => boolean | undefined }).__sjmrRequestFromMainWindow?.();
    if (fromMainWindow === false) await requireModule(sql, context.userId, "backup", "add");
    return exportBooksFrom(sql, data.companyId ? { companyId: data.companyId } : undefined);
  });

/**
 * A caller-supplied country is honoured only while the books have none written yet (a company still being created).
 * Books that already have a country are always compared with their own, so a crafted request cannot turn UAE books into India books.
 */
export async function expectedCountry(sql: Sql, expect?: CountryRef): Promise<boolean> {
  if (!expect) return false;
  const rows = await sql.query<{ country_code: string | null }>("select country_code from settings limit 1");
  return !String(rows[0]?.country_code || "").trim();
}

/** Replaces the books of the open company with a backup file (checks the country first). Administrator, Backup > Edit. */
export const booksRestore = createServerFn({ method: "POST", name: "books-admin.booksRestore" })
  .middleware([authMiddleware])
  .validator((d: { file: BooksFile; expect?: CountryRef }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await adminOnly(sql, context.userId, "restore the company");
    await requireModule(sql, context.userId, "backup", "edit");
    await importBooksInto(sql, data.file, (await expectedCountry(sql, data.expect)) ? { expect: data.expect } : undefined);
    return { ok: true as const };
  });

/** A new user (Users & roles). Administrator with Users > Add. SuperAdmin cannot be created here. */
export const createStaffUser = createServerFn({ method: "POST", name: "books-admin.createStaffUser" })
  .middleware([authMiddleware])
  .validator((d: { name: string; username: string; password: string; role: string; email?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const actor = await adminOnly(sql, context.userId, "add a user");
    await requireModule(sql, context.userId, "users", "add");
    const role = assertStaffRole(data.role || "VIEWER");
    const username = String(data.username || "").trim().toLowerCase();
    if (!username) throw new Error("Username is required");
    if (username === "superadmin") throw new Error("That username already exists");
    if (!data.password || data.password.length < 4) throw new Error("Password must be at least 4 characters");
    const dup = await sql.query<{ id: string }>("select id from staff_users where lower(coalesce(username,'')) = $1", [username]);
    if (dup[0]) throw new Error("That username already exists");
    // The cap is checked for the ACTING role: the Developer is exempt, an ordinary administrator is not.
    const capped = userCapApplies(actor.role);
    if (capped) assertUserRoom(await countActiveStaff(sql));
    const id = nid();
    const userId = `local-${id}`;
    const passwordHash = await hashPassword(data.password);
    await sql.query(
      `insert into staff_users (id, user_id, username, name, email, role, permissions, is_active, password_hash)
       values ($1,$2,$3,$4,$5,$6,$7,true,$8)`,
      [id, userId, username, String(data.name || "").trim() || username, data.email || null, role, stringifyPermissions(defaultsForRole(role)), passwordHash],
    );
    // Requests that arrived together could all have passed the check above: count again and take this one back when the cap is passed.
    if (capped && (await userCapExceeded(sql))) {
      await sql.query("delete from staff_users where id = $1", [id]);
      throw new Error(userLimitMessage(activeEngine()));
    }
    await writeAudit(sql, actor, { action: "CREATE_STAFF", entityType: "Staff", entityId: id, notes: `${username} (${role})` });
    return { id, userId };
  });

/**
 * The books of the open company are ready: tables and columns present, chart of accounts, repairs. The main PC runs this once per
 * open company before its first action (`desktop/server-fns-host.mjs`); the window runs the same code when it opens the books.
 */
export const booksReady = createServerFn({ method: "POST", name: "books-admin.booksReady" })
  .middleware([authMiddleware])
  .handler(async () => {
    const sql = await appSql();
    const { runBooksReady } = await import("@/lib/ensure-seed");
    await runBooksReady(sql, { empty: false, brandNew: false });
    return { ok: true as const };
  });
