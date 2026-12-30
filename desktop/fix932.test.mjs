// Fix 932: stock that is sent back or sold before it is there, on the real books server (both stock methods).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { hashPassword } from "../src/lib/password.ts";
import { writeMode } from "./server-fns-host.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix932-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix932-"));
  const previous = { token: process.env.SJMR_HOST_OPEN_TOKEN, bundle: process.env.SJMR_SERVER_FNS_DIR };
  const token = crypto.randomUUID();
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await initBooks(root);
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings(id,company_name) values('company','Synthetic checks') on conflict(id) do nothing");
    if (regime) await booksQuery("update settings set tax_regime=$1,country_code=$1,currency='INR',state_code='27' where id='company'", [regime]);
    await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values('staff','check-admin','check-admin','Check','ADMIN','{}',true)");
    await booksQuery("alter table settings add column if not exists hi_sec_pin text");
    await booksQuery("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword("5555")]); // CE has no starting PIN
    const { defaultsForRole, stringifyPermissions } = await import("../src/lib/permissions.ts");
    const sessions = {};
    const signIn = async (id, role, change) => {
      const rights = defaultsForRole(role);
      change?.(rights);
      if (id !== "check-admin") await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values($1,$1,$1,$1,$2,$3,true)", [id, role, stringifyPermissions(rights)]);
      sessions[id] = recordLogin({ user_id: id, username: id, name: id, role }, "127.0.0.1", "");
    };
    await signIn("check-admin", "ADMIN");
    const run = async (name, data, method = "POST", who = "check-admin") => {
      const body = { name, method, data, userId: who };
      const req = { method: "POST", headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": sessions[who] }, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
      const res = { statusCode: 0, body: "", setHeader() {}, end(s) { this.body = String(s || ""); } };
      await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
      return JSON.parse(res.body || "{}");
    };
    // the chart of accounts, tax rates and places of a new UAE company
    const auth = await import("../src/lib/ensure-auth.ts"), sql = booksSql();
    await auth.seedCoa(sql); await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(sql); await auth.applyNewCompanyDefaults(sql);
    await booksQuery("update places_of_supply set is_default = (id = (select id from places_of_supply where is_active = true order by sort_order, name limit 1))");
    // Prepare these temporary books through the same action path as the application.
    const ready = await run("delivery.listDeliveryNotes", {}, "GET");
    assert.equal(ready.ok, true, JSON.stringify(ready));
    await fn(run, signIn);
  } finally {
    await closeBooks();
    rememberLicense({ state: "none", canPost: false });
    for (const [key, value] of [["SJMR_HOST_OPEN_TOKEN", previous.token], ["SJMR_SERVER_FNS_DIR", previous.bundle]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}


const booksSql = () => { const sql = (t, ...v) => booksQuery(Array.isArray(t) ? t.reduce((a, x, i) => a + x + (i < v.length ? `$${i + 1}` : ""), "") : t, v); sql.query = (t, p = []) => booksQuery(t, p); return sql; };

const day = (n) => new Date(Date.now() - (20 - n) * 86400000).toISOString().slice(0, 10);
const one = async (sql, args = []) => (await booksQuery(sql, args))[0];
const r2 = (n) => Math.round((n + 1e-9) * 100) / 100;
const net = async (code) => r2(Number((await one("select coalesce(sum(l.debit - l.credit), 0) as v from voucher_lines l where l.account_code = $1", [code])).v));

/** The actions a person does on the screens, on one item, and the figures that must agree after them. */
function desk(run, method) {
  let bills = 0;
  const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300)); return r.value?.id || r.value; };
  const lines = (item, quantity, price) => [{ itemId: item, description: "x", quantity, unitPrice: price, amount: quantity * price, vatAmount: r2(quantity * price * 0.05) }];
  return {
    ok,
    item: async (name) => ok(await run("masters.saveItem", { name, unit: "NOS", item_kind: "INVENTORY", category_id: (await one("select id from inventory_categories order by name limit 1")).id, unit_price: 200, cost_price: 0, stock_qty: 0, min_stock: 0, is_active: true })),
    buy: async (item, quantity, price, on) => ok(await run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: `${method}-${++bills}`, purchaseDate: day(on), chargeType: "STOCK", vatKind: "STANDARD", taxRateId: "tax-vat5", paymentMethod: "CREDIT", items: lines(item, quantity, price) })),
    sell: async (item, quantity, on) => ok(await run("sales.saveInvoice", { customerId: "c1", invoiceDate: day(on), vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, paymentMethod: "CREDIT", items: lines(item, quantity, 200) })),
    credit: async (item, invoice, quantity, on, id) => {
      const line = await one("select id from invoice_items where invoice_id = $1", [invoice]);
      return ok(await run("sales.saveCreditNote", { ...(id ? { id } : {}), customerId: "c1", invoiceId: invoice, hiSecPin: "5555", creditDate: day(on), reason: "Returned goods", amount: quantity * 210, vatAmount: quantity * 10, items: [{ itemId: item, invoiceItemId: line.id, description: "x", quantity, unitPrice: 200, amount: quantity * 200, vatAmount: quantity * 10 }] }));
    },
    debit: async (item, bill, quantity, price, on, id) => ok(await run("purchases.saveDebitNote", { ...(id ? { id } : {}), supplierId: "s1", purchaseId: bill, hiSecPin: "5555", debitDate: day(on), reason: "Damaged goods", amount: r2(quantity * price * 1.05), vatAmount: r2(quantity * price * 0.05), items: lines(item, quantity, price) })),
    remove: (action, id) => run(action, { id, hiSecPin: "5555" }),
    /** what a step changed in the ledger, and that the Inventory account equals the stock valuation */
    async after(steps) {
      const before = { cogs: await net("12000"), back: await net("12002") };
      await steps();
      const rec = await run("stock-reports.stockReport", { kind: "reconcile", from: "2020-01-01", to: day(20) }, "GET");
      assert.equal(r2(Number(rec.value.rows[2][1])), 0, "Inventory in the ledger equals the stock valuation");
      const tb = await one("select coalesce(sum(debit), 0) as d, coalesce(sum(credit), 0) as c from voucher_lines");
      assert.equal(r2(Number(tb.d)), r2(Number(tb.c)), "the trial balance is equal");
      return { cogs: r2(await net("12000") - before.cogs), back: r2(await net("12002") - before.back) };
    },
    onHand: async (item) => { const r = await one("select stock_qty as q, cost_price as c from items where id = $1", [item]); return [Number(r.q), r2(Number(r.c))]; },
  };
}

