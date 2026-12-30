import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { countedAmount, countedMoney, listShowSql, listTotal, readListShow, statusLabel } from "./list-show.ts";
import { ACTION_PT, clampPt, defaultPrefs, flexMinPt, mergePrefs, ptToPx, type ColLayout } from "./list-columns.ts";
import { matchesFilter, type DocFilter } from "./phone-list.ts";

const read = (file: string) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

test("Fix 859: the main PC finds the same documents as the buttons of the screen", async () => {
  const db = new PGlite();
  await db.exec("create table invoices (id text, status text, balance numeric, invoice_date date)");
  const today = "2026-12-22";
  const rows = [
    ["paid", "PAID", 0, "2026-01-01"], ["part-old", "PARTIALLY_PAID", 10, "2026-11-21"], ["part-30", "PARTIALLY_PAID", 10, "2026-11-22"],
    ["unpaid-new", "UNPAID", 5, "2026-12-20"], ["zero", "UNPAID", 0, "2026-01-01"], ["cancelled", "CANCELLED", 50, "2026-01-01"],
    ["draft", "DRAFT", 50, "2026-01-01"], ["lower", "partially_paid", 7, "2026-02-01"], ["credit", "UNPAID", -3, "2026-02-01"], ["no-status", null, 9, "2026-02-01"],
  ] as Array<[string, string | null, number, string]>;
  for (const row of rows) await db.query("insert into invoices values ($1, $2, $3, $4)", row);
  for (const show of ["unpaid", "overdue", "paid"] as DocFilter[]) {
    const clause = listShowSql(readListShow(show, today), "i", "invoice_date");
    const found = (await db.query<{ id: string }>(`select id from invoices i where ${clause} order by id`)).rows.map((row) => row.id);
    const screen = rows.filter(([, status, balance, date]) => matchesFilter({ status: status || "", balance, date }, show, today)).map(([id]) => id).sort();
    assert.deepEqual(found, screen, show);
  }
  assert.equal(listShowSql(readListShow("all", today), "i", "invoice_date"), "");
  assert.deepEqual(readListShow("overdue", "2026-12-22' or 1=1 --"), { show: "overdue", today: "2026-12-22" });
  assert.deepEqual(readListShow("overdue", "x' or 1=1"), { show: "", today: "" });
  assert.deepEqual(readListShow("1=1", today), { show: "", today: "" });
  await db.close();
});

test("Fix 859: the total line adds exactly and leaves cancelled documents and bounced cheques out", () => {
  const rows = [{ s: "PAID", a: 0.1 }, { s: "UNPAID", a: 0.2 }, { s: "CANCELLED", a: 1000 }];
  assert.deepEqual(listTotal(rows, (r) => countedAmount(r.s, r.a)), { sum: 0.3, skipped: 1 });
  assert.equal(countedAmount("DRAFT", 840), 840);
  assert.equal(countedMoney("BOUNCED", 50), null);
  assert.equal(countedMoney("CLEARED", 50), 50);
  assert.equal(countedMoney("", 50), 50);
  assert.deepEqual(["PARTIALLY_PAID", "PARTIALLY PAID", "PAID", "SENT", ""].map(statusLabel), ["Part paid", "Part paid", "Paid", "Sent", ""]);
});

/** The column widths written in a list screen (without the hidden and the optional e-invoice column). */
function widthsOf(file: string, extra: string[] = []) {
  const text = read(file);
  const cols: ColLayout[] = [];
  for (const m of text.matchAll(/key: "([a-z]+)",\s*label: "([^"]+)"([\s\S]*?)render:/g)) {
    const num = (name: string) => { const hit = m[3].match(new RegExp(`\\b${name}: (\\d+)`)); return hit ? Number(hit[1]) : undefined; };
    if (/hidden: true/.test(m[3]) || (m[1] === "einvoice" && !extra.includes("einvoice"))) continue;
    cols.push({ key: m[1], label: m[2], pt: num("pt"), minPt: num("minPt"), maxPt: num("maxPt"), oldPt: num("oldPt"), flex: /flex: true/.test(m[3]), lock: /lock: true/.test(m[3]) });
  }
  return cols;
}
const least = (cols: ColLayout[]) => defaultPrefs(cols).reduce((sum, pref) => {
  const col = cols.find((item) => item.key === pref.key)!;
  return sum + ptToPx(col.flex ? flexMinPt(col, pref.pt) : pref.pt);
}, 0);

test("Fix 859: every list fits the 1044 px beside the menu of a 1366 px screen, the menu column included", () => {
  for (const name of ["invoices", "purchases", "credit-notes", "debit-notes", "receipts", "vendor-payments", "quotations", "proformas", "delivery-notes", "purchase-orders"]) {
    const cols = widthsOf(`src/routes/_authed/${name}/index.tsx`, ["einvoice"]);
    assert.ok(cols.some((col) => col.key === "actions") && cols.some((col) => col.flex), `${name}: ${cols.map((col) => col.key)}`);
    assert.ok(least(cols) <= 1044, `${name}: ${least(cols)} px`);
  }
});

test("Fix 859: a width the user chose stays, an earlier default is replaced", () => {
  const cols = widthsOf("src/routes/_authed/invoices/index.tsx");
  const pt = (saved: unknown, key: string, manual = false) => mergePrefs(cols, saved, manual).find((pref) => pref.key === key)!.pt;
  assert.equal(pt([{ key: "actions", visible: true, pt: 140 }], "actions"), ACTION_PT);
  assert.equal(pt([{ key: "actions", visible: true, pt: 140 }], "actions", true), 140);
  assert.equal(pt([{ key: "actions", visible: true, pt: 200 }], "actions"), 200);
  assert.equal(pt([{ key: "total", visible: true, pt: 120 }], "total"), 105);
  assert.equal(pt([{ key: "total", visible: true, pt: 120 }], "total", true), 120);
  assert.equal(pt([{ key: "total", visible: true, pt: 150 }], "total"), 150);
  assert.equal(clampPt({ key: "actions", label: "Actions" }, 1), ACTION_PT);
  const name = cols.find((col) => col.flex)!;
  assert.equal(flexMinPt(name, 220), 120);
  assert.equal(flexMinPt(name, 300), 300);
});

test("Fix 859: the lists share one bar, and the invoice and bill lists ask the main PC when they are full", () => {
  for (const name of ["invoices", "purchases"]) {
    const page = read(`src/routes/_authed/${name}/index.tsx`);
    assert.match(page, /<ListFilter filter=\{filter\} onFilter=\{setFilter\} counts=\{full \? undefined : counts\}/);
    assert.match(page, /show: filter, today/);
    assert.match(page, /<PhoneFilterBar/);
    assert.match(page, /const full = all\.length >= LIST_LIMIT;/);
  }
  assert.match(read("src/lib/server/sales.ts"), /listShowSql\(data, "i", "invoice_date"\)/);
  assert.match(read("src/lib/server/purchases.ts"), /listShowSql\(data, "p", "purchase_date"\)/);
  assert.match(read("src/routes/_authed/receipts/index.tsx"), /countedMoney\(r\.pdcStatus, r\.amount\)/);
});
