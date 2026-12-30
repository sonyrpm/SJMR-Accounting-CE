// Fix 829: party import on the real books server (real bundle): administrators only, check saves nothing, import adds new parties,
// fills only EMPTY contact fields of existing ones, never adds a party twice, and waits for Same / Different answers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { hashPassword } from "../src/lib/password.ts";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";
import { defaultsForRole, stringifyPermissions } from "../src/lib/permissions.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const HOST_TOKEN = "host-token-test";
const trusted = { "x-sjmr-host-token": HOST_TOKEN };

const captureRes = () => ({ statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } });
function jsonReq(body, headers = {}, ip = "127.0.0.1", method = "POST") {
  return { method, headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); } };
}
let booksRoot = "";
async function call(pathname, body, headers = trusted) {
  if (body && body.userId) headers = { ...headers, ...(await windowSessionHeaders(body.userId, booksRoot)) };
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
let bundleDir = "";
async function buildBundle() {
  if (bundleDir) return bundleDir;
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix829pi-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId });
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.value; };
const refused = (r, re) => { assert.notEqual(r.status, 200, "should be refused"); if (re) assert.match(JSON.stringify(r.json), re); };

function booksSql() {
  const sql = async () => [];
  sql.query = (text, params = []) => booksQuery(text, params || []);
  sql.lanBooks = true;
  return sql;
}

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix829pi-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    await booksQuery("alter table settings add column if not exists hi_sec_pin text");
    await booksQuery("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword("5555")]); // CE has no starting PIN
    await booksQuery(`insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-admin','user-admin','admin','Admin','ADMIN','{}',true,'plain$x')`);
    await booksQuery(`insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-acc','user-acc','acc','Accountant','ACCOUNTANT',$1,true,'plain$x')`, [stringifyPermissions(defaultsForRole("ACCOUNTANT"))]);
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const MAP = { "Customer Name": "name", Tel: "phone", Mob: "phone2", Fax: "fax", "E-mail": "email", TRN: "trn", Emirate: "place", Contact: "contact_person", Code: "code" };
const customers = async () => booksQuery("select customer_code, name, phone1, phone2, fax, email, trn, place_of_supply_id, party_details from customers order by customer_code");

test("Fix 829: party import role matrix, check, Same / Different answers, fill-only and no duplicates", async () => {
  await withBooks(async () => {
    const admin = (name, data, method = "POST") => run(name, data, "user-admin", method);
    const first = ok(await admin("masters.saveCustomer", { name: "Al Noor Trading LLC", phone1: "06 742 1100" }));
    ok(await admin("masters.saveCustomer", { name: "Gulf Star Bldg Materials", trn: "100234567800003", phone1: "06 111 2222", phone2: "050 111 2222", email: "a@gs.ae", fax: "06 111 2223" }));
    const pearl = ok(await admin("masters.saveCustomer", { name: "Emirates Pearl Foods", phone1: "06 555 0000" }));
    ok(await admin("masters.saveSupplier", { name: "Sharjah Spark Electricals" }));
    const before = await customers();
    const pearlCode = before.find((c) => c.name === "Emirates Pearl Foods").customer_code;
    const noorCode = before.find((c) => c.name === "Al Noor Trading LLC").customer_code;

    const rows = [
      { "Customer Name": "Fresh Mart Ajman", Tel: "06 700 1234", Emirate: "Ajman", Contact: "Rashid" },
      { "Customer Name": "Gulf Star Building Materials", TRN: "100234567800003", Tel: "06 999 0000" },
      { "Customer Name": "EMIRATES PEARL FOODS", Tel: "06 999 9999", Mob: "050 000 0012", Fax: "06 555 0001", "E-mail": "orders@epf.example" },
      { "Customer Name": "Al Nour Trading L.L.C", Mob: "050 123 4567" },
      { "Customer Name": "Ajman Fresh", TRN: "10012345" },
      { "Customer Name": "Fresh Mart Ajman." },
      { "Customer Name": "New Code Party", Code: "IMP-001" },
      { "Customer Name": "Sharjah Spark Electricals" },
    ];
    const input = { side: "customer", rows, mapping: MAP, fileName: "clients.xlsx" };

    // role matrix: an Accountant (customers Add allowed) and a staff list without the permission are refused; Admin and SuperAdmin may
    refused(await run("party-import.checkPartyImport", input, "user-acc"), /administrator/);
    refused(await run("party-import.runPartyImport", input, "user-acc"), /administrator/);
    const setup = ok(await run("party-import.partyImportSetup", { side: "customer" }, "user-admin", "GET"));
    assert.ok(setup.fields.some((f) => f.key === "fax"));
    assert.equal(setup.taxIdLabel, "TRN");
    assert.ok(setup.places.includes("Ajman"));

    const checked = ok(await admin("party-import.checkPartyImport", input));
    assert.deepEqual(checked.counts, { new: 3, fill: 1, skip: 1, confirm: 1, problem: 1, repeated: 1 });
    assert.deepEqual((await customers()).length, before.length, "the check saves nothing");
    const byRow = (n) => checked.rows.find((r) => r.row === n);
    assert.equal(byRow(5).match.code, noorCode);
    assert.deepEqual(byRow(4).fill, ["phone2", "fax", "email"]);
    assert.equal(byRow(9).otherSide.name, "Sharjah Spark Electricals");

    // the confirmation must be answered first
    refused(await admin("party-import.runPartyImport", input), /Same or Different for row 5/);
    assert.equal((await customers()).length, before.length);

    const done = ok(await admin("party-import.runPartyImport", { ...input, decisions: { 5: "same" } }));
    assert.equal(done.created, 3);
    assert.equal(done.filled, 2, "Emirates Pearl Foods and the confirmed Al Noor get their empty fields");
    assert.equal(done.skipped, 1);
    assert.equal(done.waiting, 1);
    assert.equal(done.repeated, 1);
    assert.ok(done.codes.includes("IMP-001"), "a free code from the file is kept");

    const after = await customers();
    assert.equal(after.length, before.length + 3);
    const pearlNow = after.find((c) => c.customer_code === pearlCode);
    assert.equal(pearlNow.phone1, "06 555 0000", "the saved phone is never overwritten");
    assert.equal(byRow(4).fillValues.phone2, "050 000 0012", "the file's Phone 2 goes to the empty Phone 2; its other new number has no empty column");
    assert.equal(pearlNow.phone2, "050 000 0012");
    assert.equal(pearlNow.fax, "06 555 0001");
    assert.equal(pearlNow.email, "orders@epf.example");
    assert.equal(pearlNow.name, "Emirates Pearl Foods", "the saved name is kept");
    const noorNow = after.find((c) => c.customer_code === noorCode);
    assert.equal(noorNow.name, "Al Noor Trading LLC");
    assert.equal(noorNow.phone2, "050 123 4567");
    const fresh = after.find((c) => c.name === "Fresh Mart Ajman");
    assert.ok(fresh.place_of_supply_id, "the emirate is saved");
    assert.equal(JSON.parse(fresh.party_details).contact_person, "Rashid");
    assert.equal(after.filter((c) => c.name === "Gulf Star Bldg Materials").length, 1);
    assert.equal(after.filter((c) => /Al No[ou]r/.test(c.name)).length, 1, "the confirmed spelling was not added");
    const audit = await booksQuery("select action, notes from audit_logs where action = 'IMPORT_CUSTOMERS'");
    assert.equal(audit.length, 1);
    assert.match(audit[0].notes, /clients\.xlsx: 3 added, 2 filled/);

    // the same file again adds nothing
    const again = ok(await admin("party-import.checkPartyImport", input));
    assert.equal(again.counts.new, 0, JSON.stringify(again.rows.map((r) => [r.row, r.status, r.reason])));
    const second = ok(await run("party-import.runPartyImport", { ...input, decisions: { 5: "same" } }));
    assert.equal(second.created, 0);
    assert.equal((await customers()).length, after.length);
    assert.ok(first.id && pearl.id);
  });
});

test("Fix 829: Different on a confirmation adds the party; suppliers import into suppliers only", async () => {
  await withBooks(async () => {
    ok(await run("masters.saveCustomer", { name: "Al Noor Trading LLC" }));
    const input = { side: "customer", rows: [{ "Customer Name": "Al Nour Trading" }], mapping: MAP };
    const done = ok(await run("party-import.runPartyImport", { ...input, decisions: { 2: "new" } }));
    assert.equal(done.created, 1);
    const twice = { side: "customer", rows: [{ "Customer Name": "Mr Mohammed", Mob: "050 123 4567" }, { "Customer Name": "Mr. Mohammed", Mob: "050 765 4321" }, { "Customer Name": "Mr Rashid", Mob: "050 1" }, { "Customer Name": "Mr. Rashid", Mob: "050 2223334" }], mapping: MAP };
    refused(await run("party-import.runPartyImport", twice), /row 3/);
    const two = ok(await run("party-import.runPartyImport", { ...twice, decisions: { 3: "new" } }));
    assert.equal(two.created, 3, "two different Mr Mohammed are both added, and Mr Rashid once");
    assert.equal(two.waiting, 1, "a 3-digit mobile waits");
    const sup = ok(await run("party-import.runPartyImport", { side: "supplier", rows: [{ Supplier: "Gulf Vendor", Phone: "06 1234567", "Phone 2": "06 7654321", Mobile: "050 7654321" }], mapping: { Supplier: "name", Phone: "phone", "Phone 2": "phone2", Mobile: "mobile" } }));
    assert.equal(sup.created, 1);
    const s = await booksQuery("select supplier_code, phone, phone2, mobile from suppliers where name = 'Gulf Vendor'");
    assert.deepEqual([s[0].phone, s[0].phone2, s[0].mobile], ["06 1234567", "06 7654321", "050 7654321"]);
    assert.match(s[0].supplier_code, /^VG\d{3}$/);
    refused(await run("party-import.checkPartyImport", { side: "supplier", rows: [{ Supplier: "x", Fax: "1" }], mapping: { Supplier: "name", Fax: "fax" } }), /not a field/);
    refused(await run("party-import.checkPartyImport", { side: "customer", rows: [{ A: "x" }], mapping: { A: "phone" } }), /Name/);
  });
});

test("Fix 829: TRN fill and Same / Different, one opening balance journal, history and Undo", async () => {
  await withBooks(async () => {
    await (await import("../src/lib/ensure-auth.ts")).seedCoa(booksSql());
    await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
    ok(await run("masters.saveCustomer", { name: "Ajman Steel Trading", phone1: "06 744 0001" }));
    ok(await run("masters.saveCustomer", { name: "Delta Foods", trn: "100234567800003" }));
    const map = { Name: "name", TRN: "trn", Opening: "opening_balance", Tel: "phone" };
    const rows = [
      { Name: "Ajman Steel Trading", TRN: "100234567811113" },
      { Name: "Delta Foods", TRN: "100234567822223" },
      { Name: "Opening One", Opening: "1,500" },
      { Name: "Opening Two", Opening: "(200)" },
    ];
    // real row numbers of the file (heading on row 3, an empty row left out)
    const input = { side: "customer", rows, mapping: map, rowNumbers: [4, 5, 7, 8], fileName: "opening.xlsx" };
    const checked = ok(await run("party-import.checkPartyImport", input));
    const at = (n) => checked.rows.find((r) => r.row === n);
    assert.equal(at(4).status, "fill");
    assert.deepEqual(at(4).fill, ["trn"], "an empty TRN is filled");
    assert.equal(at(5).status, "confirm");
    assert.match(at(5).reason, /TRN is different\. Same keeps the saved TRN/);
    assert.equal(at(7).status, "new");

    refused(await run("party-import.runPartyImport", { ...input, decisions: { 5: "same" }, openingDate: "2999-01-01" }), /no later than today/);
    const done = ok(await run("party-import.runPartyImport", { ...input, decisions: { 5: "same" }, openingDate: "2026-01-01" }));
    assert.equal(done.created, 2);
    assert.equal(done.filled, 1);
    assert.equal(done.openingBalances, 2);
    assert.equal(done.openingTotal, 1300);
    assert.ok(done.batchId && done.journalNo);
    const trn = await booksQuery("select name, trn from customers where name in ('Ajman Steel Trading', 'Delta Foods') order by name");
    assert.deepEqual(trn.map((r) => r.trn), ["100234567811113", "100234567800003"], "Same keeps the saved TRN");

    const journals = await booksQuery("select id, voucher_date::text as d from vouchers where source_type = 'Party import'");
    assert.equal(journals.length, 1, "one journal for the whole import");
    assert.equal(journals[0].d.slice(0, 10), "2026-01-01");
    const lines = await booksQuery("select account_code, debit, credit, party_id from voucher_lines where voucher_id = $1 order by account_code, debit desc", [journals[0].id]);
    const sum = (k) => lines.reduce((s, l) => s + Number(l[k]), 0);
    assert.equal(sum("debit"), sum("credit"));
    assert.equal(lines.filter((l) => l.account_code === "9004").length, 1, "one net Opening Balance Equity line");
    const bal = await booksQuery("select name, balance from customers where name like 'Opening %' order by name");
    assert.deepEqual(bal.map((b) => Number(b.balance)), [1500, -200]);

    const history = ok(await run("party-import.partyImportHistory", { side: "customer" }, "user-admin", "GET"));
    assert.equal(history.length, 1);
    assert.equal(history[0].counts.created, 2);
    assert.equal(history[0].fileName, "opening.xlsx");

    // Undo: Hi-Sec PIN, refused while an added party is used, then everything goes back
    refused(await run("party-import.undoPartyImport", { id: done.batchId }), /Hi-Sec PIN/);
    const one = (await booksQuery("select id from customers where name = 'Opening One'"))[0];
    await booksQuery("insert into party_balance_fixes (id, party_type, party_id, action, amount) values ('pbf-1', 'customer', $1, 'clear', 1)", [one.id]);
    refused(await run("party-import.undoPartyImport", { id: done.batchId, hiSecPin: "5555" }), /already used/);
    assert.equal((await booksQuery("select count(*)::int as n from customers where name like 'Opening %'"))[0].n, 2, "a refused Undo changes nothing");
    await booksQuery("delete from party_balance_fixes where id = 'pbf-1'");
    const undone = ok(await run("party-import.undoPartyImport", { id: done.batchId, hiSecPin: "5555" }));
    assert.deepEqual([undone.deleted, undone.emptied, undone.reversed], [2, 1, 1]);
    assert.equal((await booksQuery("select count(*)::int as n from customers where name like 'Opening %'"))[0].n, 0);
    assert.equal((await booksQuery("select trn from customers where name = 'Ajman Steel Trading'"))[0].trn, null, "the filled TRN is emptied");
    assert.equal((await booksQuery("select trn from customers where name = 'Delta Foods'"))[0].trn, "100234567800003");
    const rev = await booksQuery("select count(*)::int as n from vouchers where reversal_of = $1", [journals[0].id]);
    assert.equal(rev[0].n, 1, "the journal is reversed, not deleted");
    assert.equal((await booksQuery("select count(*)::int as n from vouchers where id = $1", [journals[0].id]))[0].n, 1);
    refused(await run("party-import.undoPartyImport", { id: done.batchId, hiSecPin: "5555" }), /already undone/);
    const after = ok(await run("party-import.partyImportHistory", { side: "customer" }, "user-admin", "GET"));
    assert.ok(after[0].undoneAt);
    const audit = await booksQuery("select action from audit_logs where action like 'UNDO_IMPORT%'");
    assert.equal(audit.length, 1);
  });
});

test("Fix 831: import keeps every TRN digit, refuses an E+ TRN, replaces a saved cut TRN and Undo puts it back", async () => {
  await withBooks(async () => {
    ok(await run("masters.saveCustomer", { name: "Broken Saved Trading", trn: "1.00123E+14" }));
    ok(await run("masters.saveCustomer", { name: "Zero Saved Trading", trn: "101000000000000", phone1: "972000000000" }));
    const setup = ok(await run("party-import.partyImportSetup", { side: "customer" }, "user-admin", "GET"));
    assert.deepEqual(setup.damaged.map((d) => d.name).sort(), ["Broken Saved Trading", "Zero Saved Trading"]);
    assert.match(setup.damaged.find((d) => d.name === "Zero Saved Trading").damaged, /TRN 101000000000000, Phone 972000000000/);
    const map = { Name: "name", TRN: "trn", Tel: "phone" };
    const rows = [{ Name: "Full Digits LLC", TRN: "100123456700003" }, { Name: "Cut Digits LLC", TRN: "1.00123E+14" }, { Name: "Broken Saved Trading", TRN: "100123456711113" }, { Name: "Zero Saved Trading", TRN: "100123456722223", Tel: "06 744 9999" }];
    const done = ok(await run("party-import.runPartyImport", { side: "customer", rows, mapping: map }));
    assert.deepEqual([done.created, done.filled, done.waiting], [1, 2, 1]);
    const saved = await booksQuery("select name, trn, phone1 from customers order by name");
    assert.deepEqual(saved.map((r) => [r.name, r.trn]), [["Broken Saved Trading", "100123456711113"], ["Full Digits LLC", "100123456700003"], ["Zero Saved Trading", "100123456722223"]]);
    assert.equal(saved[2].phone1, "06 744 9999", "a damaged saved phone is replaced too");
    ok(await run("party-import.undoPartyImport", { id: done.batchId, hiSecPin: "5555" }));
    assert.equal((await booksQuery("select trn from customers where name = 'Broken Saved Trading'"))[0].trn, "1.00123E+14", "Undo puts the old value back");
    const zero = (await booksQuery("select trn, phone1 from customers where name = 'Zero Saved Trading'"))[0];
    assert.deepEqual([zero.trn, zero.phone1], ["101000000000000", "972000000000"]);
  });
});
