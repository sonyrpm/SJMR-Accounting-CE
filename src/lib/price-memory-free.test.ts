import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { newCwTotalsStart } from "./print-paginate.ts";

const src = readFileSync(new URL("./server/price-memory.ts", import.meta.url), "utf8");

/** The real customer / supplier price queries from price-memory.ts (status helper replaced by a plain true). */
function queries(marker: string) {
  const out: string[] = [];
  const re = /`(select (?:ii|pi)\.unit_price[\s\S]*?limit 1)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) if (m[1].includes(marker)) out.push(m[1].replace(/\$\{deadStatusSql\("[ip]"\)\}/g, "true"));
  return out;
}

async function books() {
  const pg = new PGlite();
  await pg.waitReady;
  await pg.exec(`
    create table invoices (id text, customer_id text, invoice_date date, created_at timestamptz, journal_id text);
    create table invoice_items (id text, invoice_id text, item_id text, unit_price float8, unit_label text, unit_factor float8, sort_order int);
    create table purchases (id text, supplier_id text, purchase_date date, created_at timestamptz, journal_id text);
    create table purchase_items (id text, purchase_id text, item_id text, unit_price float8, unit_label text, unit_factor float8, sort_order int);
    create table vouchers (id text, reversed_by text, status text);
  `);
  return pg;
}

test("price memory skips FREE (0.00) lines whatever the line order (invoice 2026/88 case)", async () => {
  const qs = queries("invoice_items");
  assert.equal(qs.length, 2, "both customer price queries found");
  for (const order of [[["a", 250], ["b", 0]], [["b", 0], ["a", 250]]] as const) {
    const pg = await books();
    await pg.query("insert into invoices values ('inv88','cust','2026-10-10',now(),null)");
    for (const [i, [id, price]] of order.entries()) {
      await pg.query("insert into invoice_items values ($1,'inv88','S888',$2,'NOS',1,$3)", [id, price, i]);
    }
    for (const q of qs) {
      const params = q.includes("$3") ? ["cust", "S888", "NOS"] : ["cust", "S888"];
      const rows = (await pg.query<{ unit_price: number }>(q, params)).rows;
      assert.equal(rows[0]?.unit_price, 250, `order ${JSON.stringify(order)}`);
    }
  }
});

test("an item only ever given FREE has no remembered price (the item master price is used)", async () => {
  const pg = await books();
  await pg.query("insert into invoices values ('inv1','cust','2026-10-10',now(),null)");
  await pg.query("insert into invoice_items values ('x','inv1','GIFT',0,'',1,0)");
  for (const q of queries("invoice_items")) {
    const params = q.includes("$3") ? ["cust", "GIFT", ""] : ["cust", "GIFT"];
    assert.equal((await pg.query(q, params)).rows.length, 0);
  }
});

test("supplier price memory and both history lists skip 0.00 lines too", async () => {
  const pg = await books();
  await pg.query("insert into purchases values ('p1','sup','2026-10-10',now(),null)");
  await pg.query("insert into purchase_items values ('f','p1','S888',0,'',1,0)");
  await pg.query("insert into purchase_items values ('g','p1','S888',180,'',1,1)");
  for (const q of queries("purchase_items")) {
    const params = q.includes("$3") ? ["sup", "S888", ""] : ["sup", "S888"];
    assert.equal((await pg.query<{ unit_price: number }>(q, params)).rows[0]?.unit_price, 180);
  }
  assert.equal((src.match(/coalesce\((?:ii|pi)\.unit_price, 0\) > 0/g) || []).length, 6);
});

test("Fix 59b: New CW totals always start under the first column after Description (Qty), whatever the widths", () => {
  const cols = ["sn", "desc", "qty", "unitPrice", "amount", "vat", "totalAmount"];
  const widths = { sn: 6, desc: 32, qty: 8, unitPrice: 12, amount: 12, vat: 10, totalAmount: 10 };
  const labels = ["Subtotal", "Taxable", "VAT 5%", "Total"];
  assert.equal(newCwTotalsStart({ cols, widths, labels, amountText: "3,412.50", totalsFontPt: 11 }).start, 2);
  // changing the NET / VAT / GROSS widths does not move the start
  const custom = { ...widths, amount: 20, vat: 6, totalAmount: 16, desc: 20 };
  assert.equal(newCwTotalsStart({ cols, widths: custom, labels, amountText: "3,412.50", totalsFontPt: 11 }).start, 2);
  // no S.No / no GROSS: Description is first, Qty is next
  const noGross = ["desc", "qty", "unitPrice", "amount", "vat"];
  assert.equal(newCwTotalsStart({ cols: noGross, widths: { desc: 58, qty: 8, unitPrice: 12, amount: 12, vat: 10 }, labels, amountText: "4,410.00", totalsFontPt: 11 }).start, 1);
  // Qty hidden: the next visible column
  assert.equal(newCwTotalsStart({ cols: ["sn", "desc", "unitPrice", "amount"], widths: { sn: 6, desc: 70, unitPrice: 12, amount: 12 }, labels, amountText: "99,999,999.00", totalsFontPt: 14 }).start, 2);
  // never into Description
  assert.equal(newCwTotalsStart({ cols: ["sn", "desc", "amount"], widths: { sn: 6, desc: 84, amount: 10 }, labels, amountText: "99,999,999.00", totalsFontPt: 14 }).start, 2);
});
