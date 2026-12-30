import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { commitIncl, grossFromNet, netFromGross, rateShown, setInclRate2dp, toggleIncl } from "./incl-vat.ts";
import { lineAmount } from "./money.ts";
import { CUSTOMER_ITEM_IDS_SQL, SUPPLIER_ITEM_IDS_SQL, emptyItemList, itemsForParty, partyItemsOn } from "./party-items.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

async function books() {
  const db = new PGlite();
  const dir = join(ROOT, "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, file), "utf8"));
  return db;
}

test("the short item list keeps the server order, drops items that no longer exist, and is left out when there is nothing to show", () => {
  const catalog = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(itemsForParty(["c", "x", "a"], catalog).map((r) => r.id), ["c", "a"]);
  assert.equal(emptyItemList(false, ["a"], catalog), undefined, "switch off: every item is listed");
  assert.equal(emptyItemList(true, [], catalog), undefined, "no history: every item is listed");
  assert.equal(emptyItemList(true, ["x"], catalog), undefined, "history of deleted items only: every item is listed");
  assert.deepEqual(emptyItemList(true, ["b", "a"], catalog)?.map((r) => r.id), ["b", "a"]);
  assert.equal(partyItemsOn({ smart_item_lists: false }), false);
  assert.equal(partyItemsOn({ smart_item_lists: true }), true);
  assert.equal(partyItemsOn(undefined), true, "on unless the company switched it off");
});

test("customer side: items the customer was invoiced, latest invoice first, cancelled invoices and other customers left out", async () => {
  const db = await books();
  for (const [id, name] of [["c1", "Alpha"], ["c2", "Bravo"]] as const) await db.query("insert into customers (id, customer_code, name) values ($1, $2, $3)", [id, `C-${id}`, name]);
  for (const id of ["i1", "i2", "i3", "i4"]) await db.query("insert into items (id, name) values ($1, $1)", [id]);
  const inv = (id: string, cust: string, date: string, status: string) =>
    db.query("insert into invoices (id, invoice_no, invoice_date, customer_id, status, created_at) values ($1, $1, $2, $3, $4, $5)", [id, date, cust, status, `${date}T08:00:00Z`]);
  await inv("v1", "c1", "2026-10-01", "POSTED");
  await inv("v2", "c1", "2026-10-10", "POSTED");
  await inv("v3", "c1", "2026-10-20", "CANCELLED");
  await inv("v4", "c2", "2026-10-25", "POSTED");
  const line = (inv: string, item: string, n: number) =>
    db.query("insert into invoice_items (id, invoice_id, item_id, description, quantity, unit_price, amount, sort_order) values ($1, $2, $3, $3, 1, 5, 5, $4)", [`${inv}-${item}-${n}`, inv, item, n]);
  await line("v1", "i1", 0);
  await line("v1", "i2", 1);
  await line("v2", "i2", 0);
  await line("v3", "i3", 0);
  await line("v4", "i4", 0);
  const ids = (await db.query<{ item_id: string }>(CUSTOMER_ITEM_IDS_SQL, ["c1"])).rows.map((r) => r.item_id);
  assert.deepEqual(ids, ["i2", "i1"], "i2 was on the latest live invoice; the cancelled invoice item and Bravo's item are not listed");
  assert.deepEqual((await db.query(CUSTOMER_ITEM_IDS_SQL, ["nobody"])).rows, []);
});

test("vendor side: items the vendor billed us, latest bill first", async () => {
  const db = await books();
  await db.query("insert into suppliers (id, supplier_code, name) values ('s1', 'S-1', 'Metro')");
  for (const id of ["i1", "i2"]) await db.query("insert into items (id, name) values ($1, $1)", [id]);
  await db.query("insert into purchases (id, purchase_no, purchase_date, supplier_id, status, created_at) values ('p1', 'p1', '2026-09-01', 's1', 'POSTED', '2026-09-01T08:00:00Z')");
  await db.query("insert into purchases (id, purchase_no, purchase_date, supplier_id, status, created_at) values ('p2', 'p2', '2026-10-05', 's1', 'POSTED', '2026-10-05T08:00:00Z')");
  await db.query("insert into purchase_items (id, purchase_id, item_id, description, quantity, unit_price, amount) values ('l1', 'p1', 'i1', 'i1', 1, 5, 5)");
  await db.query("insert into purchase_items (id, purchase_id, item_id, description, quantity, unit_price, amount) values ('l2', 'p2', 'i2', 'i2', 1, 5, 5)");
  assert.deepEqual((await db.query<{ item_id: string }>(SUPPLIER_ITEM_IDS_SQL, ["s1"])).rows.map((r) => r.item_id), ["i2", "i1"]);
});

test("the switch is a column on every company, on by default, and old books get it too", async () => {
  const db = await books();
  await db.query("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
  const r = await db.query<{ smart_item_lists: boolean }>("select smart_item_lists from settings where id = 'company'");
  assert.equal(r.rows[0]!.smart_item_lists, true);
  assert.match(read("src/lib/books-repair.ts"), /add column if not exists smart_item_lists boolean not null default true/);
  const settings = read("src/routes/_authed/settings.tsx");
  const inventory = settings.slice(settings.indexOf('section === "inventory"'), settings.indexOf('section === "inventory"') + 4000);
  assert.match(inventory, /smart_item_lists/, "the switch is on the Inventory tab of Settings");
  assert.match(read("src/lib/server/masters.ts"), /typeof data\.smart_item_lists === "boolean"/);
  assert.match(read("src/lib/server/helpers.ts"), /smart_item_lists: row\.smart_item_lists !== false/);
});

test("the item boxes of the sales and purchase forms use the short list; the action is a main-PC reading action", () => {
  const sales = read("src/components/invoice-form.tsx");
  assert.match(sales, /emptyItems=\{boughtItems\}/);
  assert.match(sales, /partyItemIds\(\{ data: \{ side: "customer", partyId: form\.customerId \} \}\)/);
  const purchase = read("src/components/purchase-form.tsx");
  assert.equal(purchase.split("emptyItems={boughtItems}").length - 1, 3, "the new line table plus the classic order line and bill line boxes");
  assert.match(purchase, /partyItemIds\(\{ data: \{ side: "supplier", partyId: supplierId \} \}\)/);
  assert.match(read("src/components/search-select.tsx"), /emptyNote && emptyItems && !typed/);
  assert.match(read("desktop/server-fns-manifest.mjs"), /"price-memory\.partyItemIds"/);
  assert.match(read("src/lib/server/price-memory.ts"), /name: "price-memory\.partyItemIds"/);
});

test("sales form header: only customer, number and date show; every other header field sits in a More details group that starts closed", () => {
  const src = read("src/components/invoice-form.tsx");
  const head = src.slice(src.indexOf('<Card data-form-head="">'), src.indexOf("{priceMemory || billingNote ? ("));
  const beforeMore = head.slice(0, head.indexOf("data-more-details"));
  for (const part of ["{fNo}", "{fDate}", "{customerPicker}"]) assert.ok(beforeMore.includes(part), `${part} stays on top`);
  for (const part of ["{fPo}", "{fTax}", "{fPlaceInv}", "{fPlaceOther}", "{fSupply}", "{fSlot3}", "{refProformaField}", "refQuotationField", "{termsArea}"]) {
    assert.ok(!beforeMore.includes(part), `${part} is not on top`);
    assert.ok(head.includes(part), `${part} is inside More details`);
  }
  assert.match(src, /const \[headerMore, setHeaderMore\] = useState\(false\)/);
  assert.match(src, /setPlaceNeed\(true\); setHeaderMore\(true\)/, "a refused save for the place of supply opens the group so the field is visible");
});

test("Price includes VAT is a compact tick beside the Rate box of each line, ticked while on; the recent documents list is a closed group", () => {
  const src = read("src/components/invoice-form.tsx");
  const rate = src.slice(src.indexOf('data-cell="rate"'), src.indexOf('data-cell="incl"'));
  assert.match(rate, /data-incl-vat=""/);
  assert.match(rate, /checked=\{Boolean\(it\.priceIncludesVat \|\| it\.inclTick\)\}/);
  assert.match(rate, /setLineIncl\(it\.id, e\.target\.checked\)/, "every line has its own tick, beside its Rate box");
  assert.ok(rate.indexOf("doc-rate-wrap") < rate.indexOf("data-incl-vat"), "the tick comes after the Rate box, on the same row");
  assert.ok(!src.includes("data-incl-all"), "no tick in the column head");
  const details = src.slice(src.indexOf('data-line-detail={it.id}'), src.indexOf('data-line-detail={it.id}') + 900);
  assert.ok(!details.includes("Price includes VAT"), "no longer buried in the line Details");
  const memory = read("src/components/price-memory.tsx");
  assert.match(memory, /const \[recentOpen, setRecentOpen\] = useState\(false\)/);
  assert.match(memory, /recentOpen \? <ResizableListTable/);
  assert.equal(memory.split("recentOpen ?").length - 1, 2, "one recent list and its arrow, both behind the closed group");
  assert.match(memory, /setRecentOpen\(false\);\s+setReplaceAsk\(null\);\s+setRows\(\[\]\)/, "a new party closes it again");
});

test("incl. VAT tick: 100 becomes 95.24 at once, back to 100.00 when unticked, and qty x rate still adds up to the quoted price", (t) => {
  // Fix 411: this is the earlier 4-decimal rule, now the company switch's Off; On (the default) is covered by fix411.test.ts
  setInclRate2dp(false);
  t.after(() => setInclRate2dp(null));
  const f = 0.05;
  assert.equal(netFromGross(100, f), 95.2381);
  assert.equal(rateShown(95.2381, true), 95.24, "the box shows 2 decimals, the line keeps the exact rate");
  const on = toggleIncl({ unitPrice: 100 }, true, f);
  assert.deepEqual(on, { unitPrice: 95.2381, inclTick: true, inclDirty: false });
  const off = toggleIncl({ unitPrice: 95.2381, inclTick: true, inclDirty: false }, false, f);
  assert.deepEqual(off, { unitPrice: 100, inclTick: false, inclDirty: false });
  assert.equal(grossFromNet(95.2381, f), 100);
  // three pieces at 100 incl. VAT = 300.00 in total, not 300.01 (the rounded 95.24 x 3 would give 285.72 + 14.29)
  const calc = lineAmount(3, 95.2381, false, f);
  assert.equal(calc.amount + calc.vatAmount, 300);
  // a price typed while the tick is on is converted once, when the box is left (and counts as inclusive until then)
  assert.equal(commitIncl({ unitPrice: 210, inclTick: true, inclDirty: false }, f), null);
  assert.deepEqual(commitIncl({ unitPrice: 210, inclTick: true, inclDirty: true }, f), { unitPrice: 200, inclDirty: false });
  assert.deepEqual(toggleIncl({ unitPrice: 105, inclTick: true, inclDirty: true }, false, f), { inclTick: false, inclDirty: false }, "unticking a typed, unconverted price keeps what was typed");
  // a line saved with the older 'price includes VAT' flag keeps that behaviour
  assert.deepEqual(toggleIncl({ unitPrice: 100, priceIncludesVat: true }, false, f), { priceIncludesVat: false });
  const src = read("src/components/invoice-form.tsx");
  assert.match(src, /onBlur=\{\(\) => commitLineIncl\(it\.id\)\}/);
  // Fix 411: a typed, unconverted price is converted by inclLineAmount / netFromGross (the company switch), so Save right after typing is right
  assert.match(src, /inclLineAmount\(next, lineFraction\(next, vatFraction, rates\), (keepGross|inclKeepsGross\(\))\)/, "Fix 487: VAT countries keep the gross (keepGross); India GST still converts");
  assert.match(src, /unitPrice: gross && part \? part\.unitPrice : i\.inclDirty && !i\.priceIncludesVat \? netFromGross\(/, "Fix 487: an inclusive line in a VAT country sends the split's net price");
});
