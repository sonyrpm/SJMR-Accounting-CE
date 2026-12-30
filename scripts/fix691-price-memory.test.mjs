// Fix 691: price memory keeps the VAT-inclusive price. A sales line saved with the incl. VAT tick (unit_price_incl) is
// remembered as typed (250.00) and comes back with the tick on, so 1 x 250.00 incl. at 5% is 238.10 + 11.90 = 250.00 again
// (before: the net 238.10 came back with the tick off, giving 238.10 + 11.91 = 250.01). Exclusive lines and old rows
// (unit_price_incl null, or books without the column) behave as before.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const root = path.resolve(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const server = read("src/lib/server/price-memory.ts");
const form = read("src/components/invoice-form.tsx");
const panel = read("src/components/price-memory.tsx");
const { splitInclusive } = await import("../src/lib/incl-vat-split.ts");
const { documentVat } = await import("../src/lib/tax-options.ts");
const { inclGrossLine, inclKeepsGross } = await import("../src/lib/incl-vat.ts");
const { setActiveRegime } = await import("../src/lib/tax/meta.ts");

const INCL_SQL = "(to_jsonb(ii)->>'unit_price_incl')::float8 as unit_price_incl";

/** The real customer price queries (unit and no unit) and the customer history query, with the status helper made true. */
function customerQueries() {
  const out = [];
  const re = /`(select (?:distinct on \(ii\.item_id\)\s+)?ii\.(?:unit_price|item_id)[\s\S]*?)`/g;
  let m;
  while ((m = re.exec(server))) if (m[1].includes("invoice_items")) out.push(m[1].replace(/\$\{deadStatusSql\("[ip]"\)\}/g, "true"));
  return out;
}

async function books({ withColumn = true } = {}) {
  const pg = new PGlite();
  await pg.waitReady;
  await pg.exec(`
    create table invoices (id text, customer_id text, invoice_date date, created_at timestamptz, journal_id text, invoice_no text, status text);
    create table invoice_items (id text, invoice_id text, item_id text, description text, unit_price float8, unit_label text, unit_factor float8, sort_order int);
    create table vouchers (id text, reversed_by text, status text);
  `);
  if (withColumn) await pg.exec("alter table invoice_items add column unit_price_incl float8");
  return pg;
}

async function addLine(pg, { inv, item, price, incl, date = "2026-12-01", withColumn = true, sort = 0 }) {
  await pg.query("insert into invoices values ($1,'cust',$2,now(),null,$1,null) on conflict do nothing", [inv, date]).catch(() => {});
  if (withColumn) await pg.query("insert into invoice_items (id, invoice_id, item_id, description, unit_price, unit_label, unit_factor, sort_order, unit_price_incl) values ($1,$2,$3,$3,$4,'NOS',1,$5,$6)", [`${inv}-${item}`, inv, item, price, sort, incl]);
  else await pg.query("insert into invoice_items (id, invoice_id, item_id, description, unit_price, unit_label, unit_factor, sort_order) values ($1,$2,$3,$3,$4,'NOS',1,$5)", [`${inv}-${item}`, inv, item, price, sort]);
}

/** What latestCustomerPrice answers for a row: price, priceIncl and inclusive (price-memory.ts priceReply). */
function reply(row) {
  const incl = row && row.unit_price_incl != null ? Number(row.unit_price_incl) : null;
  return { price: row ? Number(row.unit_price) : null, priceIncl: incl, inclusive: incl !== null };
}

/** What the invoice form does when the item is picked (invoice-form.tsx pickSalesItem, Fix 691). */
function applyPick(hit) {
  const keepGross = inclKeepsGross();
  const rememberedIncl = hit.price != null && keepGross && hit.priceIncl != null ? hit.priceIncl : null;
  return { unitPrice: rememberedIncl ?? hit.price, priceIncludesVat: false, ...(keepGross ? { inclTick: rememberedIncl != null, inclDirty: false } : {}) };
}

function totalsOf(line) {
  const split = splitInclusive([{ quantity: 1, unitPrice: line.unitPrice, rate: 0.05, unitPriceIncl: inclGrossLine(line) ? line.unitPrice : null }], {});
  if (split) return [split.subtotal, split.vatAmount, split.totalAmount];
  const t = documentVat([{ amount: line.unitPrice, rate: 0.05 }], 0, "STANDARD", "sale", { lineVat: false });
  return [t.subtotal, t.vatAmount, t.totalAmount];
}

test("the server reads unit_price_incl and says whether the remembered line was inclusive", () => {
  assert.ok(server.includes(INCL_SQL), "the inclusive price column is read");
  assert.match(INCL_SQL, /to_jsonb\(ii\)->>'unit_price_incl'/);
  const qs = customerQueries();
  assert.equal(qs.length, 3, "two customer price queries and the customer history query");
  for (const q of qs) assert.ok(q.includes("unit_price_incl"), q);
  assert.match(server, /inclusive: incl !== null/);
  assert.match(server, /priceIncl: inclPriceOf\(r\)/);
  // purchases are unchanged: the supplier queries do not read an inclusive price
  for (const m of server.matchAll(/`select (?:distinct on \(pi\.item_id\)\s+)?pi\.[\s\S]*?`/g)) assert.ok(!m[0].includes("unit_price_incl"));
});

