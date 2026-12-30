import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { behalfNote, behalfUsers, recordDeveloperAction, resolveBehalf, BEHALF_NEEDED } from "./on-behalf.ts";
import { journalChangePoints } from "./on-behalf-text.ts";
import { ensureFeatureTables } from "../../desktop/feature-schema.mjs";
import type { Staff } from "./types.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort())
    await db.exec(read("migrations/" + name));
  const sql = {
    query: async <T>(text: string, params: unknown[] = []) =>
      JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows, (_, v) => (typeof v === "bigint" ? Number(v) : v))),
  } as unknown as Sql;
  await ensureFeatureTables(sql);
  await sql.query("insert into staff_users (id, user_id, name, role, permissions, is_active) values ('s1','u1','Ahmed','ACCOUNTANT','{}',true),('s2','u2','Gone','ACCOUNTANT','{}',false),('s3','u3','Main','SUPERADMIN','{}',true)");
  return { db, sql };
}

const superAdmin = { role: "SUPERADMIN", user_id: "SUPERADMIN", name: "Main PC" } as unknown as Staff;
const ordinary = { role: "ACCOUNTANT", user_id: "u1", name: "Ahmed" } as unknown as Staff;

test("the Developer must name a real active user; the books then show only that user, with 'on behalf of'", async () => {
  const { db, sql } = await books();
  try {
    await assert.rejects(resolveBehalf(sql, superAdmin, undefined), new RegExp(BEHALF_NEEDED));
    await assert.rejects(resolveBehalf(sql, superAdmin, { userId: "nobody" }), /does not exist/);
    await assert.rejects(resolveBehalf(sql, superAdmin, { userId: "u2" }), /not active/);
    await assert.rejects(resolveBehalf(sql, superAdmin, { userId: "u3" }), /does not exist/, "the Developer's own row can never be chosen");
    const b = await resolveBehalf(sql, superAdmin, { userId: "u1", reason: "client asked" });
    assert.equal(b?.actor.name, "Ahmed");
    assert.equal(behalfNote(b), " On behalf of Ahmed. Reason: client asked");
    assert.equal(await resolveBehalf(sql, ordinary, { userId: "u1" }), null, "anybody else: input ignored");
    assert.deepEqual((await behalfUsers(sql)).map((u) => u.name), ["Ahmed"]);
    await recordDeveloperAction(sql, b, { action: "DELETE_JOURNAL", entityType: "Voucher", entityId: "v1", entityNo: "JV-1" });
    const rows = await sql.query<{ on_behalf_name: string; action: string }>("select on_behalf_name, action from developer_actions");
    assert.deepEqual(rows, [{ on_behalf_name: "Ahmed", action: "DELETE_JOURNAL" }]);
  } finally {
    await db.close();
  }
});

test("the warning says what happens, and says the document is not changed when a document made the journal", () => {
  const doc = journalChangePoints({ action: "edit", madeByDocument: true }).join(" ");
  assert.match(doc, /NOT changed/);
  assert.match(doc, /on behalf of/);
  assert.doesNotMatch(journalChangePoints({ action: "delete", madeByDocument: false }).join(" "), /NOT changed/);
  assert.doesNotMatch(doc, /Developer/);
});

test("wiring: journals say 'on behalf of', no screen text names the Developer, tax journals and cheques are atomic", () => {
  const ledger = read("src/lib/server/ledger.ts");
  assert.match(ledger, /resolveBehalf\(sql, staff, data\.behalf\)/);
  assert.doesNotMatch(ledger, /by the Developer|Developer delete/);
  assert.match(ledger, /correctTaxJournal\(sql, \{ \.\.\.actor, role: staff\.role \}/);
  const screen = read("src/routes/_authed/journals.tsx");
  assert.doesNotMatch(screen, /\(Developer\)|ask Developer/);
  assert.match(screen, /askBehalf\(/);
  assert.match(read("src/lib/server/pdc.ts"), /and pdc_status = 'PENDING' returning id/);
  assert.match(read("src/lib/server/purchases.ts"), /stock value of this return could not be worked out/);
  assert.match(read("src/lib/data-class.ts"), /"developer_actions"/);
});

test("the staff SQL guard keeps developer_actions away from every staff role", async () => {
  const { staffSqlGuard }: any = await import(String("../../desktop/sql-guard.mjs"));
  for (const role of ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"]) {
    assert.equal(staffSqlGuard({ role, text: "select * from developer_actions" }).ok, false, role);
    assert.equal(staffSqlGuard({ role, text: "delete from developer_actions where true" }).ok, false, role);
  }
});
