// Fix 487: VAT-inclusive rates keep the agreed price. With the incl. VAT tick, 1 x 250.00 at 5% is 238.10 + 11.90 = 250.00 (it was
// 238.10 + 11.91 = 250.01). Real books server and real bundle: save, reopen, journal, VAT 201, PINT AE file, credit notes, proforma
// conversion. Set FIX487_XML_DIR to keep the e-invoice files for the official validator.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const HOST_TOKEN = "host-token-test";
const trusted = { "x-sjmr-host-token": HOST_TOKEN };
const XML_DIR = process.env.FIX487_XML_DIR || "";

const captureRes = () => ({ statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } });
function jsonReq(body, headers = {}, ip = "127.0.0.1", method = "POST") {
  return { method, headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); } };
}
let booksRoot = "";
async function call(pathname, body, headers = trusted, ip = "127.0.0.1", method = "POST") {
  if (headers && headers["x-sjmr-host-token"] && !headers["x-sjmr-net-session"] && !headers["x-sjmr-superadmin-session"] && body && body.userId && ip === "127.0.0.1") {
    headers = { ...headers, ...(await windowSessionHeaders(body.userId, booksRoot)) };
  }
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers, ip, method), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
let bundleDir = "";
async function buildBundle() {
  if (bundleDir) return bundleDir;
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix487-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);
function booksSql() {
  const sql = async () => [];
  sql.query = (text, params = []) => booksQuery(text, params || []);
  sql.lanBooks = true;
  return sql;
}

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix487-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    await booksQuery(
      `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-admin','user-admin','admin','Admin','ADMIN','{}',true,'plain$x')`,
    );
    const auth = await import("../src/lib/ensure-auth.ts");
    await auth.seedCoa(booksSql());
    await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
    await auth.applyNewCompanyDefaults(booksSql());
    await booksQuery("update places_of_supply set is_default = (id = (select id from places_of_supply where is_active = true order by sort_order, name limit 1))");
    await booksQuery(`update settings set einvoice_enabled = true, einvoice_free_plan = false, company_name = 'Al Noor Trading',
      legal_name = 'Al Noor Trading LLC', vat_trn = '100234567890003', address = 'Office 12, Al Nahda Street, Dubai', city = 'Dubai',
      trade_license_no = '1234567', trade_license_type = 'TL', trade_license_authority = 'Dubai Economy and Tourism' where id = 'company'`);
    await booksQuery(`insert into customers (id, customer_code, name, trn, address, city) values ('c1','C-1','Gulf Pumps LLC','134567890123003','Street 4, Abu Dhabi','Abu Dhabi')`);
    await booksQuery(`insert into items (id, code, name, unit_price, unit, is_service, hsn_code) values ('it1','PMP-1','Pump',250,'NOS',false,'84137000')`);
    await booksQuery(`insert into items (id, code, name, unit_price, unit, is_service, hsn_code) values ('it2','VLV-1','Valve',100,'NOS',false,'84818000')`);
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** What the invoice screen sends for a line: inclusive lines carry the rate incl. VAT as typed. */
const inclLine = (gross, quantity = 1, extra = {}) => ({ itemId: "it1", description: "Pump", quantity, unitPrice: gross, unitPriceIncl: gross, amount: 0, vatAmount: 0, ...extra });
const exclLine = (price, quantity = 1, extra = {}) => ({ itemId: "it2", description: "Valve", quantity, unitPrice: price, amount: price * quantity, vatAmount: 0, ...extra });
const invoice = (items, extra = {}) => ({ customerId: "c1", invoiceDate: "2026-11-26", paymentMethod: "CREDIT", taxRateId: "tax-vat5", vatKind: "STANDARD", items, ...extra });