test("1 x 250.00 incl. is remembered as 250.00 and comes back ticked: 238.10 + 11.90 = 250.00", async () => {
  setActiveRegime("AE");
  const saved = splitInclusive([{ quantity: 1, unitPrice: 250, unitPriceIncl: 250, rate: 0.05 }], {}) ;
  assert.deepEqual([saved.subtotal, saved.vatAmount, saved.totalAmount], [238.1, 11.9, 250]);
  const pg = await books();
  await pg.query("insert into invoices values ('i1','cust','2026-12-01',now(),null,'1',null)");
  await addLine(pg, { inv: "i1", item: "PUMP", price: saved.lines[0].unitPrice, incl: 250 });
  for (const q of customerQueries()) {
    const params = q.includes("$3") ? ["cust", "PUMP", "NOS"] : ["cust", "PUMP"];
    if (q.includes("distinct on")) continue;
    const row = (await pg.query(q, params)).rows[0];
    const hit = reply(row);
    assert.deepEqual([hit.price, hit.priceIncl, hit.inclusive], [238.1, 250, true]);
    const line = applyPick(hit);
    assert.equal(line.unitPrice, 250);
    assert.equal(line.inclTick, true);
    assert.deepEqual(totalsOf(line), [238.1, 11.9, 250]);
    // the old behaviour, for the record: net 238.10 without the tick gives 250.01
    assert.deepEqual(totalsOf({ unitPrice: hit.price }), [238.1, 11.91, 250.01]);
  }
  // history list (load items from earlier invoices)
  const hist = customerQueries().find((q) => q.includes("distinct on"));
  const h = (await pg.query(hist, ["cust"])).rows[0];
  assert.equal(Number(h.unit_price_incl), 250);
  const loaded = { unitPrice: Number(h.unit_price_incl), inclTick: true, inclDirty: false };
  assert.deepEqual(totalsOf(loaded), [238.1, 11.9, 250]);
  await pg.close();
});

test("an exclusive remembered line is unchanged", async () => {
  setActiveRegime("AE");
  const pg = await books();
  await pg.query("insert into invoices values ('i2','cust','2026-12-01',now(),null,'2',null)");
  await addLine(pg, { inv: "i2", item: "PIPE", price: 238.1, incl: null });
  for (const q of customerQueries()) {
    if (q.includes("distinct on")) continue;
    const params = q.includes("$3") ? ["cust", "PIPE", "NOS"] : ["cust", "PIPE"];
    const hit = reply((await pg.query(q, params)).rows[0]);
    assert.deepEqual([hit.price, hit.priceIncl, hit.inclusive], [238.1, null, false]);
    const line = applyPick(hit);
    assert.equal(line.unitPrice, 238.1);
    assert.equal(line.inclTick, false);
    assert.deepEqual(totalsOf(line), [238.1, 11.91, 250.01]);
  }
  await pg.close();
});

test("legacy rows (unit_price_incl null) and books without the column keep the old behaviour", async () => {
  setActiveRegime("AE");
  const pg = await books({ withColumn: false });
  await pg.query("insert into invoices values ('i3','cust','2026-11-01',now(),null,'3',null)");
  await addLine(pg, { inv: "i3", item: "OLD", price: 100, incl: null, withColumn: false });
  for (const q of customerQueries()) {
    const params = q.includes("distinct on") ? ["cust"] : q.includes("$3") ? ["cust", "OLD", "NOS"] : ["cust", "OLD"];
    const row = (await pg.query(q, params)).rows[0];
    assert.ok(row, "query runs on books without unit_price_incl");
    assert.equal(row.unit_price_incl ?? null, null);
    if (!q.includes("distinct on")) {
      const line = applyPick(reply(row));
      assert.equal(line.unitPrice, 100);
      assert.equal(line.inclTick, false);
    }
  }
  await pg.close();
});

test("the invoice form and the history panel restore the tick and the typed gross only for inclusive lines", () => {
  assert.match(form, /if \(keepGross && hit\.priceIncl != null\) rememberedIncl = hit\.priceIncl;/);
  assert.match(form, /unitPrice: rememberedIncl \?\? unitPrice,/);
  assert.match(form, /\.\.\.\(keepGross \? \{ inclTick: rememberedIncl != null, inclDirty: false \} : \{\}\),/);
  assert.match(panel, /sales && inclKeepsGross\(\) && row\.priceIncl != null\s*\?\s*\{ unitPrice: row\.priceIncl, inclTick: true, inclDirty: false \}\s*:\s*\{ unitPrice: row\.price \}/);
  setActiveRegime("IN");
  assert.equal(inclKeepsGross(), false, "India GST keeps the old behaviour");
  setActiveRegime("AE");
});
