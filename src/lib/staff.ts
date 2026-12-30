import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { asBool, asStr } from "@/lib/app-db";
import { localProfile } from "@/lib/local-session";
import {
  defaultsForRole,
  hasPerm,
  stringifyPermissions,
  type ActionKey,
  type ModuleKey,
} from "@/lib/permissions";
import { isModuleEnabled } from "@/lib/module-flags";
import type { Staff } from "@/lib/types";
import { isSuperAdminId, superAdminStaff } from "@/lib/super-admin";

function mapStaff(row: Record<string, unknown>): Staff {
  return {
    id: asStr(row.id),
    user_id: asStr(row.user_id),
    username: row.username == null ? null : asStr(row.username),
    name: asStr(row.name),
    email: row.email == null ? null : asStr(row.email),
    role: asStr(row.role) || "VIEWER",
    permissions: asStr(row.permissions) || "{}",
    is_active: asBool(row.is_active),
    must_change_password: asBool(row.must_change_password),
  };
}

export const STAFF_NOT_INVITED = "This account has no access to these books. Ask the administrator to add you as a user.";

/** Marks that these books have had staff. After that, an unknown user is never auto-created, even when every staff row was deleted. */
async function staffBootstrapDone(sql: Sql, mark: boolean): Promise<boolean> {
  try {
    await sql.query("create table if not exists staff_bootstrap (id text primary key, at text)");
    if (mark) {
      await sql.query("insert into staff_bootstrap (id, at) values ('first-admin', $1) on conflict (id) do nothing", [new Date().toISOString()]);
      return true;
    }
    const rows = await sql.query<{ id: string }>("select id from staff_bootstrap where id = 'first-admin' limit 1");
    return Boolean(rows[0]);
  } catch {
    // The marker table cannot be used here (e.g. a read-only connection). Zero staff rows still means a brand-new book.
    return mark;
  }
}

/**
 * The staff row of a signed-in user. Security: an unknown user (never added, or deleted) is NOT created. They get no access.
 * The only automatic row is the very first ADMIN, when these books have never had a staff row.
 */
export async function ensureStaff(sql: Sql, userId: string): Promise<Staff> {
  if (isSuperAdminId(userId)) return superAdminStaff();
  const existing = await sql.query<Record<string, unknown>>(
    "select * from staff_users where user_id = $1 limit 1",
    [userId],
  );
  if (existing[0]) return mapStaff(existing[0]);

  const countRows = await sql.query<{ n: number }>("select count(*)::int as n from staff_users");
  if (Number(countRows[0]?.n || 0) > 0) {
    await staffBootstrapDone(sql, true);
    throw new Error(STAFF_NOT_INVITED);
  }
  if (!userId || (await staffBootstrapDone(sql, false))) throw new Error(STAFF_NOT_INVITED);

  let name = "";
  let email: string | null = null;
  try {
    const authUsers = await sql.query<{ name: string; email: string }>(
      `select name, email from "user" where id = $1`,
      [userId],
    );
    name = authUsers[0]?.name || "";
    email = authUsers[0]?.email || null;
  } catch {
    /* local books DB has no Better Auth user table */
  }
  if (!name) {
    const profile = localProfile();
    name = profile.name;
    email = profile.email || null;
  }

  const role = "ADMIN";
  name = name || "Administrator";
  const username = email ? email.split("@")[0] : "admin";
  const id = nid();
  const permissions = stringifyPermissions(defaultsForRole(role));
  await sql.query(
    `insert into staff_users (id, user_id, username, name, email, role, permissions, is_active)
     values ($1,$2,$3,$4,$5,$6,$7,true)`,
    [id, userId, username, name, email, role, permissions],
  );
  await staffBootstrapDone(sql, true);
  return {
    id,
    user_id: userId,
    username,
    name,
    email,
    role,
    permissions,
    is_active: true,
  };
}

/** Any active staff member (or the SuperAdmin). For reference lists that carry no company figures. */
export async function requireActiveStaff(sql: Sql, userId: string): Promise<Staff> {
  const staff = await ensureStaff(sql, userId);
  if (!staff.is_active) throw new Error("This account is disabled");
  return staff;
}

