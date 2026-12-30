import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { booksQuery, closeBooks, handleBooksRequest, initBooks, recordLogin, rememberLicense } from "./books-server.mjs";
import { handleSuperAdminSecurityHttp, hashSecret } from "./superadmin-security-store.mjs";
import { COUNTRY_ONCE_SQL, sqlShape, sqlWriteLogPath, sqlWriteTables, staffSqlGuard } from "./sql-guard.mjs";

const ok = (role, text) => staffSqlGuard({ role, text }).ok;

test("normal saves, schema repair and transactions still pass for every staff role", () => {
  const normal = [
    "select * from invoices where id = $1",
    "with x as (select 1) select * from x",
    "insert into invoices (id, invoice_no) values ($1, $2)",
    "update invoices set paid_amount=$1, balance=$2 where id=$3",
    "update settings set next_invoice_no = next_invoice_no + 1 where id = 'company'",
    "insert into vouchers (id, entry_no) values ($1,$2)",
    "insert into voucher_lines (id, voucher_id, debit, credit) values ($1,$2,$3,$4)",
    "update voucher_lines set job_id = $1 where id = $2",
    "update vouchers set reversed_by = $1, status = 'REVERSED' where id = $2",
    "update vouchers set ref_no = $1 where source_type = 'Receipt' and source_id = $2",
    "delete from invoice_items where invoice_id = $1",
    "begin", "commit", "rollback", "savepoint sp_x", "release savepoint sp_x", "rollback to savepoint sp_x",
    "set constraints all deferred",
    "lock table whatsapp_messages in share row exclusive mode",
    "alter table invoices add column if not exists excess_credit double precision",
    "create table if not exists job_retired_nos (id text primary key)",
    "create unique index if not exists a_uidx on inventory_adjustments (reference_no)",
    "drop index if exists inventory_adjustments_ref_uidx",
    "insert into invoices (notes) values ('please drop table invoices; delete from vouchers')",
  ];
  for (const role of ["ADMIN", "ACCOUNTANT", "SALES"]) {
    for (const text of normal) assert.equal(ok(role, text), true, `${role}: ${text}`);
  }
});

test("dangerous statements are refused for staff, allowed for SuperAdmin", () => {
  const bad = [
    "drop table invoices",
    "truncate vouchers",
    "alter table vouchers drop column narration",
    "alter table voucher_lines disable trigger all",
    "create or replace function f() returns int as $$ select 1 $$ language sql",
    "create trigger t before insert on invoices for each row execute function f()",
    "do $$ begin delete from vouchers; end $$",
    "copy invoices to '/tmp/x'",
    "grant all on invoices to public",
    "set session_replication_role = replica",
    "select set_config('x', 'y', false)",
    "select pg_read_file('/etc/passwd')",
    "select * into stolen from staff_users",
    "select 1; drop table invoices",
    "/* hi */ drop table invoices",
  ];
  for (const role of ["ADMIN", "ACCOUNTANT", "SALES"]) {
    for (const text of bad) assert.equal(ok(role, text), false, `${role}: ${text}`);
  }
  for (const text of bad) assert.equal(ok("SUPERADMIN", text), true, text);
});

test("posted journals are locked for Accountant and Sales; Admin keeps clear/reset", () => {
  const journal = [
    "delete from vouchers where id = $1",
    "delete from voucher_lines where voucher_id = $1",
    'delete from "public"."voucher_lines" where 1=1',
    "with gone as (delete from voucher_lines returning id) select count(*) from gone",
    "update voucher_lines set debit = 0 where id = $1",
    "update voucher_lines vl set credit = $1 where vl.id = $2",
    "update voucher_lines set voucher_id = $1 where id = $2",
    "update vouchers set voucher_date = '2020-01-01' where id = $1",
    "update vouchers set entry_no = 1 where id = $1",
  ];
  for (const text of journal) {
    assert.equal(ok("ACCOUNTANT", text), false, text);
    assert.equal(ok("SALES", text), false, text);
    assert.equal(ok("ADMIN", text), true, text);
  }
});