async function save(items, extra = {}) {
  const r = await run("sales.saveInvoice", invoice(items, extra));
  assert.equal(r.json.ok, true, JSON.stringify(r.json));
  const id = r.json.value.id;
  const head = (await booksQuery("select * from invoices where id = $1", [id]))[0];
  const lines = await booksQuery("select * from invoice_items where invoice_id = $1 order by sort_order", [id]);
  return { id, head, lines, no: head.invoice_no };
}
const fig = (head) => [Number(head.subtotal) - Number(head.discount), Number(head.vat_amount), Number(head.total_amount), Number(head.round_off_amount || 0)].map((n) => Math.round(n * 100) / 100);
const r2 = (n) => Math.round(Number(n) * 100) / 100;

async function xmlOf(kind, id, name) {
  const f = await run("ae-einvoice.einvoiceFile", { kind, id }, "user-admin", "GET");
  assert.equal(f.json.ok, true, JSON.stringify(f.json));
  assert.deepEqual(f.json.value.problems, [], `${name}: ${JSON.stringify(f.json.value.problems)}`);
  if (XML_DIR) fs.writeFileSync(path.join(XML_DIR, `${name}.xml`), f.json.value.xml);
  return f.json.value.xml;
}
const tag = (xml, name) => [...xml.matchAll(new RegExp(`<cbc:${name}[^>]*>([^<]+)</cbc:${name}>`, "g"))].map((m) => Number(m[1]));

async function journalOf(id) {
  return booksQuery(
    `select l.account_code, l.debit, l.credit from voucher_lines l join vouchers v on v.id = l.voucher_id where v.source_type = 'Invoice' and v.source_id = $1`,
    [id],
  );
}

test("acceptance at 5%: 1, 5 and 7 lines of 250.00 incl. VAT keep the agreed payable (save, reopen, journal, VAT 201, PINT AE)", async () => {
  await withBooks(async () => {
    const cases = [
      { n: 1, want: [238.1, 11.9, 250, 0] },
      { n: 5, want: [1190.48, 59.52, 1250, 0] },
      { n: 7, want: [1666.67, 83.33, 1750, 0] },
    ];
    for (const c of cases) {
      const saved = await save(Array.from({ length: c.n }, () => inclLine(250)));
      assert.deepEqual(fig(saved.head), c.want, `${c.n} line(s)`);
      for (const l of saved.lines) {
        assert.equal(Number(l.unit_price_incl), 250, "the rate incl. VAT is stored as typed");
        assert.equal(r2(Number(l.amount) + Number(l.vat_amount)), 250, "each line's net + VAT = its agreed gross");
        assert.equal(r2(Number(l.quantity) * Number(l.unit_price)), r2(l.amount), "qty x net price = net");
      }
      assert.equal(r2(saved.lines.reduce((s, l) => s + Number(l.vat_amount), 0)), c.want[1], "line VAT adds up to the document");
      // reopen
      const open = await run("sales.getInvoice", { id: saved.id }, "user-admin", "GET");
      assert.equal(open.json.ok, true, JSON.stringify(open.json));
      const doc = open.json.value;
      assert.deepEqual(doc.items.map((it) => it.unitPriceIncl), Array(c.n).fill(250), "reopened with the rate incl. VAT");
      assert.deepEqual([r2(doc.subtotal - doc.discount), r2(doc.vatAmount), r2(doc.totalAmount)], c.want.slice(0, 3));
      // journal
      const j = await journalOf(saved.id);
      assert.ok(j.length >= 3, "posted");
      const debit = r2(j.reduce((s, l) => s + Number(l.debit || 0), 0));
      const credit = r2(j.reduce((s, l) => s + Number(l.credit || 0), 0));
      assert.equal(debit, credit, "balanced");
      assert.ok(j.some((l) => r2(l.debit) === c.want[2]), "customer debited the agreed payable");
      assert.ok(j.some((l) => r2(l.credit) === c.want[1]), "output VAT credited");
      assert.ok(j.some((l) => r2(l.credit) === c.want[0]), "sales credited the net");
      // PINT AE
      const xml = await xmlOf("invoice", saved.id, `fix487-incl-${c.n}x250`);
      assert.deepEqual(tag(xml, "PayableAmount"), [c.want[2]]);
      assert.deepEqual(tag(xml, "TaxExclusiveAmount"), [c.want[0]]);
      assert.equal(tag(xml, "TaxAmount")[0], c.want[1]);
      const lineNets = tag(xml, "LineExtensionAmount");
      assert.equal(r2(lineNets.slice(1).reduce((s, v) => s + v, 0)), c.want[0], "XML line nets add up");
    }
    const report = await run("vat201.vat201Report", { from: "2026-11-01", to: "2026-11-30" }, "user-admin", "GET");
    assert.equal(report.json.ok, true, JSON.stringify(report.json));
    const box = report.json.value.boxes.find((b) => b.box === "1a");
    assert.deepEqual([box.amount.value, box.vat.value], [3095.25, 154.75], "VAT 201 carries the saved figures");
    assert.deepEqual(box.sources.map((x) => [x.taxable, x.vat]), [[238.1, 11.9], [1190.48, 59.52], [1666.67, 83.33]]);
    await booksQuery("update settings set vat_line_rounding = true where id = 'company'");
    for (const c of cases.slice(1)) {
      const saved = await save(Array.from({ length: c.n }, () => inclLine(250)));
      assert.deepEqual(fig(saved.head), c.want);
      const xml = await xmlOf("invoice", saved.id, `fix488-line-rounding-${c.n}x250`);
      assert.equal(tag(xml, "TaxAmount")[0], c.want[1]);
    }
  });
});