export async function requireModule(
  sql: Sql,
  userId: string,
  module: ModuleKey,
  action: ActionKey,
): Promise<Staff> {
  const staff = await ensureStaff(sql, userId);
  if (!staff.is_active) throw new Error("This account is disabled");
  if (!hasPerm(staff.permissions, module, action, staff.role)) {
    throw new Error("You do not have permission for this action");
  }
  await requireModuleOn(sql, module);
  return staff;
}

/** Refuses when the module is switched off for the company or the licence. The user's own rights are not looked at here. */
async function requireModuleOn(sql: Sql, module: ModuleKey): Promise<void> {
  if (module === "database") return;
  try {
    const flags = await sql.query<{ module_flags: string }>(
      "select module_flags from settings where id = 'company'",
    );
    if (flags[0] && !isModuleEnabled(flags[0].module_flags, module)) {
      throw new Error("This module is switched off");
    }
  } catch (err) {
    if (err instanceof Error && err.message === "This module is switched off") throw err;
  }
}

/**
 * Fix 860 / 862: these mark the voucher that a document makes itself in the same save. A symbol cannot come from a window or another PC:
 * their requests are JSON text.
 */
export const INVOICE_RECEIPT = Symbol("receipt of the invoice being saved");
export const BILL_PAYMENT = Symbol("payment of the bill being saved");

/**
 * Fix 860: the receipt voucher that a new "Paid now" (or cheque) invoice makes in the same save. Everybody who may make an invoice
 * may make it, like the administrator: only the right to add invoices is asked, and Receipts must be switched on. The Receipts
 * screen itself (a receipt by hand, changing or deleting one) still needs the user's own Receipts rights.
 */
export async function requireInvoiceReceipt(sql: Sql, userId: string): Promise<Staff> {
  const staff = await requireModule(sql, userId, "invoices", "add");
  await requireModuleOn(sql, "receipts");
  return staff;
}

/** Fix 862: the same for the payment voucher of a new "Paid now" (or cheque) purchase bill: only the right to add bills is asked. */
export async function requireBillPayment(sql: Sql, userId: string): Promise<Staff> {
  const staff = await requireModule(sql, userId, "purchases", "add");
  await requireModuleOn(sql, "vendorPayments");
  return staff;
}

export async function writeAudit(
  sql: Sql,
  staff: Staff | null,
  opts: {
    action: string;
    entityType: string;
    entityId?: string;
    entityNo?: string;
    customerId?: string;
    customerName?: string;
    amount?: number;
    notes?: string;
    oldData?: unknown;
    newData?: unknown;
  },
) {
  const oldData = opts.oldData == null ? null : JSON.stringify(opts.oldData);
  const newData = opts.newData == null ? null : JSON.stringify(opts.newData);
  try {
    await sql.query(
      `insert into audit_logs (
        id, user_id, user_name, action, entity_type, entity_id, entity_no,
        customer_id, customer_name, amount, notes, old_data, new_data
      ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        nid(),
        staff?.user_id || null,
        staff?.name || null,
        opts.action,
        opts.entityType,
        opts.entityId || null,
        opts.entityNo || null,
        opts.customerId || null,
        opts.customerName || null,
        opts.amount ?? null,
        opts.notes || null,
        oldData,
        newData,
      ],
    );
  } catch {
    await sql.query(
      `insert into audit_logs (
        id, user_id, user_name, action, entity_type, entity_id, entity_no,
        customer_id, customer_name, amount, notes
      ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        nid(),
        staff?.user_id || null,
        staff?.name || null,
        opts.action,
        opts.entityType,
        opts.entityId || null,
        opts.entityNo || null,
        opts.customerId || null,
        opts.customerName || null,
        opts.amount ?? null,
        opts.notes || null,
      ],
    );
  }
}

/** Fix 281: a one-tick permission (Users screen). Not a licence module, so it is not checked through requireModule. */
export function requireTick(staff: { permissions?: unknown; role?: string | null }, key: ModuleKey, message: string): void {
  if (!hasPerm(staff.permissions as never, key, "view", String(staff.role || ""))) throw new Error(message);
}
