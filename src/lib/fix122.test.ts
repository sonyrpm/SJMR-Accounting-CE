import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { balanceText, labelWithBalance, partyListsOn } from "./party-lists.ts";
import { OWING_CUSTOMERS_SQL, OWING_SUPPLIERS_SQL, RECENT_CUSTOMERS_SQL, RECENT_SUPPLIERS_SQL } from "./party-list-sql.ts";
import { defaultsForRole, hasPerm, stringifyPermissions } from "./permissions.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

async function books() {
  const db = new PGlite();
  const dir = join(ROOT, "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, file), "utf8"));
  return db;
}

test("customers: 'recent' lists only customers with an invoice, latest invoice first; 'owing' every balance other than zero (debit or credit); typing is not touched", async () => {
  const db = await books();
  for (const [id, name, bal] of [["c1", "Alpha", 100], ["c2", "Bravo", 0], ["c3", "Charlie", 50.25], ["c4", "Delta", -20], ["c5", "Echo", 0.0001]] as const) {
    await db.query("insert into customers (id, customer_code, name, balance) values ($1, $2, $3, $4)", [id, `C-${id}`, name, bal]);
  }
  // Alpha invoiced on the 1st, Charlie on the 10th, Delta twice (10th earlier, 12th latest); Bravo and Echo never
  const inv = (id: string, cust: string, date: string, created: string) =>
    db.query("insert into invoices (id, invoice_no, invoice_date, customer_id, created_at) values ($1, $2, $3, $4, $5)", [id, id, date, cust, created]);
  await inv("i1", "c1", "2026-10-01", "2026-10-01T08:00:00Z");
  await inv("i2", "c3", "2026-10-10", "2026-10-10T08:00:00Z");
  await inv("i3", "c4", "2026-10-10", "2026-10-10T09:00:00Z");
  await inv("i4", "c4", "2026-10-12", "2026-10-12T08:00:00Z");
  const recent = (await db.query<{ name: string }>(RECENT_CUSTOMERS_SQL)).rows.map((r) => r.name);
  assert.deepEqual(recent, ["Delta", "Charlie", "Alpha"], "latest bill first, never-invoiced customers left out");
  const owing = (await db.query<{ name: string }>(OWING_CUSTOMERS_SQL)).rows.map((r) => r.name);
  assert.deepEqual(owing, ["Alpha", "Charlie", "Delta"], "any balance other than zero, by name: the credit balance of Delta is included; 0 and 0.0001 are left out");
  const all = (await db.query<{ name: string }>("select name from customers order by name")).rows.length;
  assert.equal(all, 5, "the full list still has everyone");
});

test("vendors: 'recent' lists only vendors with a bill, latest bill first; 'owing' every balance other than zero (payable or advance paid)", async () => {
  const db = await books();
  for (const [id, name, bal] of [["s1", "Metro", 300], ["s2", "Nile", 0], ["s3", "Orbit", 12], ["s4", "Pearl", -45]] as const) {
    await db.query("insert into suppliers (id, supplier_code, name, balance) values ($1, $2, $3, $4)", [id, `S-${id}`, name, bal]);
  }
  const bill = (id: string, sup: string, date: string) =>
    db.query("insert into purchases (id, purchase_no, purchase_date, supplier_id) values ($1, $2, $3, $4)", [id, id, date, sup]);
  await bill("p1", "s1", "2026-09-01");
  await bill("p2", "s3", "2026-10-05");
  assert.deepEqual((await db.query<{ name: string }>(RECENT_SUPPLIERS_SQL)).rows.map((r) => r.name), ["Orbit", "Metro"]);
  assert.deepEqual((await db.query<{ name: string }>(OWING_SUPPLIERS_SQL)).rows.map((r) => r.name), ["Metro", "Orbit", "Pearl"], "the advance paid to Pearl (-45) is included");
});

test("the switch is a column on every company, on by default", async () => {
  const db = await books();
  await db.query("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
  const r = await db.query<{ smart_party_lists: boolean }>("select smart_party_lists from settings where id = 'company'");
  assert.equal(r.rows[0]!.smart_party_lists, true);
  assert.match(read("src/lib/books-repair.ts"), /add column if not exists smart_party_lists boolean not null default true/, "old books get it too");
});

test("names with balances: the text, the plain option label, and the company + user switch", () => {
  assert.equal(balanceText(1234.5), "1,234.50");
  assert.equal(balanceText(-20), "-20.00");
  assert.equal(balanceText(0), "0.00");
  assert.equal(balanceText("abc"), "");
  assert.equal(labelWithBalance("CA134 · Alpha", 99.5, true), "CA134 · Alpha (99.50)");
  assert.equal(labelWithBalance("CA134 · Alpha", 99.5, false), "CA134 · Alpha");
  assert.equal(partyListsOn({ smart_party_lists: true }, true), true);
  assert.equal(partyListsOn({}, true), true, "an old settings row without the column reads as on");
  assert.equal(partyListsOn({ smart_party_lists: false }, true), false, "the administrator switch off");
  assert.equal(partyListsOn({ smart_party_lists: true }, false), false, "the user's tick off");
});

test("user permission: on for everyone until the administrator unticks it for one user; an administrator always has it", () => {
  assert.equal(hasPerm(null, "partyLists", "view", "SALES"), true);
  assert.equal(hasPerm(stringifyPermissions({ ...defaultsForRole("SALES") }), "partyLists", "view", "SALES"), true);
  const off = stringifyPermissions({ ...defaultsForRole("SALES"), partyLists: { view: false, add: false, edit: false, delete: false } });
  assert.equal(hasPerm(off, "partyLists", "view", "SALES"), false);
  assert.equal(hasPerm(off, "partyLists", "view", "ACCOUNTANT"), false);
  assert.equal(hasPerm(off, "partyLists", "view", "ADMIN"), true);
  assert.equal(hasPerm(off, "partyLists", "view", "SUPERADMIN"), true);
  // an older saved permission set without the key keeps the lists
  assert.equal(hasPerm(JSON.stringify({ invoices: { view: true, add: true, edit: true, delete: false } }), "partyLists", "view", "SALES"), true);
});

test("wiring: server modes, screens, the company switch and the Users tick", () => {
  const masters = read("src/lib/server/masters.ts");
  assert.match(masters, /if \(!q && data\.mode && \(await smartPartyLists\(sql, staff\)\)\)/, "typing never changes the list");
  assert.match(masters, /Only an administrator can change the smart name lists/);
  assert.match(masters, /smart_party_lists = \$\{params\.length\}|sets\.push\(`smart_party_lists = \$/);
  const invoice = read("src/components/invoice-form.tsx");
  assert.match(invoice, /mode: "recent", limit: 80/);
  assert.match(invoice, /emptyItems=\{partyListsOn\(settings, can\("partyLists", "view"\)\) \? recentCustomers : undefined\}/);
  assert.match(read("src/components/purchase-form.tsx"), /emptyItems=\{partyListsOn\(settings, can\("partyLists", "view"\)\) \? recentSuppliers : undefined\}/);
  assert.match(read("src/routes/_authed/receipts/new.tsx"), /emptyMode="owing"/);
  assert.match(read("src/routes/_authed/vendor-payments/new.tsx"), /emptyMode="owing"/);
  assert.match(read("src/components/party-search.tsx"), /!q\.trim\(\) && emptyMode \? emptyMode : ""/);
  // Fix 928: the page "Admin settings" had only links and is gone; the switch is under Users & access > Company switches
  assert.match(read("src/components/users-access/switches-tab.tsx"), /box\("smart_party_lists", smart, "Smart name lists", isAdmin\)/);
  assert.match(read("src/lib/settings-navigation.ts"), /admin: \{ href: "\/users\?tab=switches" \}/, "the old link opens it");
  // Fix 765: the per-person tick is a special power of the people editor
  assert.match(read("src/lib/access-levels.ts"), /Smart name lists/);
  const select = read("src/components/search-select.tsx");
  assert.match(select, /if \(!s && emptyItems\) return first\(emptyItems\)\.slice\(0, 80\)/);
});