test("Sales cannot write payroll tables; Accountant can", () => {
  const payroll = [
    "update employees set basic_salary = 99999 where id = $1",
    "insert into payroll_runs (id) values ($1)",
    "delete from employee_advances where id = $1",
    "update payroll_run_lines set net_pay = 1 where id = $1",
  ];
  for (const text of payroll) {
    assert.equal(ok("SALES", text), false, text);
    assert.equal(ok("ACCOUNTANT", text), true, text);
  }
  assert.equal(ok("SALES", "select * from employees"), true);
});

test("the shape helper strips literals, comments and quotes", () => {
  assert.equal(sqlShape(`DELETE /* x */ FROM "public"."Vouchers" where note = 'drop table x'`), "delete from vouchers where note = ''");
  assert.deepEqual(sqlWriteTables("with a as (update invoices set x=1 returning id) insert into audit_logs (id) values (1)").sort(), ["audit_logs", "invoices"]);
});

test("Fix 59: a comment or $$ marker inside text cannot hide a write from the guard or the log", () => {
  const hiddenByDash = "with a as (select '--' x), d as (delete from voucher_lines returning id) select 1";
  const hiddenByDollar = "with a as (select '$$' x), d as (delete from voucher_lines returning id), f as (select '$$' y) select 1";
  const hiddenBlock = "with a as (select '/*' x), d as (delete from employees returning id), f as (select '*/' y) select 1";
  for (const role of ["ACCOUNTANT", "SALES"]) {
    assert.equal(ok(role, hiddenByDash), false, `${role} dash`);
    assert.equal(ok(role, hiddenByDollar), false, `${role} dollar`);
  }
  assert.equal(ok("SALES", hiddenBlock), false);
  assert.deepEqual(sqlWriteTables(hiddenByDash), ["voucher_lines"]);
  assert.deepEqual(sqlWriteTables(hiddenByDollar), ["voucher_lines"]);
  assert.equal(sqlShape("select 'a--b', $$x$$ , \"it\"\"s\" from t -- tail"), "select '' , '' , it\"s from t");
  assert.equal(sqlShape("select E'it\\'s -- not a comment' , 1"), "select '' , 1");
  assert.equal(ok("ADMIN", hiddenByDash), true);
});

test("Fix 59: insert … on conflict do update cannot change a posted journal; do nothing still works", () => {
  const upsert = "insert into voucher_lines (id, debit) values ($1, $2) on conflict (id) do update set debit = excluded.debit";
  assert.equal(ok("ACCOUNTANT", upsert), false);
  assert.equal(ok("SALES", "insert into vouchers (id, voucher_date) values ($1,$2) on conflict (id) do update set voucher_date = $2"), false);
  assert.equal(ok("ACCOUNTANT", "insert into voucher_lines (id, debit) values ($1,$2) on conflict (id) do nothing"), true);
  assert.equal(ok("ADMIN", upsert), true);
  assert.equal(ok("SALES", "insert into settings (id) values ('company') on conflict (id) do update set next_invoice_no = 1"), true);
});

test("Fix 59: only the SET list decides — a WHERE on debit, voucher_id or voucher_type is not a change", () => {
  assert.equal(ok("ACCOUNTANT", "update voucher_lines set narration = $1 where voucher_id = $2"), true);
  assert.equal(ok("ACCOUNTANT", "update voucher_lines as l set narration = $1 where l.debit = 5 and l.credit = 0"), true);
  assert.equal(ok("SALES", "update vouchers set memo = $1 where voucher_type = $2 and entry_no = $3"), true);
  assert.equal(ok("SALES", "update voucher_lines set narration = coalesce(narration, 'x') || debit::text where id = $1"), true);
  assert.equal(ok("ACCOUNTANT", "update voucher_lines set narration = $1, debit = $2 where id = $3"), false);
  assert.equal(ok("ACCOUNTANT", "update voucher_lines l set (debit, credit) = ($1, $2) where id = $3"), false);
  assert.equal(ok("ACCOUNTANT", "update voucher_lines set voucher_id = $1 where id = $2"), false);
  assert.equal(ok("ACCOUNTANT", "with u as (update voucher_lines set credit = 0 where id = $1 returning id) select * from u"), false);
  assert.equal(ok("SALES", "update vouchers set entry_no = $1 where id = $2"), false);
  assert.equal(ok("SALES", "update vouchers set voucher_date = (select max(voucher_date) from vouchers) where id = $1"), false);
  assert.equal(ok("ADMIN", "update voucher_lines set debit = $1 where id = $2"), true);
});