test("qty > 1, a discount typed incl. VAT, mixed rates, an exclusive line; edit keeps the figures", async () => {
  await withBooks(async () => {
    // qty 3 x 250 incl.: 714.29 + 35.71 = 750.00
    const q3 = await save([inclLine(250, 3)]);
    assert.deepEqual(fig(q3.head), [714.29, 35.71, 750, 0]);
    assert.equal(r2(Number(q3.lines[0].quantity) * Number(q3.lines[0].unit_price)), 714.29);
    await xmlOf("invoice", q3.id, "fix487-qty3");

    // two lines of 250 incl. with a discount of 10.00 incl. VAT: payable 490.00 exactly
    const disc = await save([inclLine(250), inclLine(250)], { discount: 10, discountIncl: 10 });
    assert.deepEqual(fig(disc.head), [466.67, 23.33, 490, 0]);
    assert.equal(Number(disc.head.discount_incl), 10);
    assert.equal(r2(disc.head.discount), 9.52, "the books carry the net part of the discount");
    const reopened = (await run("sales.getInvoice", { id: disc.id }, "user-admin", "GET")).json.value;
    assert.equal(reopened.discountIncl, 10);
    await xmlOf("invoice", disc.id, "fix487-discount-incl");

    // mixed rates: 250 incl. at 5% and 100 incl. at 0% (zero-rated line)
    const mixed = await save([inclLine(250), inclLine(100, 1, { itemId: "it2", description: "Valve", taxRateId: "tax-zero" })]);
    assert.deepEqual(fig(mixed.head), [338.1, 11.9, 350, 0]);
    await xmlOf("invoice", mixed.id, "fix487-mixed-rates");

    // inclusive and exclusive lines of the same rate: 238.10 + 11.90 and 100.00 + 5.00
    const both = await save([inclLine(250), exclLine(100)]);
    assert.deepEqual(fig(both.head), [338.1, 16.9, 355, 0]);
    assert.equal(r2(Number(both.lines[0].amount) + Number(both.lines[0].vat_amount)), 250);
    assert.equal(r2(both.lines[1].vat_amount), 5);
    await xmlOf("invoice", both.id, "fix487-incl-and-excl");

    // an ordinary exclusive invoice is unchanged: 100 + 5
    const plain = await save([exclLine(100)]);
    assert.deepEqual(fig(plain.head), [100, 5, 105, 0]);
    assert.equal(plain.lines[0].unit_price_incl, null);

    // edit: saving the reopened invoice again keeps every figure (no re-total, no 250.01)
    const doc = (await run("sales.getInvoice", { id: q3.id }, "user-admin", "GET")).json.value;
    const again = await run("sales.saveInvoice", invoice(doc.items.map((it) => ({ ...it, unitPrice: it.unitPriceIncl, lineId: it.id })), { id: q3.id, invoiceNo: doc.invoiceNo }));
    assert.equal(again.json.ok, true, JSON.stringify(again.json));
    const head = (await booksQuery("select * from invoices where id = $1", [q3.id]))[0];
    assert.deepEqual(fig(head), [714.29, 35.71, 750, 0]);
  });
});