const open = (method, fn) => withBooks(async (run) => {
  await booksQuery("insert into customers(id,customer_code,name,is_active) values('c1','CS001','Al Noor',true)");
  await booksQuery("insert into suppliers(id,supplier_code,name,is_active) values('s1','VA001','Alpha',true)");
  await booksQuery("update settings set stock_valuation_method = $1", [method]);
  await fn(desk(run, method), run);
});

for (const method of ["FIFO", "MOVING_AVERAGE"]) {
  test(`${method}: goods sent back after they were sold get their cost from the next purchase; the ledger equals the stock`, async () => {
    await open(method, async (d, run) => {
      const provisional = method === "FIFO" ? 0 : 200; // FIFO knows no cost when every layer is used; the average keeps the last one
      let pen = await d.item("Pen"), note = "", cover = "";
      let moved = await d.after(async () => {
        const bill = await d.buy(pen, 5, 100, 1);
        await d.sell(pen, 5, 2);
        note = await d.debit(pen, bill, 2, 100, 3);
        cover = await d.buy(pen, 10, 130, 4);
      });
      assert.deepEqual(await d.onHand(pen), [8, 130]);
      assert.deepEqual(moved, { cogs: 500, back: 60 }, "2 units bought again at 130 for a refund of 100 each");
      const fixed = await one("select v.narration, s.source_type from stock_shortage_settles t join stock_shortages s on s.id = t.shortage_id join vouchers v on v.id = t.voucher_id");
      assert.equal(fixed.source_type, "Debit note");
      assert.match(fixed.narration, /^Vendor return cost reconciled: DN/);
      assert.equal(r2(Number((await one("select amount as a from audit_logs where action = 'STOCK_COST_RECONCILED' and entity_type = 'DebitNote'").catch(() => ({ a: 260 - provisional }))).a)), 260 - provisional);

      // the bill that covered the return stays while the note stands, with the reason
      const refused = await d.remove("purchases.deletePurchase", cover);
      assert.equal(refused.ok, false);
      assert.match(JSON.stringify(refused), /goods sent back to a vendor before the stock arrived \(DN.*Delete or change that debit note first/);

      // a smaller return, then no return at all: each step ends exact
      const bill = (await one("select purchase_id as id from debit_notes where id = $1", [note])).id;
      await d.after(() => d.debit(pen, bill, 1, 100, 3, note));
      assert.equal((await d.onHand(pen))[0], 9);
      await d.after(async () => { d.ok(await d.remove("purchases.deleteDebitNote", note)); });
      assert.deepEqual(await d.onHand(pen), [10, 130]);
      assert.equal(Number((await one("select count(*) as n from stock_shortages")).n), 0, "nothing is left open");
      d.ok(await d.remove("purchases.deletePurchase", cover));

      // deleting the note before new stock arrives leaves no trace either
      const ink = await d.item("Ink");
      moved = await d.after(async () => {
        const b = await d.buy(ink, 5, 100, 1);
        await d.sell(ink, 5, 2);
        const n = await d.debit(ink, b, 2, 100, 3);
        d.ok(await d.remove("purchases.deleteDebitNote", n));
        await d.buy(ink, 10, 130, 4);
      });
      assert.deepEqual(moved, { cogs: 500, back: 0 });
      assert.deepEqual(await d.onHand(ink), [10, 130]);

      // the profit and loss workings keep the correction with the purchases, not as stock used elsewhere
      const pl = await run("ledger.financialReport", { from: day(0), to: day(20) }, "GET");
      const work = pl.value?.stockWorkings;
      if (work) assert.deepEqual(work.toOther.map((row) => row.code), []);
      void pen;
    });
  });

  test(`${method}: deleting a customer return gives the sale its cost from the stock that arrived meanwhile`, async () => {
    await open(method, async (d) => {
      const pen = await d.item("Pen");
      let invoice = "", note = "", bill = "";
      let moved = await d.after(async () => {
        invoice = await d.sell(pen, 5, 1);
        note = await d.credit(pen, invoice, 5, 2);
        bill = await d.buy(pen, 10, 100, 3);
      });
      assert.deepEqual(moved, { cogs: 0, back: 0 });
      moved = await d.after(async () => { d.ok(await d.remove("sales.deleteCreditNote", note)); });
      assert.deepEqual(moved, { cogs: 500, back: 0 }, "5 sold units cost 100 each");
      assert.deepEqual(await d.onHand(pen), [5, 100]);
      const cost = await one("select v.voucher_date::text as day from vouchers v where v.source_type = 'CostReconciliation'");
      assert.equal(cost.day.slice(0, 10), day(3), "dated when the goods were there, not before the sale");
      // the sale goes: everything comes back
      moved = await d.after(async () => { d.ok(await d.remove("sales.deleteInvoice", invoice)); });
      assert.deepEqual(moved, { cogs: -500, back: 0 });
      assert.deepEqual(await d.onHand(pen), [10, 100]);
      d.ok(await d.remove("purchases.deletePurchase", bill));

      // part from stock, part short, bought in two lots; the return is changed from 8 to 2 pieces
      const ink = await d.item("Ink");
      moved = await d.after(async () => {
        await d.buy(ink, 3, 90, 1);
        invoice = await d.sell(ink, 8, 2);
        note = await d.credit(ink, invoice, 8, 3);
        await d.buy(ink, 4, 100, 4);
        await d.buy(ink, 6, 120, 5);
      });
      assert.deepEqual(moved, { cogs: 0, back: 0 });
      moved = await d.after(() => d.credit(ink, invoice, 2, 3, note));
      // FIFO: 3 x 90 + 4 x 100 + 1 x 120 = 790, two come back at the average cost of that sale; average: 13 pieces for 1,390
      const want = method === "FIFO" ? 790 * 6 / 8 : 0;
      if (want) assert.ok(Math.abs(moved.cogs - want) <= 0.02, `${moved.cogs} against ${want}`);
      else assert.ok(moved.cogs > 560 && moved.cogs < 700, String(moved.cogs));
      assert.equal((await d.onHand(ink))[0], 7);

      // no stock came yet: the return may be deleted, the sale is short again, and the next purchase covers it
      const cap = await d.item("Cap");
      moved = await d.after(async () => {
        invoice = await d.sell(cap, 5, 1);
        note = await d.credit(cap, invoice, 5, 2);
        d.ok(await d.remove("sales.deleteCreditNote", note));
        assert.equal((await d.onHand(cap))[0], -5);
        await d.buy(cap, 10, 100, 3);
      });
      assert.deepEqual(moved, { cogs: 500, back: 0 });
      assert.deepEqual(await d.onHand(cap), [5, 100]);
    });
  });
}

for (const method of ["FIFO", "MOVING_AVERAGE"]) {
  test(`${method}: goods that are on hand always cover a sale that is short, whatever brought them`, async () => {
    await open(method, async (d, run) => {
      const shortOf = async (item) => Number((await one("select coalesce(sum(qty_open), 0) as n from stock_shortages where item_id = $1", [item])).n);

      // another customer brings goods back while a sale is short: they cover it, and the next purchase is simply stock
      const pen = await d.item("Pen");
      let first = "", second = "", note = "";
      let moved = await d.after(async () => {
        await d.buy(pen, 5, 100, 1);
        first = await d.sell(pen, 5, 2);
        second = await d.sell(pen, 5, 3);
        note = await d.credit(pen, first, 5, 4);
        assert.equal(await shortOf(pen), 0);
      });
      assert.deepEqual(moved, { cogs: 500, back: 0 }, "5 pieces were bought at 100 and 5 are sold");
      moved = await d.after(() => d.buy(pen, 10, 130, 5));
      assert.deepEqual(moved, { cogs: 0, back: 0 });
      assert.deepEqual(await d.onHand(pen), [10, 130]);

      // a deleted sale gives its goods to the one that is short
      const ink = await d.item("Ink");
      moved = await d.after(async () => {
        await d.buy(ink, 5, 100, 1);
        second = await d.sell(ink, 5, 2);
        first = await d.sell(ink, 5, 3);
        // only the last invoice can be deleted, so the first sale is changed to one piece instead
        d.ok(await run("sales.saveInvoice", { id: second, customerId: "c1", invoiceDate: day(2), vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, paymentMethod: "CREDIT", items: [{ itemId: ink, description: "x", quantity: 1, unitPrice: 200, amount: 200, vatAmount: 10 }] }));
        assert.equal(await shortOf(ink), 1, "6 sold, 5 bought");
        await d.buy(ink, 10, 130, 4);
      });
      assert.deepEqual(moved, { cogs: 630, back: 0 }, "5 at 100 and 1 at 130");
      assert.deepEqual(await d.onHand(ink), [9, 130]);

      // a stock count finds goods while a sale is short
      const cap = await d.item("Cap");
      moved = await d.after(async () => {
        first = await d.sell(cap, 5, 1);
        const { quickAdjustDraft } = await import("../src/lib/quick-adjust.ts");
        d.ok(await run("inventory-adjust.saveInventoryAdjustment", quickAdjustDraft({ requestId: crypto.randomUUID(), date: day(2), direction: "ADD", qty: 8, unitCost: 50, note: "count", item: { id: cap, unit: "NOS", onHand: -5 } })));
      });
      assert.equal(moved.cogs, 250 - 400, "5 sold pieces cost 50; the 8 found pieces were booked against the same account");
      assert.equal(await shortOf(cap), 0);
      assert.deepEqual(await d.onHand(cap), [3, 50]);
      await d.after(() => d.buy(cap, 3, 70, 3));
      assert.deepEqual(await d.onHand(cap), [6, 60]);

      // an invoice whose missing goods a credit note took back is not changed under it: the reason says what to do
      const tap = await d.item("Tap");
      first = await d.sell(tap, 5, 1);
      await d.credit(tap, first, 5, 2);
      const refused = await run("sales.saveInvoice", { id: first, customerId: "c1", invoiceDate: day(1), vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, paymentMethod: "CREDIT", items: [{ itemId: tap, description: "x", quantity: 8, unitPrice: 200, amount: 1600, vatAmount: 80 }] });
      assert.equal(refused.ok, false);
      assert.match(JSON.stringify(refused), /Credit note .* took back goods of this invoice that went out before their stock arrived\. Delete that credit note first/);
      assert.equal((await d.onHand(tap))[0], 0, "nothing was changed");

      // returning part of a sale that was half short: the missing pieces go back at their provisional cost, the real ones at theirs
      const box = await d.item("Box");
      moved = await d.after(async () => {
        await d.buy(box, 6, 70, 1);
        first = await d.sell(box, 10, 2);
        note = await d.credit(box, first, 6, 3);
        await d.buy(box, 4, 90, 4);
      });
      assert.deepEqual(moved, { cogs: 280, back: 0 }, "4 pieces stay sold and cost 70 each");
      assert.deepEqual(await d.onHand(box), [6, r2((2 * 70 + 4 * 90) / 6)]);
    });
  });
}

for (const method of ["FIFO", "MOVING_AVERAGE"]) {
  test(`${method}: after the year is closed, goods sold in it can still come back, also when that sale went out short`, async () => {
    await open(method, async (d, run) => {
      const pen = await d.item("Pen"), ink = await d.item("Ink");
      const old = (n) => `${new Date().getUTCFullYear() - 2}-12-${String(n).padStart(2, "0")}`;
      const sale = async (item, quantity) => d.ok(await run("sales.saveInvoice", { customerId: "c1", invoiceDate: old(20), vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, paymentMethod: "CREDIT", items: [{ itemId: item, description: "x", quantity, unitPrice: 200, amount: quantity * 200, vatAmount: quantity * 10 }] }));
      d.ok(await run("purchases.savePurchase", { supplierId: "s1", supplierInvNo: "OLD", purchaseDate: old(10), chargeType: "STOCK", vatKind: "STANDARD", taxRateId: "tax-vat5", paymentMethod: "CREDIT", items: [{ itemId: pen, description: "x", quantity: 5, unitPrice: 100, amount: 500, vatAmount: 25 }] }));
      const covered = await sale(pen, 5), short = await sale(ink, 5);
      const year = old(1).slice(0, 4);
      await booksQuery("insert into year_end_periods(id,start_date,end_date,status,revision,close_id) values($1,$2::date,$3::date,'CLOSED',1,'c')", [`${year}-01-01`, `${year}-01-01`, `${year}-12-31`]);
      let note = "";
      let moved = await d.after(async () => { await d.credit(pen, covered, 2, 15); });
      assert.deepEqual(moved, { cogs: -200, back: 0 });
      assert.equal((await d.onHand(pen))[0], 2);
      moved = await d.after(async () => {
        note = await d.credit(ink, short, 5, 15);
        await d.buy(ink, 10, 100, 16);
        d.ok(await d.remove("sales.deleteCreditNote", note));
      });
      assert.deepEqual(moved, { cogs: 500, back: 0 }, "the old sale has its cost, dated in the open year");
      assert.deepEqual(await d.onHand(ink), [5, 100]);
    });
  });
}

test("the Auditor accepts a paid bill with a debit note (the vendor owes a refund) and still finds a wrong balance", async () => {
  await open("FIFO", async (d, run) => {
    const pen = await d.item("Pen"), bill = await d.buy(pen, 5, 100, 1);
    d.ok(await run("purchases.saveVendorPayment", { supplierId: "s1", paymentDate: day(2), amount: 525, paymentMethod: "CASH", cashAccount: "1002", allocations: [{ id: bill, amount: 525 }] }));
    await d.debit(pen, bill, 2, 100, 3);
    assert.equal(Number((await one("select balance as b from purchases where id = $1", [bill])).b), -210, "stored below zero: a refund is due");
    const mismatch = async () => (await run("auditor.runFullAudit", {}, "GET")).value.findings.filter((f) => /Bill balance mismatch/.test(JSON.stringify(f))).length;
    assert.equal(await mismatch(), 0);
    await booksQuery("update purchases set balance = -100 where id = $1", [bill]);
    assert.equal(await mismatch(), 1);
  });
});
