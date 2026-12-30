import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { asBool, asStr } from "@/lib/app-db";
import type { Staff } from "@/lib/types";

/**
 * When the Developer (SuperAdmin) changes books data, the change is made on behalf of a real user of the company. That user's name is
 * the only name the books show (journal, audit trail, notes: "... on behalf of <user>"). The Developer's own hand is kept in a
 * separate table (`developer_actions`) that no screen of the company shows.
 */
export type BehalfInput = { userId?: string; reason?: string };

export type Behalf = { actor: Staff; userId: string; name: string; reason: string };

export const BEHALF_NEEDED = "Choose the user you are making this change for.";

/** Active users the Developer can act for (never the Developer). */
export async function behalfUsers(sql: Sql): Promise<Array<{ userId: string; name: string; role: string }>> {
  const rows = await sql.query<Record<string, unknown>>(
    "select user_id, name, role from staff_users where is_active = true and upper(role) <> 'SUPERADMIN' order by name",
  );
  return rows.map((r) => ({ userId: asStr(r.user_id), name: asStr(r.name), role: asStr(r.role) }));
}

/** The user a Developer change is made for. Null for anybody who is not the Developer (the input is ignored). */
export async function resolveBehalf(sql: Sql, staff: Staff, input: BehalfInput | undefined): Promise<Behalf | null> {
  if (staff.role !== "SUPERADMIN") return null;
  const userId = String(input?.userId || "").trim();
  if (!userId) throw new Error(BEHALF_NEEDED);
  const rows = await sql.query<Record<string, unknown>>(
    "select * from staff_users where user_id = $1 and upper(role) <> 'SUPERADMIN' limit 1",
    [userId],
  );
  const row = rows[0];
  if (!row || !asBool(row.is_active)) throw new Error("That user does not exist or is not active. Choose a real user of this company.");
  const actor: Staff = {
    id: asStr(row.id),
    user_id: asStr(row.user_id),
    username: row.username == null ? null : asStr(row.username),
    name: asStr(row.name),
    email: row.email == null ? null : asStr(row.email),
    role: asStr(row.role) || "VIEWER",
    permissions: asStr(row.permissions) || "{}",
    is_active: true,
    must_change_password: false,
  };
  return { actor, userId: actor.user_id, name: actor.name, reason: String(input?.reason || "").trim().slice(0, 500) };
}

/** Text added to an audit note when the change was made for somebody. */
export function behalfNote(behalf: Behalf | null): string {
  return behalf ? ` On behalf of ${behalf.name}.${behalf.reason ? ` Reason: ${behalf.reason}` : ""}` : "";
}

/** The Developer's own record of the change (not shown on any company screen). */
export async function recordDeveloperAction(
  sql: Sql,
  behalf: Behalf | null,
  a: { action: string; entityType: string; entityId?: string; entityNo?: string; detail?: unknown },
) {
  if (!behalf) return;
  try {
    // Check first: a failed statement would abort the surrounding transaction.
    const there = await sql.query<{ t: string | null }>("select to_regclass('developer_actions')::text as t");
    if (!there[0]?.t) return;
    await sql.query(
      `insert into developer_actions (id, action, entity_type, entity_id, entity_no, on_behalf_user_id, on_behalf_name, reason, detail)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [nid(), a.action, a.entityType, a.entityId || null, a.entityNo || null, behalf.userId, behalf.name, behalf.reason || null, a.detail == null ? null : JSON.stringify(a.detail)],
    );
  } catch {
    /* books without the table: the change itself is still audited under the user's name */
  }
}