test("credit notes: a full return copies the invoice's net and VAT exactly; a partial return keeps net + VAT = gross pro rata", async () => {
  await withBooks(async () => {
    const inv = await save(Array.from({ length: 5 }, () => inclLine(250)));
    const src = (await run("sales.creditNoteReturnSource", { customerId: "c1", invoiceId: inv.id }, "user-admin", "GET")).json.value;
    assert.ok(src.lines.every((l) => l.inclusive === true));
    // full return of every line (what the credit note screen sends)
    const items = src.lines.map((l) => ({ itemId: l.itemId, invoiceItemId: l.id, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, amount: l.amount, vatAmount: l.vatAmount }));
    const full = await run("sales.saveCreditNote", { customerId: "c1", invoiceId: inv.id, creditDate: "2026-11-26", amount: 1250, vatAmount: 59.52, reason: "Goods returned", items });
    assert.equal(full.json.ok, true, JSON.stringify(full.json));
    const cn = (await booksQuery("select * from credit_notes where id = $1", [full.json.value.id]))[0];
    assert.deepEqual([r2(cn.amount), r2(cn.vat_amount)], [1250, 59.52], "net 1,190.48 and VAT 59.52, exactly the invoice's");
    await xmlOf("credit-note", full.json.value.id, "fix487-credit-full");

    // partial: 1 of 3 units of a 3 x 250 incl. line -> 238.10 + 11.90 = 250.00
    const inv3 = await save([inclLine(250, 3)]);
    const src3 = (await run("sales.creditNoteReturnSource", { customerId: "c1", invoiceId: inv3.id }, "user-admin", "GET")).json.value;
    const l = src3.lines[0];
    const net = r2(l.amount / 3), gross = r2((l.amount + l.vatAmount) / 3);
    assert.deepEqual([net, r2(gross - net)], [238.1, 11.9]);
    const part = await run("sales.saveCreditNote", { customerId: "c1", invoiceId: inv3.id, creditDate: "2026-11-26", amount: gross, vatAmount: r2(gross - net), reason: "One returned",
      items: [{ itemId: l.itemId, invoiceItemId: l.id, description: l.description, quantity: 1, unitPrice: l.unitPrice, amount: net, vatAmount: r2(gross - net) }] });
    assert.equal(part.json.ok, true, JSON.stringify(part.json));
    const pcn = (await booksQuery("select * from credit_notes where id = $1", [part.json.value.id]))[0];
    assert.deepEqual([r2(pcn.amount), r2(pcn.vat_amount)], [250, 11.9]);
    await xmlOf("credit-note", part.json.value.id, "fix487-credit-partial");
  });
});

