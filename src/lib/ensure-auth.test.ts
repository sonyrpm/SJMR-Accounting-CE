import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Sql } from "./db.ts";
import { ensureAuthReady, ensureLocalAdmin } from "./ensure-auth.ts";
import { isLanSql, lanSql, verifyLanHiSec } from "./lan-sql.ts";
import { PGlite } from "@electric-sql/pglite";

test("initial company insert saves the UAE layout; existing layouts and other countries stay unchanged", async () => {
  const db = new PGlite();
  try {
    const columns = ["company_name", "company_name_ar", "address", "phone", "email", "vat_trn", "invoice_prefix", "proforma_prefix", "logo_url", "stamp_url", "signature_url", "cash_accounts", "currency", "software_name", "software_logo_url", "software_icon_url"];
    await db.exec(`create table settings (id text primary key, ${columns.map(c => `${c} text`).join(",")}, next_invoice_no int, next_proforma_no int, next_receipt_no int, vat_rate numeric, dashboard_default_layout text not null default '');
      create table accounts (id text primary key, code text unique, name text, type text, is_system boolean, is_active boolean);`);
    const sql = (async () => []) as unknown as Sql;
    sql.query = (async (text: string, params?: unknown[]) => (await db.query(text, params)).rows) as Sql["query"];
    (sql as Sql & { lanBooks: boolean }).lanBooks = true;
    const stored = async () => String((await db.query<{ dashboard_default_layout: string }>("select dashboard_default_layout from settings where id='company'")).rows[0].dashboard_default_layout);
    await ensureAuthReady(sql, { regime: "AE", empty: true });
    assert.equal(JSON.parse(await stored()).widgets.find((w: { id: string }) => w.id === "kpi_month_sales").visible, true);
    for (const value of ["", JSON.stringify({ widgets: [{ id: "note", visible: true, content: "Keep me" }] })]) {
      await db.query("update settings set dashboard_default_layout=$1", [value]);
      await ensureAuthReady(sql, { regime: "AE" });
      assert.equal(await stored(), value, "upgrade never fills or replaces an existing company's layout");
    }
    await db.exec("delete from settings; delete from accounts;");
    await ensureAuthReady(sql, { regime: "IN" });
    assert.equal(await stored(), "");
  } finally { await db.close(); }
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

function recordingSql(staff: Record<string, unknown>[]): { sql: Sql; queries: string[] } {
  const queries: string[] = [];
  const sql = (async () => []) as unknown as Sql;
  sql.query = (async (text: string) => {
    queries.push(text);
    if (/from staff_users/i.test(text)) return staff;
    return [];
  }) as Sql["query"];
  return { sql, queries };
}

test("an existing admin password is not changed when the main PC opens", async () => {
  const { sql, queries } = recordingSql([{ id: "staff-local-admin" }]);
  await ensureLocalAdmin(sql);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /select id from staff_users/);
  assert.equal(queries.some((query) => /update|password_hash|must_change_password/i.test(query)), false);
});

test("empty licensed books create the company and admin, and a later open does not change that admin", async () => {
  const empty = recordingSql([]);
  (empty.sql as { lanBooks?: boolean }).lanBooks = true;
  const created = await ensureAuthReady(empty.sql);
  assert.equal(created.brandNew, true);
  assert.equal(empty.queries.some((query) => /insert into settings/i.test(query)), true);
  await ensureLocalAdmin(empty.sql, { desktopMain: true });
  assert.equal(empty.queries.filter((query) => /insert into staff_users/i.test(query)).length, 1);
  assert.equal(empty.queries.some((query) => /update staff_users/i.test(query)), false);
  const kept = recordingSql([{ id: "staff-local-admin" }]);
  (kept.sql as { lanBooks?: boolean }).lanBooks = true;
  await ensureLocalAdmin(kept.sql, { desktopMain: true });
  assert.equal(kept.queries.some((query) => /insert|update/i.test(query)), false);
});

test("a client PC skips the admin check completely", async () => {
  const client = lanSql();
  assert.equal(isLanSql(client), true);
  let calls = 0;
  client.query = (async () => {
    calls += 1;
    return [];
  }) as Sql["query"];
  await ensureLocalAdmin(client);
  assert.equal(calls, 0);
});

test("a new admin is not required to change the default password", async () => {
  const first = recordingSql([]);
  await ensureLocalAdmin(first.sql);
  const insert = first.queries.find((query) => /insert into staff_users/i.test(query)) || "";
  assert.match(insert, /must_change_password/);
  assert.match(insert, /\$2,false/);
  assert.doesNotMatch(insert, /\$2,true/);
  const kept = recordingSql([{ id: "staff-local-admin" }]);
  await ensureLocalAdmin(kept.sql);
  assert.equal(kept.queries.some((query) => /insert|update/i.test(query)), false);
  const auth = readFileSync(join(ROOT, "src/lib/local-auth.ts"), "utf8");
  assert.doesNotMatch(auth, /user === "admin" && pass === "admin"/);
});

test("brand-new books create the admin user and do not rewrite a later password", async () => {
  const first = recordingSql([]);
  await ensureLocalAdmin(first.sql);
  assert.equal(first.queries.filter((query) => /insert into staff_users/i.test(query)).length, 1);
  const second = recordingSql([{ id: "staff-local-admin" }]);
  await ensureLocalAdmin(second.sql);
  assert.equal(second.queries.some((query) => /insert|update/i.test(query)), false);
});

test("a client Hi-Sec action uses the PIN endpoint and does not read the hash", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(String(url));
    const pin = JSON.parse(String(init?.body || "{}")).pin;
    if (pin === "4821") return new Response(JSON.stringify({ ok: true, error: "" }), { status: 200 });
    return new Response(JSON.stringify({ ok: false, error: "Wrong Hi-Sec PIN" }), { status: 403 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await verifyLanHiSec("4821"), { ok: true, error: "" });
    assert.deepEqual(await verifyLanHiSec("0000"), { ok: false, error: "Wrong Hi-Sec PIN" });
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(calls, ["/__desktop/hisec-verify", "/__desktop/hisec-verify"]);
  const adjust = readFileSync(join(ROOT, "src/lib/inventory-adjust-post.ts"), "utf8");
  const hi = readFileSync(join(ROOT, "src/lib/server/hi-sec.ts"), "utf8");
  assert.match(adjust, /isLanSql\(sql\)/);
  assert.match(adjust, /verifyLanHiSec/);
  assert.match(hi, /verifyLanHiSec/);
  assert.match(hi, /lanHiSecStatus/);
});

test("admin export asks for the PIN and a purchase order sends its tax rate", () => {
  for (const rel of ["src/routes/_authed/customers.tsx", "src/routes/_authed/vendors.tsx", "src/routes/_authed/inventory.tsx"]) {
    const src = readFileSync(join(ROOT, rel), "utf8");
    assert.match(src, /staff\?\.role === "ADMIN"/);
    assert.match(src, /askHiSecPin/);
    assert.match(src, /hiSecPin/);
  }
  const form = readFileSync(join(ROOT, "src/components/purchase-form.tsx"), "utf8");
  assert.match(form, /savePurchaseOrder\(\{ data: \{ \.\.\.payload, poNo: no \|\| undefined, poDate: date, vatKind, taxRateId, \.\.\.\(vatKind === "REVERSE" && !taxRateId \? \{ reverseRatePct: rcRate \} : \{\}\) \} \}/);
  const purchases = readFileSync(join(ROOT, "src/lib/server/purchases.ts"), "utf8");
  assert.match(purchases, /resolveDocumentVat\(sql, "purchases", editId, String\(data\.taxRateId \|\| ""\), String\(data\.vatKind \|\| ""\), data\.reverseRatePct == null/);
});
