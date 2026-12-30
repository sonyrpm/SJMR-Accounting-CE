// Fix 702: the invoice form reads the full customer list again on window focus only when the customers fingerprint changed.
// The fingerprint covers every column of every customer row, so any edit (name, place, balance, active) or add/delete changes it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const masters = readFileSync("src/lib/server/masters.ts", "utf8");
const form = readFileSync("src/components/invoice-form.tsx", "utf8");
const manifest = readFileSync("desktop/server-fns-manifest.mjs", "utf8");
const stampBlock = masters.slice(masters.indexOf("export const customersStamp"), masters.indexOf("function isDuplicateKey"));
const STAMP = stampBlock.match(/"(select count\(\*\)[^"]+)"/)[1];

test("customersStamp is a read action that needs the customers view permission", () => {
  assert.match(stampBlock, /method: "GET", name: "masters.customersStamp"/);
  assert.match(stampBlock, /requireModule\(sql, context\.userId, "customers", "view"\)/);
  const reads = manifest.slice(manifest.indexOf("export const READ_NAMES"), manifest.indexOf("export const WRITE_NAMES"));
  assert.match(reads, /"masters\.customersStamp"/);
});

test("the invoice form checks the fingerprint on focus and always loads on open", () => {
  assert.match(form, /import \{ customersStamp, listCustomers, listItems \} from "@\/lib\/server\/masters"/);
  assert.match(form, /void loadCustomersIfChanged\(customersSeen, setCustomers, false\);/);
  assert.match(form, /void loadCustomersIfChanged\(customersSeen, setCustomers, true\);/);
  // no other place reads the full customer list (the recent-80 list is separate and unchanged)
  assert.equal((form.match(/listCustomers\(\{ data: \{ q: "" \} \}\)/g) || []).length, 1);
  const helper = form.slice(form.indexOf("function loadCustomersIfChanged"), form.indexOf("export function InvoiceForm"));
  assert.match(helper, /\.catch\(\(\) => ""\)/, "an older main PC without the fingerprint still reloads every time");
  assert.match(helper, /if \(!always && stamp && stamp === seen\.current\) return;/);
});

test("the fingerprint changes on any customer change and only then", async () => {
  const db = new PGlite();
  await db.exec(`create table customers (id text primary key, code text, name text, balance numeric, place_of_supply text, active boolean, updated_at timestamptz);
    insert into customers values ('a','C1','Acme',10.5,'AE-DU',true,'2026-01-01'),('b','C2','Beta',0,null,true,null);`);
  const stamp = async () => { const r = (await db.query(STAMP)).rows[0]; return `${r.n}:${r.stamp}`; };
  const s0 = await stamp();
  assert.equal(await stamp(), s0, "same rows, same fingerprint");
  const seen = new Set([s0]);
  for (const change of [
    "update customers set balance = 10.51 where id = 'a'",
    "update customers set name = 'Acme LLC' where id = 'a'",
    "update customers set place_of_supply = 'AE-SH' where id = 'b'",
    "update customers set active = false where id = 'b'",
    "insert into customers values ('c','C3','Gamma',0,null,true,null)",
    "delete from customers where id = 'c'",
  ]) {
    await db.exec(change);
    const s = await stamp();
    if (change.startsWith("delete")) continue; // back to an earlier set of rows is fine either way
    assert.ok(!seen.has(s), change);
    seen.add(s);
  }
  await db.exec("delete from customers");
  assert.equal(await stamp(), "0:");
  await db.close();
});