test("changing the inclusive rate on an existing invoice saves the new gross and reopens it", async () => {
  await withBooks(async () => {
    const original = await save([exclLine(238.10)]);
    assert.deepEqual(fig(original.head), [238.10, 11.91, 250.01, 0]);
    const edit = await save([inclLine(250, 1, { itemId: "it2", description: "Valve", lineId: original.lines[0].id })], { id: original.id, invoiceNo: original.no });
    assert.deepEqual(fig(edit.head), [238.10, 11.90, 250, 0]);
    assert.equal(Number(edit.lines[0].unit_price_incl), 250);
    const reopened = (await run("sales.getInvoice", { id: edit.id }, "user-admin", "GET")).json.value;
    assert.deepEqual([reopened.items[0].unitPriceIncl, reopened.totalAmount], [250, 250]);
    const xml = await xmlOf("invoice", edit.id, "fix488-edit-incl");
    assert.deepEqual(tag(xml, "PayableAmount"), [250]);

    const same = await save([exclLine(100)]);
    const originalJournal = await journalOf(same.id);
    const included = await save([inclLine(105, 1, { itemId: "it2", description: "Valve", lineId: same.lines[0].id })], { id: same.id, invoiceNo: same.no });
    assert.equal(Number(included.lines[0].unit_price_incl), 105);
    const excluded = await save([exclLine(100, 1, { lineId: included.lines[0].id })], { id: same.id, invoiceNo: same.no });
    assert.equal(excluded.lines[0].unit_price_incl, null);
    assert.deepEqual(fig(excluded.head), [100, 5, 105, 0]);
    assert.deepEqual(await journalOf(same.id), originalJournal);
  });
});

test("three separate one-unit credits reverse the original net and VAT exactly", async () => {
  await withBooks(async () => {
    const { creditReturnAmounts } = await import("../src/lib/credit-note-entry.ts");
    const inv = await save([inclLine(250, 3)]);
    const vatParts = [];
    const netParts = [];
    for (let i = 0; i < 3; i++) {
      const source = (await run("sales.creditNoteReturnSource", { customerId: "c1", invoiceId: inv.id }, "user-admin", "GET")).json.value;
      const amounts = creditReturnAmounts(source, { [source.lines[0].id]: 1 });
      const res = await run("sales.saveCreditNote", {
        customerId: "c1", invoiceId: inv.id, creditDate: "2026-11-26", amount: amounts.total,
        vatAmount: amounts.tax, reason: "One returned", items: amounts.items,
      });
      assert.equal(res.json.ok, true, JSON.stringify(res.json));
      const cn = (await booksQuery("select amount, vat_amount from credit_notes where id = $1", [res.json.value.id]))[0];
      const row = (await booksQuery("select amount, vat_amount from credit_note_items where credit_note_id = $1", [res.json.value.id]))[0];
      assert.equal(r2(cn.amount), 250);
      assert.equal(r2(row.vat_amount), r2(cn.vat_amount));
      netParts.push(r2(row.amount));
      vatParts.push(r2(cn.vat_amount));
      await xmlOf("credit-note", res.json.value.id, "fix488-credit-" + i);
    }
    assert.deepEqual(netParts, [238.10, 238.09, 238.10]);
    assert.deepEqual(vatParts, [11.90, 11.91, 11.90]);
    assert.equal(r2(netParts.reduce((s, n) => s + n)), r2(inv.head.subtotal));
    assert.equal(r2(vatParts.reduce((s, n) => s + n)), r2(inv.head.vat_amount));
  });
});

test("proforma with the rate incl. VAT converts to an invoice with the same figures and the rate kept", async () => {
  await withBooks(async () => {
    const pf = await run("sales.saveProforma", { customerId: "c1", proformaDate: "2026-11-26", taxRateId: "tax-vat5", vatKind: "STANDARD", items: [inclLine(250), inclLine(250)] });
    assert.equal(pf.json.ok, true, JSON.stringify(pf.json));
    const head = (await booksQuery("select * from proformas where id = $1", [pf.json.value.id]))[0];
    assert.deepEqual([r2(head.subtotal), r2(head.vat_amount), r2(head.total_amount)], [476.19, 23.81, 500]);
    const conv = await run("sales.convertProforma", { id: pf.json.value.id });
    assert.equal(conv.json.ok, true, JSON.stringify(conv.json));
    const inv = (await booksQuery("select * from invoices where id = $1", [conv.json.value.id]))[0];
    assert.deepEqual(fig(inv), [476.19, 23.81, 500, 0]);
    const lines = await booksQuery("select unit_price_incl from invoice_items where invoice_id = $1", [conv.json.value.id]);
    assert.deepEqual(lines.map((x) => Number(x.unit_price_incl)), [250, 250]);
  });
});
