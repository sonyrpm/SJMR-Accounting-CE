import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { ROUND_OFF_ACCOUNT, type RoundDecision } from "@/lib/round-off";
import { keepGoingOnlyIfExists, onceSchema } from "@/lib/schema-ready";

const STATEMENTS = [
  "alter table invoices add column if not exists round_off_enabled boolean not null default false",
  "alter table invoices add column if not exists round_off_applied_by text not null default 'NONE'",
  "alter table invoices add column if not exists round_off_method text not null default 'OFF'",
  "alter table invoices add column if not exists round_off_increment double precision",
  "alter table invoices add column if not exists round_off_amount double precision not null default 0",
  "alter table invoices add column if not exists total_before_round_off double precision",
  "alter table invoices add column if not exists round_off_account_code text not null default '11046'",
  "alter table purchases add column if not exists round_off_enabled boolean not null default false",
  "alter table purchases add column if not exists round_off_applied_by text not null default 'NONE'",
  "alter table purchases add column if not exists round_off_method text not null default 'OFF'",
  "alter table purchases add column if not exists round_off_increment double precision",
  "alter table purchases add column if not exists round_off_amount double precision not null default 0",
  "alter table purchases add column if not exists total_before_round_off double precision",
  "alter table purchases add column if not exists round_off_account_code text not null default '11046'",
  "alter table credit_notes add column if not exists round_off_amount double precision not null default 0",
  "alter table debit_notes add column if not exists round_off_amount double precision not null default 0",
  "alter table settings add column if not exists round_off_policy text not null default ''",
];

export async function ensureRoundOffSchema(sql: Sql) {
  await onceSchema(sql, "round-off", async () => {
    for (const statement of STATEMENTS) {
      await sql.query(statement).catch(keepGoingOnlyIfExists);
    }
  });
}

/**
 * The default account 11046 is created when missing. Fix 404: a document that posts round-off checks its own account:
 * it must exist, be active and be an income (REVENUE) or expense account, so a gain or a loss can post either way.
 */
export async function ensureRoundOffAccount(sql: Sql, needed: boolean, code: string = ROUND_OFF_ACCOUNT) {
  await ensureRoundOffSchema(sql);
  const rows = await sql.query<Record<string, unknown>>("select type from accounts where code = $1", [ROUND_OFF_ACCOUNT]).catch(() => []);
  if (!rows[0]) {
    await sql.query(
      `insert into accounts (id, code, name, type, is_system, is_active)
       select $1, $2, 'ROUND OFF', 'EXPENSE', false, true
       where not exists (select 1 from accounts where code = $2)`,
      [nid(), ROUND_OFF_ACCOUNT],
    ).catch(() => undefined);
  }
  if (!needed) return;
  const again = await sql.query<Record<string, unknown>>("select type, is_active from accounts where code = $1", [code]);
  if (!again[0]) throw new Error(code === ROUND_OFF_ACCOUNT ? "Account 11046 ROUND OFF is missing, so round-off was not posted" : `Round-off account ${code} is missing, so round-off was not posted`);
  const type = String(again[0].type || "").toUpperCase();
  if (type !== "EXPENSE" && type !== "REVENUE" && type !== "INCOME") throw new Error(`Account ${code} is not an income or expense account, so round-off was not posted`);
  if (again[0].is_active === false) throw new Error(`Account ${code} is not active, so round-off was not posted`);
}

export async function stampRoundOff(sql: Sql, table: "invoices" | "purchases", id: string, decision: RoundDecision) {
  await sql.query(
    `update ${table} set round_off_enabled = $1, round_off_applied_by = $2, round_off_method = $3, round_off_increment = $4, round_off_amount = $5, total_before_round_off = $6, round_off_account_code = $7 where id = $8`,
    [decision.enabled, decision.appliedBy, decision.method, decision.increment, decision.amount, decision.before, decision.accountCode, id],
  );
}