function captureRes() {
  return { statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } };
}

function jsonReq(body, headers = {}, ip = "127.0.0.1") {
  return {
    method: "POST",
    headers,
    socket: { remoteAddress: ip },
    on(event, fn) {
      if (event === "data") fn(Buffer.from(JSON.stringify(body)));
      if (event === "end") fn();
    },
  };
}

test("the real /__desktop/sql route refuses legacy staff commands, logs attempts and preserves privileged maintenance", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-sql53-"));
  // Turning server actions off must not reopen staff database commands.
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "server-functions.json"), '{"mode":"off"}\n');
  const previousHost = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = "host-token-test";
  try {
    await initBooks(root);
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 1, modules: null, expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
    for (const [id, username, role] of [["s-a", "ada", "ADMIN"], ["s-c", "cal", "ACCOUNTANT"], ["s-s", "sam", "SALES"]]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash)
         values ($1,$2,$3,$4,$5,'{}',true,'plain$x')`,
        [id, `u-${username}`, username, username, role],
      );
    }
    await booksQuery("insert into vouchers (id, entry_no, voucher_date) values ('v1', 1, '2026-10-10')");
    const sessions = {
      ADMIN: recordLogin({ username: "ada", name: "ada", role: "ADMIN", user_id: "u-ada" }, "192.168.1.20", ""),
      ACCOUNTANT: recordLogin({ username: "cal", name: "cal", role: "ACCOUNTANT", user_id: "u-cal" }, "192.168.1.21", ""),
      SALES: recordLogin({ username: "sam", name: "sam", role: "SALES", user_id: "u-sam" }, "192.168.1.22", ""),
    };
    const ips = { ADMIN: "192.168.1.20", ACCOUNTANT: "192.168.1.21", SALES: "192.168.1.22" };
    const ask = async (text, headers, ip) => {
      const res = captureRes();
      await handleBooksRequest(jsonReq({ text, params: [] }, headers, ip), res, new URL("http://127.0.0.1/__desktop/sql"), 18765);
      return res.statusCode;
    };
    const asRole = (role, text) => ask(text, { "x-sjmr-net-session": sessions[role] }, ips[role]);

    for (const role of ["ADMIN", "ACCOUNTANT", "SALES"]) {
      assert.equal(await asRole(role, "update settings set company_name = company_name where id = 'company'"), 403, role);
      assert.equal(await asRole(role, "drop table invoices"), 403, role);
    }
    assert.equal(await asRole("SALES", "delete from vouchers where id = 'v1'"), 403);
    assert.equal(await asRole("ACCOUNTANT", "delete from vouchers where id = 'v1'"), 403);
    assert.equal((await booksQuery("select count(*)::int as n from vouchers"))[0].n, 1);
    assert.equal(await asRole("SALES", "update employees set basic_salary = 1"), 403);
    assert.equal(await asRole("ACCOUNTANT", "update employees set basic_salary = basic_salary"), 403);

    // Main PC with the host token keeps full access.
    assert.equal(await ask("create table guard_probe (id int)", { "x-sjmr-host-token": "host-token-test" }, "127.0.0.1"), 200);
    assert.equal(await ask("drop table guard_probe", { "x-sjmr-host-token": "host-token-test" }, "127.0.0.1"), 200);

    assert.equal((await booksQuery("select count(*)::int as n from invoices"))[0].n >= 0, true);

    await new Promise((resolve) => setTimeout(resolve, 100));
    const log = fs.readFileSync(sqlWriteLogPath(root), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const refused = log.find((row) => row.user === "sam" && row.ok === false && row.tables.includes("vouchers"));
    assert.ok(refused, "refused Sales journal delete is logged");
    assert.ok(log.some((row) => row.user === "cal" && row.ok === false && row.tables.includes("employees")));
    assert.equal(log.some((row) => /host-token|plain\$x/.test(JSON.stringify(row))), false);
    assert.equal(log.some((row) => row.ip === "127.0.0.1"), false, "main PC writes are not logged");
  } finally {
    if (previousHost === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previousHost;
    await closeBooks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a company's country, tax rules and currency precision can be written once and never changed by staff SQL", () => {
  const once = COUNTRY_ONCE_SQL;
  for (const role of ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"]) {
    assert.equal(ok(role, once), true, `${role}: the one allowed write`);
    assert.equal(ok(role, `${once};`), true, `${role}: trailing semicolon`);
    for (const text of [
      "update settings set country_code = $1 where id = 'company'",
      "update settings set country_code = 'XX' where country_code = 'AE'",
      "update settings set tax_regime = 'XX', currency_decimals = 3 where id = 'company' and country_code = ''",
      "update settings set currency_decimals = $1",
      "update public.settings set \"country_code\" = $1",
      "update settings set company_name = $1, tax_regime = $2 where id = 'company'",
      "update settings set note = $1, /* x */ country_code = $2",
      "insert into settings (id, country_code) values ('company', 'XX') on conflict (id) do update set country_code = excluded.country_code",
      `${once} or true`,
    ]) {
      assert.equal(ok(role, text), false, `${role}: ${text}`);
    }
    for (const text of [
      "update settings set next_invoice_no = next_invoice_no + 1 where id = 'company'",
      "update settings set company_name = $1, vat_trn = $2 where id = 'company'",
      "insert into settings (id, company_name) values ('company', 'A')",
      "select country_code, tax_regime from settings where id = 'company'",
    ]) {
      assert.equal(ok(role, text), true, `${role}: ${text}`);
    }
  }
  assert.equal(ok("SUPERADMIN", "update settings set country_code = $1"), true);
});

test("Fix 93: the audit trail is append-only for staff, and the Developer's switches are not written by staff SQL", () => {
  for (const role of ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"]) {
    for (const text of [
      "update audit_logs set notes = 'x' where id = $1",
      "update audit_logs set user_name = $1",
      "update public.audit_logs set \"action\" = 'x'",
      "update only audit_logs set notes = ''",
      "delete from audit_logs where user_name = $1",
      "delete from audit_logs where created_at < now()",
      "delete from public.audit_logs where id = $1",
      "with gone as (delete from audit_logs where id = $1 returning 1) select * from gone",
      "insert into audit_logs (id, action, entity_type) values ($1, 'x', 'y') on conflict (id) do update set action = excluded.action",
      "/* delete from audit_logs */ update audit_logs set notes = ''",
      "update audit_logs a set notes = 'x'",
    ]) assert.equal(ok(role, text), false, `${role}: ${text}`);
    for (const text of [
      "insert into audit_logs (id, user_id, action, entity_type) values ($1,$2,$3,$4)",
      "select * from audit_logs order by created_at desc limit 50",
      "insert into invoices (notes) values ('update audit_logs set x = 1')",
    ]) assert.equal(ok(role, text), true, `${role}: ${text}`);
    for (const text of [
      "update settings set module_flags = $1 where id = 'company'",
      "update settings set export_admin_flags = '{}' where id = 'company'",
      "update settings set hi_sec_pin = $1, updated_at = now() where id = 'company'",
      "update settings set tax_engine_mode = 'engine' where id = 'company'",
      "update public.settings set \"module_flags\" = $1",
      "update settings set company_name = $1, module_flags = $2 where id = 'company'",
      "update settings s set module_flags = '{}'",
      "insert into settings (id, module_flags) values ('company', '{}') on conflict (id) do update set module_flags = excluded.module_flags",
    ]) assert.equal(ok(role, text), false, `${role}: ${text}`);
    for (const text of [
      // what the Settings screen sends with every save: the unchanged switches ride along
      "update settings set company_name=$1, hide_delete_buttons = $2, tally_admin_enabled = $3, wa_user_enabled = $4, updated_at=now() where id='company'",
      "update settings set pdf_root_folder = $1, invoice_pdf_folder = $1 where id = 'company'",
      "select module_flags, hi_sec_pin from settings where id = 'company' and 1 = 0 and 'module_flags' = 'x'",
      "update settings set note = 'module_flags' where id = 'company'",
    ]) assert.equal(ok(role, text), true, `${role}: ${text}`);
  }
  // a restore starts with the whole-table delete; only an Administrator may send it, and only without a WHERE
  assert.equal(ok("ADMIN", "delete from audit_logs"), true);
  assert.equal(ok("ADMIN", "delete from audit_logs;"), true);
  assert.equal(ok("ADMIN", "delete from audit_logs where id = $1"), false);
  assert.equal(ok("ACCOUNTANT", "delete from audit_logs"), false);
  assert.equal(ok("SALES", "delete from audit_logs"), false);
  // SuperAdmin (the Developer's purge and Clear) is not limited
  for (const text of ["delete from audit_logs where created_at < now()", "update settings set module_flags = $1", "update audit_logs set notes = ''"]) {
    assert.equal(ok("SUPERADMIN", text), true, text);
  }
});

test("Fix 111: a stored party balance is only moved by an amount, never set to a figure", () => {
  for (const role of ["ACCOUNTANT", "SALES", "ADMIN"]) {
    for (const text of [
      "update customers set balance = balance + $1 where id = $2",
      "update customers set balance = balance - $1 where id = $2 and coalesce(balance, 0) + 0.02 >= $1",
      "update suppliers set balance = balance + $1 where id = $2",
      "update customers set balance = coalesce(balance, 0) - $1 where id = $2",
      "update customers set name = $1, phone1 = $2 where id = $3",
    ]) assert.equal(ok(role, text), true, `${role}: ${text}`);
    for (const text of [
      "update customers set balance = 0 where id = $1",
      "update customers set balance = $1 where id = $2",
      "update suppliers set balance = 5000 where id = $1",
      "update customers set name = $1, balance = $2 where id = $3",
      "update suppliers set balance = (select 1) where id = $1",
      "update customers set balance = balance where id = $1 returning balance",
      "UPDATE public.customers SET \"balance\" = 10 WHERE id = $1",
    ]) assert.equal(staffSqlGuard({ role, text }).rule, "balance", `${role}: ${text}`);
  }
  assert.equal(ok("SUPERADMIN", "update customers set balance = 0 where id = $1"), true);
});

test("Fix 111: only an administrator removes every row of an accounting table", () => {
  for (const role of ["ACCOUNTANT", "SALES"]) {
    for (const text of [
      "delete from invoices",
      "delete from invoices where true",
      "delete from receipts where 1 = 1",
      "delete from voucher_lines;",
      "with d as (delete from vouchers returning id) select * from d",
      "DELETE FROM public.customers",
    ]) assert.match(String(staffSqlGuard({ role, text }).rule), /^(wipe|journal)$/, `${role}: ${text}`);
    assert.equal(staffSqlGuard({ role, text: "delete from invoices" }).rule, "wipe");
    for (const text of [
      "delete from invoices where id = $1",
      "delete from invoice_items where invoice_id = $1",
      "delete from receipt_allocations where receipt_id = $1",
      "delete from tax_rates",
      "delete from price_memory",
    ]) assert.equal(ok(role, text), true, `${role}: ${text}`);
  }
  for (const role of ["ADMIN", "SUPERADMIN"]) assert.equal(ok(role, "delete from invoices"), true, role);
});


test("expense metadata writes are server-owned for staff, including in legacy SQL mode", () => {
  for (const role of ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"]) {
    for (const text of ["insert into expense_entry_preferences(user_id,cash_account) values ($1,$2)", "insert into expense_entry_groups(id) values ($1)", "update expense_entry_groups set name=$1 where id=$2", 'delete from "public"."expense_entry_requests" where id=$1', "with gone as (delete from expense_entry_groups returning id) select * from gone"]) {
      assert.equal(staffSqlGuard({role,text}).ok,false,`${role}: ${text}`);
      assert.equal(staffSqlGuard({role:"SUPERADMIN",text}).ok,true);
    }
  }
});


test("journal Admin grant can only be changed by Developer, including insert and upsert paths", () => {
  for (const text of [
    "update settings set admin_journal_edit_enabled=true where id='company'",
    "insert into settings(id,admin_journal_edit_enabled) values ('company',true)",
    "insert into settings(id) values ('company') on conflict(id) do update set admin_journal_edit_enabled=true",
  ]) {
    for (const role of ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"]) assert.equal(ok(role,text),false,role);
    assert.equal(ok("SUPERADMIN",text),true);
  }
});
