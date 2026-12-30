// Fix 787: petty cash sheets on the real books server (real bundle). Money handed to a person moves in the ledger at once (cash or bank account to the
// Petty cash account); expenses stay notes until the month is posted as ONE journal paid from the Petty cash account.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";
import { hashPassword } from "../src/lib/password.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const HOST_TOKEN = "host-token-test";
const trusted = { "x-sjmr-host-token": HOST_TOKEN };
const PIN = "2468";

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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix787-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.value; };
const refused = (r, re) => { assert.notEqual(r.status, 200, "should be refused"); if (re) assert.match(JSON.stringify(r.json), re); };

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix787-"));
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
    await booksQuery("update settings set hi_sec_pin = $1, coh_enabled = true, coh_xlsx_path = $2 where id = 'company'", [await hashPassword(PIN), path.join(os.tmpdir(), "x.xlsx")]);
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-poster", "poster", "Poster", "ADMIN", "{}"],
      ["s-viewer", "viewer", "Viewer", "VIEWER", "{}"],
    ]) {
      await booksQuery(`insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`, [id, `user-${user}`, user, name, role, perms, "plain$x"]);
    }
    for (const [id, code, name, type, kind] of [
      ["a1", "9101", "Cash on hand", "ASSET", "cash"], ["a2", "9102", "Bank current", "ASSET", "bank"], ["a3", "9103", "Petty cash", "ASSET", "cash"],
      ["eq1","9301","Opening equity","EQUITY",""],["inc1","9302","Cash overage","INCOME",""],
      ["e1", "9201", "Travel", "EXPENSE", ""], ["e2", "9202", "Vehicle fuel", "EXPENSE", ""], ["e3", "9203", "Vehicle washing", "EXPENSE", ""],
    ]) await booksQuery("insert into accounts(id,code,name,type,account_kind,is_active) values($1,$2,$3,$4,$5,true) on conflict do nothing", [id, code, name, type, kind || null]);
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const vouchers = async () => booksQuery("select id, jv_no, status, reversed_by from vouchers order by entry_no");
const lines = async (voucherId) => booksQuery("select account_code, debit, credit from voucher_lines where voucher_id = $1 order by account_code", [voucherId]);
const D = (x) => Number(x);

test("Fix 787: people, handover journals, notes-only expenses, one month journal, lock and undo", async () => {
  await withBooks(async () => {
    refused(await run("petty-cash.getPettyCash", {}, "user-viewer", "GET"), /Petty cash permission/);
    const first = ok(await run("petty-cash.getPettyCash", {}, "user-admin", "GET"));
    assert.deepEqual(first.people, []);
    assert.equal(first.pettyAccount, null);
    assert.ok(first.cash.some((a) => a.code === "9103"), "cash and bank accounts are the choices");

    const ahmed = ok(await run("petty-cash.savePettyPerson", { name: "Ahmed K.", opening: 33.75 })).id;
    const rashid = ok(await run("petty-cash.savePettyPerson", { name: "Rashid M.", opening: 0 })).id;
    refused(await run("petty-cash.savePettyPerson", { name: "ahmed k." }), /already exists/);

    const contact = {id:ahmed,name:"Ahmed K.",opening:33.75};
    const holderMobile = async () => ok(await run("petty-cash.getPettyCash", {}, "user-admin", "GET")).people.find(p=>p.id===ahmed).mobile;
    refused(await run("petty-cash.savePettyPerson",{...contact,mobile:"bad"}),/WhatsApp number/);
    ok(await run("petty-cash.savePettyPerson",{...contact,mobile:"12025550123"}));
    ok(await run("petty-cash.savePettyPerson",contact));
    assert.equal(await holderMobile(),"12025550123");
    ok(await run("petty-cash.savePettyPerson",{...contact,mobile:""}));
    assert.equal(await holderMobile(),"");

    // no Petty cash account yet: handing over cash is refused
    refused(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-01", kind: "RECEIVED", amount: 350, from: "9101" }), /Petty cash account/);
    refused(await run("petty-cash.savePettyAccount", { code: "9201" }), /cash or bank/);
    ok(await run("petty-cash.savePettyAccount", { code: "9103" }));
    refused(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-01", kind: "RECEIVED", amount: 350, from: "9103" }), /different account/);
    refused(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-01", kind: "RECEIVED", amount: 350, from: "9201" }), /cash or bank/);

    // money handed over: Dr Petty cash, Cr the account it came from, at once
    const r1 = ok(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-01", kind: "RECEIVED", description: "Cash from manager", amount: 350, from: "9101" }));
    assert.match(r1.jvNo, /\S/);
    let vs = await vouchers();
    assert.equal(vs.length, 1);
    assert.deepEqual((await lines(vs[0].id)).map((l) => [l.account_code, D(l.debit), D(l.credit)]), [["9101", 0, 350], ["9103", 350, 0]]);
    const r2 = ok(await run("petty-cash.savePettyEntry", { personId: rashid, date: "2026-12-02", kind: "RECEIVED", amount: 200, from: "9102" }));
    assert.ok(r2.id);

    // expenses are notes: the typed sums are kept apart, nothing is posted
    const p1 = ok(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-03", kind: "PAID", description: "Taxi and parking", amount: 165, calc: "120+45", lines: [{ code: "9201", amount: 165 }] }));
    const p2 = ok(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-10", kind: "PAID", description: "Diesel, car wash", amount: 261, lines: [{ code: "9202", amount: 200 }, { code: "9203", amount: 61 }] }));
    ok(await run("petty-cash.savePettyEntry", { personId: rashid, date: "2026-12-11", kind: "PAID", description: "Taxi", amount: 40, lines: [{ code: "9201", amount: 40 }] }));
    assert.equal((await vouchers()).length, 2, "Paid entries post nothing");
    refused(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-12", kind: "PAID", amount: 100, lines: [{ code: "9202", amount: 60 }, { code: "9203", amount: 30 }] }), /add up to 90.00, not 100.00/);
    refused(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-12", kind: "PAID", amount: 10, lines: [{ code: "9999", amount: 10 }] }), /active posting account/);
    refused(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-12", kind: "PAID", amount: 0, lines: [{ code: "9201", amount: 0 }] }), /above zero/);
    // markup in the sums text is dropped, a plain number is not a calculation
    const odd = ok(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-12", kind: "PAID", amount: 50, calc: "<b>50</b>", lines: [{ code: "9201", amount: 50 }] }));
    const sheetBefore = ok(await run("petty-cash.getPettySheet", { personId: ahmed, month: "2026-12" }, "user-admin", "GET"));
    assert.equal(sheetBefore.rows.find((r) => r.id === odd.id).calcText, "");
    ok(await run("petty-cash.deletePettyEntry", { id: odd.id }));

    const sheet = ok(await run("petty-cash.getPettySheet", { personId: ahmed, month: "2026-12" }, "user-admin", "GET"));
    assert.equal(sheet.carried, 33.75);
    assert.deepEqual(sheet.rows.map((r) => [r.calcText, r.balance]), [["", 383.75], ["120+45", 218.75], ["200+61", -42.25]]);
    assert.equal(sheet.rows[0].expenseLabel, "From Cash on hand");
    assert.equal(sheet.rows[2].expenseLabel, "Split (2)");
    assert.equal(sheet.closing, -42.25, "a negative balance is allowed");
    assert.ok(p1.id && p2.id);
    const range = {from:"2026-12-02",to:"2027-01-01"};
    const filter = {personId:ahmed,month:"2026-12",range};
    const period = ok(await run("petty-cash.getPettySheet",filter,"user-admin","GET"));
    assert.equal(period.carried,383.75);
    assert.equal(period.closing,-42.25);
    assert.equal(period.rows.length,2);
    const all = ok(await run("petty-cash.pettyLookup",{...filter,mode:"range",personId:""},"user-admin","GET"));
    assert.equal(all.summary.find(r=>r.id===ahmed).balance,period.closing);
    refused(await run("petty-cash.getPettySheet",{...filter,range:{from:range.to,to:range.from}},"user-admin","GET"),/chronological/);

    const bill = { personId: ahmed, date: "2026-12-04", kind: "PAID", amount: 105, purchaseBill: true, billNumber: "B-21",
      lines: [{ code: "9201", amount: 100 }, { code: "9202", amount: 5 }] };
    const savedBill = ok(await run("petty-cash.savePettyEntry", bill));
    const withBill = ok(await run("petty-cash.getPettySheet", { personId: ahmed, month: "2026-12" }, "user-admin", "GET"));
    assert.equal(withBill.closing, -147.25);
    assert.match(withBill.rows.find(row => row.id === savedBill.id).expenseLabel, /Purchase bill · B-21/);
    // Fix 826: a cash purchase linked to its bill shows the supplier (the name saved with the quick bill)
    await booksQuery("update petty_cash_entries set purchase_id = 'pb-826' where id = $1", [savedBill.id]);
    await booksQuery("insert into petty_cash_controls(id, value) values('quick:pb-826', $1)", [JSON.stringify({ name: "Al Noor Trading", trn: "" })]);
    const withSupplier = ok(await run("petty-cash.getPettySheet", { personId: ahmed, month: "2026-12" }, "user-admin", "GET"));
    assert.match(withSupplier.rows.find(row => row.id === savedBill.id).expenseLabel, /Cash purchase · Bill B-21 · Al Noor Trading$/);
    await booksQuery("update petty_cash_entries set purchase_id = null where id = $1", [savedBill.id]);
    await booksQuery("delete from petty_cash_controls where id = 'quick:pb-826'");
    const review = () => run("petty-cash.previewPettyPost", { month: "2026-12" }, "user-admin", "GET").then(ok);
    assert.equal((await review()).excluded, 105);
    ok(await run("petty-cash.savePettyEntry", { ...bill, id: savedBill.id, purchaseBill: false }));
    assert.equal((await review()).total, 571);
    ok(await run("petty-cash.savePettyEntry", { ...bill, id: savedBill.id, billNumber: "" }));
    assert.equal((await review()).excluded, 105);

    // posting the month: ONE journal, a debit per expense, one credit to the Petty cash account
    const preview = ok(await run("petty-cash.previewPettyPost", { month: "2026-12" }, "user-admin", "GET"));
    assert.deepEqual(preview.problems, []);
    assert.equal(preview.total, 466);
    assert.deepEqual(preview.rows.map((r) => [r.code, r.total]), [["9201", 205], ["9202", 200], ["9203", 61]]);
    assert.equal(preview.pettyAccount.code, "9103");
    const posted = ok(await run("petty-cash.postPettyMonth", { month: "2026-12", requestId: "req-1234567890-abcdef" }));
    assert.equal(posted.total, 466);
    vs = await vouchers();
    assert.equal(vs.length, 3);
    assert.deepEqual((await lines(posted.id)).map((l) => [l.account_code, D(l.debit), D(l.credit)]), [["9103", 0, 466], ["9201", 205, 0], ["9202", 200, 0], ["9203", 61, 0]]);
    refused(await run("petty-cash.postPettyMonth", { month: "2026-12", requestId: "req-1234567890-abcdeg" }), /already posted/);

    // the month is locked
    refused(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-12-20", kind: "PAID", amount: 5, lines: [{ code: "9201", amount: 5 }] }), /already posted/);
    refused(await run("petty-cash.deletePettyEntry", { id: p1.id }), /already posted/);
    refused(await run("petty-cash.savePettyEntry", { id: r1.id, personId: ahmed, date: "2026-12-01", kind: "RECEIVED", amount: 360, from: "9101", hiSecPin: PIN }), /already posted/);

    // trial balance: every voucher balances
    const tb = (await booksQuery("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines"))[0];
    assert.equal(D(tb.d), D(tb.c));

    // undo needs the Hi-Sec PIN and a reason; the journal is reversed, the entries are free again
    refused(await run("petty-cash.undoPettyPost", { postId: posted.postId, reason: "wrong month" }), /./);
    refused(await run("petty-cash.undoPettyPost", { postId: posted.postId, reason: "x", hiSecPin: PIN }), /reason/);
    ok(await run("petty-cash.undoPettyPost", { postId: posted.postId, reason: "posted too early", hiSecPin: PIN }));
    // Fix 825: the journal is deleted fully (no reversal kept); Logs keeps a copy
    assert.equal((await vouchers()).find((v) => v.id === posted.id), undefined, "original journal deleted, not reversed");
    assert.equal((await lines(posted.id)).length, 0);
    assert.ok((await booksQuery("select 1 from audit_logs where action = 'ERASE_JOURNAL' and entity_id = $1", [posted.id])).length, "Logs keeps the deleted journal");
    refused(await run("petty-cash.undoPettyPost", { postId: posted.postId, reason: "again please", hiSecPin: PIN }), /already undone/);
    const reopened = ok(await run("petty-cash.previewPettyPost", { month: "2026-12" }, "user-admin", "GET"));
    assert.equal(reopened.total, 466, "entries are free again");
    const base = {personId:ahmed,month:"2026-12"};
    const control = data=>run("petty-cash.pettyControl",{...base,...data});
    const reviewControls = async()=>ok(await run("petty-cash.pettyReview",{...base,today:"2027-01-06"},"user-admin","GET"));
    const back = {...base,date:"2026-12-27",kind:"RETURNED",amount:10,from:"9101"};
    refused(await run("petty-cash.savePettyEntry",back),/enable/i);
    ok(await control({action:"options",options:{returns:true,count:true,limits:true,approval:true,check:true,opening:true,receipts:true}}));
    const beforeReturn = await reviewControls();
    ok(await run("petty-cash.savePettyEntry",back));
    const afterReturn = await reviewControls();
    assert.equal(afterReturn.check.ledger,beforeReturn.check.ledger-10);
    assert.equal(afterReturn.check.sheets,beforeReturn.check.sheets-10);
    assert.ok(afterReturn.warnings.some(w=>w.includes("await posting")));
    ok(await control({action:"limit",amount:100}));
    const sheetNow = ok(await run("petty-cash.getPettySheet",base,"user-admin","GET"));
    ok(await control({action:"count",amount:20,expected:sheetNow.closing}));
    assert.equal((await reviewControls()).count.amount,20);
    const previewControls = async()=>ok(await run("petty-cash.previewPettyPost",{month:base.month},"user-admin","GET"));
    ok(await control({action:"approve",reason:(await previewControls()).signature,pin:PIN}));
    assert.ok((await previewControls()).approved);
    refused(await run("petty-cash.postPettyMonth",{month:base.month,requestId:"same-admin-123456789"}),/different user/);
    const receipt="data:application/pdf;base64,JVBERi0xLjQKJSVFT0YK";
    const draftBill = ok(await run("petty-cash.savePettyEntry",{...base,date:"2026-12-28",kind:"PAID",amount:12,lines:[{code:"9201",amount:12}],purchaseBill:true,createBill:true,receipt}));
    assert.equal(ok(await run("petty-cash.pettyReceipt",{id:draftBill.id},"user-admin","GET")),receipt);
    refused(await run("petty-cash.pettyReceipt",{id:draftBill.id},"user-viewer","GET"),/permission/);
    assert.equal((await previewControls()).approved,"");
    assert.equal((await previewControls()).total,478);
    ok(await run("petty-cash.deletePettyEntry",{id:draftBill.id}));
    const countAdjust={action:"count",expected:sheetNow.closing,amount:21,account:"9302",reason:"Count variance",pin:PIN};
    ok(await control(countAdjust));
    refused(await control(countAdjust),/changed/);
    assert.equal(ok(await run("petty-cash.getPettySheet",base,"user-admin","GET")).closing,21);
    const newPerson=ok(await run("petty-cash.savePettyPerson",{name:"Opening test",opening:20,openingDate:"2026-12-01"}));
    const openingPost={action:"opening",personId:newPerson.id,expected:20,account:"9301",reason:"Initial cash",pin:PIN};
    ok(await control(openingPost));
    refused(await control(openingPost),/once/);
    assert.equal((await reviewControls()).check.difference,beforeReturn.check.difference);
    ok(await run("petty-cash.savePettyEntry", { id: p1.id, personId: ahmed, date: "2026-12-03", kind: "PAID", description: "Taxi and parking", amount: 170, calc: "120+50", lines: [{ code: "9201", amount: 170 }] }));
    const finalReview=await previewControls();
    ok(await control({action:"approve",reason:finalReview.signature,pin:PIN}));
    ok(await run("petty-cash.postPettyMonth",{month:base.month,requestId:"different-poster-123456789"},"user-poster"));
    assert.equal((await reviewControls()).check.unposted,0);
    const month794="2027-01", date794="2027-01-02";
    const op=data=>control({month:month794,...data});
    const look=async(mode,extra={})=>ok(await run("petty-cash.pettyLookup",{...base,month:month794,mode,...extra},"user-admin","GET"));
    ok(await op({action:"options",options:{budget:true,monthlyBudget:10,closing:true,overview:true,compare:true,carry:true,transfer:true,history:true,bulk:true,duplicates:true,negative:true,block:true,search:true,repeat:true,exclude:true,missing:true,check:true}}));
    const transfer={action:"transfer",date:date794,requestId:"transfer-794-test",to:rashid,amount:5};
    const before794=(await look("summary")).summary;
    ok(await op(transfer));
    refused(await op(transfer),/./);
    const after794=(await look("summary")).summary;
    assert.equal(after794.find(p=>p.id===ahmed).balance,before794.find(p=>p.id===ahmed).balance-5);
    assert.equal(after794.find(p=>p.id===rashid).balance,before794.find(p=>p.id===rashid).balance+5);
    const grid={action:"grid",date:date794,requestId:"batch-794-test",rows:[{code:"9201",description:"Parking794",amount:2},{code:"9202",description:"Fuel794",amount:4}]};
    refused(await op({...grid,rows:[grid.rows[0],{...grid.rows[1],code:"bad"}]}),/Row 2/);
    ok(await op(grid));
    refused(await op({...grid,rows:[grid.rows[0]],requestId:"different-id-794"}),/duplicate/);
    refused(await op({...transfer,amount:99,requestId:"large-794-test"}),/Insufficient/);
    const monthReview=ok(await run("petty-cash.pettyReview",{...base,month:month794,today:date794},"user-admin","GET"));
    assert.equal(monthReview.review.spent,6);
    assert.equal(monthReview.review.remaining,4);
    assert.equal(monthReview.review.posting,"Awaiting posting");
    const next=ok(await run("petty-cash.getPettySheet",{...base,month:month794},"user-admin","GET"));
    assert.equal(next.closing,after794.find(p=>p.id===ahmed).balance-6);
    refused(await op({...grid,date:"2027-01-01",requestId:"backdate-795",rows:[{...grid.rows[0],amount:before794.find(p=>p.id===ahmed).balance}]}),/Insufficient.*2027-01-02/);
    const found=(await look("search",{query:"Parking794"})).rows;
    assert.equal(found.length,1);
    const edited={...found[0],description:"Parking corrected",excluded:"Paid in ledger JV123"};
    ok(await run("petty-cash.savePettyEntry",edited));
    refused(await run("petty-cash.savePettyEntry",edited),/changed/);
    assert.equal(ok(await run("petty-cash.previewPettyPost",{month:month794},"user-admin","GET")).total,4);
    assert.ok((await look("history")).history.length);
    assert.ok((await look("repeat")).rows.length);
    assert.equal((await look("summary")).comparison.find(r=>r.code==="9202").current,4);

  });
});

test("Fix 787: changing or deleting a handover reverses its journal; a deleted handover leaves no journal lines", async () => {
  await withBooks(async () => {
    const ahmed = ok(await run("petty-cash.savePettyPerson", { name: "Ahmed K." })).id;
    ok(await run("petty-cash.savePettyAccount", { code: "9103" }));
    const h = ok(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-11-15", kind: "RECEIVED", amount: 250, from: "9101" }));
    const one = (await vouchers())[0];
    // changed amount and source account: Fix 819, the first journal is deleted fully (Hi-Sec PIN, no reversal kept) and a new one is posted
    refused(await run("petty-cash.savePettyEntry", { id: h.id, personId: ahmed, date: "2026-11-15", kind: "RECEIVED", amount: 300, from: "9102" }), /PIN/);
    ok(await run("petty-cash.savePettyEntry", { id: h.id, personId: ahmed, date: "2026-11-15", kind: "RECEIVED", amount: 300, from: "9102", hiSecPin: PIN }));
    const all = await vouchers();
    assert.equal(all.length, 1, "only the new journal is left");
    assert.ok(!all.some((v) => v.id === one.id), "the first journal is erased");
    const net = await booksQuery("select account_code, sum(debit - credit) as n from voucher_lines where account_code in ('9101','9102','9103') group by account_code order by account_code");
    assert.deepEqual(net.map((r) => [r.account_code, D(r.n)]), [["9102", -300], ["9103", 300]], "only the new handover is left in the ledger (9101 has no lines left)");

    // an entry that is not sent can still be deleted: Fix 818, its journal is deleted fully (Hi-Sec PIN, no reversal kept)
    const h2 = ok(await run("petty-cash.savePettyEntry", { personId: ahmed, date: "2026-11-16", kind: "RECEIVED", amount: 80, from: "9101" }));
    const h2Journal = (await booksQuery("select voucher_id from petty_cash_entries where id=$1", [h2.id]))[0].voucher_id;
    const vouchersBefore = (await vouchers()).length;
    refused(await run("petty-cash.deletePettyEntry", { id: h2.id }), /PIN/);
    ok(await run("petty-cash.deletePettyEntry", { id: h2.id, hiSecPin: PIN }));
    assert.equal((await vouchers()).length, vouchersBefore - 1, "the handover journal is erased, no reversal is made");
    assert.equal((await booksQuery("select id from voucher_lines where voucher_id=$1", [h2Journal])).length, 0);
    const net2 = await booksQuery("select coalesce(sum(debit - credit),0) as n from voucher_lines where account_code = '9103'");
    assert.equal(D(net2[0].n), 300);
    const del = "petty-cash.deletePettyEntry";
    refused(await run(del, { id: h.id, hiSecPin: PIN }, "user-viewer"), /Petty cash permission/);
    ok(await run(del, { id: h.id, hiSecPin: PIN }));
    refused(await run(del, { id: h.id, hiSecPin: PIN }), /not found/);
    assert.equal((await booksQuery("select id from petty_cash_entries where id=$1",[h.id])).length,0);
    const after = await booksQuery("select account_code, sum(debit-credit) as n from voucher_lines where account_code in ('9102','9103') group by account_code");
    assert.ok(after.every(row=>D(row.n)===0), "both accounts are back to zero (Fix 818: an erased journal leaves no lines)");
  });
});

test("petty cash quick expense options save only existing expense groups", async () => {
  await withBooks(async () => {
    const group = ok(await run("expense-entry.saveExpenseGroup", {
      name:"Quick site expenses", rememberAmounts:true, items:[{ code:"9201", amount:35 }],
    }));
    const config = { action:"options", month:"2026-12", personId:"" };
    const saveOptions = (groupIds, user = "user-admin") => run("petty-cash.pettyControl",
      { ...config, options:{ quick:true, quickExpenseGroupIds:groupIds } }, user);
    refused(await saveOptions([group.id], "user-viewer"), /Petty cash permission|Administrator/);
    refused(await saveOptions(["9201"]), /expense group/);
    refused(await saveOptions([group.id,group.id]), /different expense groups/);
    ok(await saveOptions([group.id]));
    const load = async () => ok(await run("petty-cash.getPettyCash", {}, "user-admin", "GET"));
    const saved = await load();
    assert.deepEqual(saved.features.quickExpenseGroupIds,[group.id]);
    assert.equal(saved.groups.find(item=>item.id===group.id).items[0].amount,35);
    ok(await run("petty-cash.pettyControl",{ ...config, options:{ quick:false } }));
    assert.deepEqual((await load()).features.quickExpenseGroupIds,[group.id]);
    ok(await saveOptions([]));
    assert.deepEqual((await load()).features.quickExpenseGroupIds,[]);
  });
});

test("Fix 787: source pins (permission tick, manifest, calculator report, Expense Entry tab, COH kind)", () => {
  const read = (f) => fs.readFileSync(path.join(repo, f), "utf8");
  assert.match(read("src/lib/permissions.ts"), /key: "pettyCash"/);
  const manifest = read("desktop/server-fns-manifest.mjs");
  for (const n of ["getPettyCash", "getPettySheet", "previewPettyPost", "savePettyAccount", "savePettyPerson", "savePettyEntry", "deletePettyEntry", "postPettyMonth", "undoPettyPost"]) assert.match(manifest, new RegExp(`"petty-cash\\.${n}"`));
  assert.match(read("src/components/expense-entry.tsx"), /Petty cash<\/button>/);
  assert.match(read("src/components/calculator-amount.tsx"), /onExpression/);
  assert.match(read("src/lib/report-design.ts"), /"petty-cash": rs\("Petty cash sheet"/);
  assert.match(read("migrations/0148_petty_cash.sql"), /petty_cash_entries/);
  assert.match(read("desktop/feature-schema.mjs"), /petty_cash_posts/);
  assert.match(read("src/lib/coh-excel.ts"), /"receipt" \| "payment" \| "petty"/);
});

test("Fix 788: the Petty cash account can be made from the page (asset, cash class, chosen at once)", async () => {
  await withBooks(async () => {
    refused(await run("petty-cash.createPettyAccount", {}, "user-viewer"), /Petty cash permission/);
    const made = ok(await run("petty-cash.createPettyAccount", { name: "Petty Cash" }, "user-admin"));
    assert.match(made.code, /^\d+$/);
    const row = await booksQuery("select type, account_kind, is_active from accounts where code = $1", [made.code]);
    assert.equal(row[0].type, "ASSET"); assert.equal(row[0].account_kind, "cash"); assert.equal(row[0].is_active, true);
    const o = ok(await run("petty-cash.getPettyCash", {}, "user-admin", "GET"));
    assert.equal(o.pettyAccount.code, made.code);
    assert.ok(o.cash.some((a) => a.code === made.code), "the new account is a cash choice");
  });
});

test("Fix 789: entries keep their time and follow it (newest last); a window that sends no time gets the main PC's time", async () => {
  await withBooks(async () => {
    ok(await run("petty-cash.savePettyAccount", { code: "9103" }));
    const p = ok(await run("petty-cash.savePettyPerson", { name: "Ahmed K." })).id;
    ok(await run("petty-cash.savePettyEntry", { personId: p, date: "2026-12-17", time: "16:30", kind: "RECEIVED", amount: 500, from: "9101", description: "late" }));
    ok(await run("petty-cash.savePettyEntry", { personId: p, date: "2026-12-17", time: "09:10", kind: "PAID", amount: 40, description: "early", calc: "20+20", lines: [{ code: "9201", amount: 40, calc: "" }] }));
    const noTime = ok(await run("petty-cash.savePettyEntry", { personId: p, date: "2026-12-18", kind: "PAID", amount: 10, description: "no time sent", lines: [{ code: "9201", amount: 10 }] }));
    const sheet = ok(await run("petty-cash.getPettySheet", { personId: p, month: "2026-12" }, "user-admin", "GET"));
    assert.deepEqual(sheet.rows.map((r) => r.description), ["early", "late", "no time sent"], "same day in time order, later day after");
    assert.deepEqual(sheet.rows.map((r) => r.time).slice(0, 2), ["09:10", "16:30"]);
    assert.match(sheet.rows[2].time, /^([01]\d|2[0-3]):[0-5]\d$/, "the main PC's own time was filled in");
    assert.deepEqual(sheet.rows.map((r) => r.balance), [-40, 460, 450]);
    // an edit keeps the time unless a new one is sent
    ok(await run("petty-cash.savePettyEntry", { id: noTime.id, personId: p, date: "2026-12-18", kind: "PAID", amount: 12, description: "no time sent", lines: [{ code: "9201", amount: 12 }] }));
    const again = ok(await run("petty-cash.getPettySheet", { personId: p, month: "2026-12" }, "user-admin", "GET"));
    assert.equal(again.rows[2].time, sheet.rows[2].time);
  });
});

test("Fix 789: the month journal is made in the Journals screen (reference PETTY-YYYY-MM); once it is live the month is locked, reversing it opens the month again", async () => {
  await withBooks(async () => {
    ok(await run("petty-cash.savePettyAccount", { code: "9103" }));
    const p = ok(await run("petty-cash.savePettyPerson", { name: "Ahmed K." })).id;
    const e1 = ok(await run("petty-cash.savePettyEntry", { personId: p, date: "2026-12-05", time: "10:00", kind: "PAID", amount: 40, lines: [{ code: "9201", amount: 40 }] }));
    const pre = ok(await run("petty-cash.previewPettyPost", { month: "2026-12" }, "user-admin", "GET"));
    assert.equal(pre.total, 40); assert.equal(pre.posted, null);
    const jv = ok(await run("ledger.saveJournal", { date: "2026-12-31", refNo: "PETTY-2026-12", narration: "Petty cash expenses December 2026", lines: [{ code: "9201", debit: 40, credit: 0 }, { code: "9103", debit: 0, credit: 40 }] }));
    const sheet = ok(await run("petty-cash.getPettySheet", { personId: p, month: "2026-12" }, "user-admin", "GET"));
    assert.ok(sheet.posted && sheet.posted.viaJournal === true && sheet.posted.jvNo, "a live journal with that reference means the month is posted");
    refused(await run("petty-cash.savePettyEntry", { personId: p, date: "2026-12-06", kind: "PAID", amount: 5, lines: [{ code: "9201", amount: 5 }] }), /already posted[\s\S]*Delete post in Petty cash/);
    refused(await run("petty-cash.deletePettyEntry", { id: e1.id }), /already posted/);
    refused(await run("ledger.deleteJournal", { id: jv.id, hiSecPin: PIN }), /reason for reopening/);
    ok(await run("ledger.deleteJournal", { id: jv.id, hiSecPin: PIN, pettyReason:"Correct expense allocation" }));
    const open = ok(await run("petty-cash.getPettySheet", { personId: p, month: "2026-12" }, "user-admin", "GET"));
    assert.equal(open.posted, null, "the reversed journal opens the month again");
    ok(await run("petty-cash.savePettyEntry", { personId: p, date: "2026-12-06", kind: "PAID", amount: 5, lines: [{ code: "9201", amount: 5 }] }));
  });
});

test("Fix 825: Delete post in Petty cash deletes the month journal fully (no reversal) and opens the month", async () => {
  await withBooks(async () => {
    ok(await run("petty-cash.savePettyAccount", { code: "9103" }));
    const p = ok(await run("petty-cash.savePettyPerson", { name: "Omar K" })).id;
    ok(await run("petty-cash.savePettyEntry", { personId: p, date: "2026-12-05", kind: "PAID", amount: 40, lines: [{ code: "9201", amount: 40 }] }));
    const jv = ok(await run("ledger.saveJournal", { date: "2026-12-31", refNo: "PETTY-2026-12", narration: "Petty cash expenses December 2026", lines: [{ code: "9201", debit: 40, credit: 0 }, { code: "9103", debit: 0, credit: 40 }] }));
    const count = async () => Number((await booksQuery("select count(*) as n from vouchers"))[0].n);
    const before = await count();
    refused(await run("petty-cash.undoPettyPost", { month: "2026-12", reason: "late bill to add" }), /./);
    refused(await run("petty-cash.undoPettyPost", { month: "2026-12", reason: "x", hiSecPin: PIN }), /reason/);
    refused(await run("petty-cash.undoPettyPost", { month: "2026-11", reason: "late bill to add", hiSecPin: PIN }), /not posted/);
    ok(await run("petty-cash.undoPettyPost", { month: "2026-12", reason: "late bill to add", hiSecPin: PIN }));
    assert.equal(await count(), before - 1, "the journal is gone and no reversal was added");
    assert.equal((await booksQuery("select 1 from vouchers where id = $1", [jv.id])).length, 0);
    assert.equal((await booksQuery("select 1 from voucher_lines where voucher_id = $1", [jv.id])).length, 0);
    assert.ok((await booksQuery("select 1 from audit_logs where action = 'ERASE_JOURNAL' and entity_id = $1", [jv.id])).length, "Logs keeps a copy");
    const open = ok(await run("petty-cash.getPettySheet", { personId: p, month: "2026-12" }, "user-admin", "GET"));
    assert.equal(open.posted, null, "the month is open again");
    ok(await run("petty-cash.savePettyEntry", { personId: p, date: "2026-12-20", kind: "PAID", amount: 5, lines: [{ code: "9201", amount: 5 }] }));
    assert.equal(ok(await run("petty-cash.previewPettyPost", { month: "2026-12" }, "user-admin", "GET")).total, 45, "the late entry joins the next post");
    const tb = (await booksQuery("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines"))[0];
    assert.equal(Number(tb.d), Number(tb.c));
  });
});

test("petty cash date-range journals lock and reopen only their reviewed expenses", async () => {
  await withBooks(async () => {
    const month = "2026-12";
    ok(await run("petty-cash.savePettyAccount", { code:"9103" }));
    const personId = ok(await run("petty-cash.savePettyPerson", { name:"Range expenses" })).id;
    const add = (date, amount, patch={}) => run("petty-cash.savePettyEntry",
      {personId,date,kind:"PAID",amount,lines:[{code:"9201",amount}],...patch});
    const before = ok(await add("2026-11-29",8));
    const first = ok(await add("2026-11-30",12));
    const second = ok(await add("2026-12-01",18));
    const excluded = ok(await add("2026-12-02",7,{purchaseBill:true,billNumber:"V-12"}));
    const after = ok(await add("2026-12-03",42));
    const range = {from:"2026-11-30",to:"2026-12-02"};
    const preview = (selected=range) => run("petty-cash.previewPettyPost",{month,range:selected},"user-admin","GET");
    const control = (action, patch={}, user="user-admin") => run("petty-cash.pettyControl",{action,month,personId,...patch},user);
    const config = ok(await preview());
    assert.equal(config.total,30);
    assert.equal(config.excluded,7);
    assert.match(config.refNo,/^PETTY-RANGE:2026-11-30:2026-12-02:/);
    refused(await preview({from:"2026-12-02",to:"2026-11-30"}),/valid From and To/);
    const draft = p => ({date:p.date,refNo:p.refNo,narration:"Petty cash expenses by date",
      lines:[{code:"9201",debit:p.total,credit:0},{code:"9103",debit:0,credit:p.total}]});
    ok(await add("2026-12-01",18,{id:second.id,description:"Changed after review"}));
    refused(await run("ledger.saveJournal",draft(config)),/Expenses changed/);

    ok(await control("options",{options:{approval:true}}));
    const reviewed = ok(await preview());
    const journalData = draft(reviewed);
    refused(await run("ledger.saveJournal",journalData),/Manager approval/);
    ok(await control("approve",{range,reason:reviewed.signature,pin:PIN}));
    refused(await run("ledger.saveJournal",journalData),/different user/);
    const journal = ok(await run("ledger.saveJournal",journalData,"user-poster"));

    const sheet = async m => ok(await run("petty-cash.getPettySheet",{personId,month:m},"user-admin","GET"));
    const nov = await sheet("2026-11");
    const dec = await sheet("2026-12");
    assert.equal(nov.posted,null);
    assert.equal(dec.posted,null);
    for (const id of [first.id,second.id]) {
      const row = [...nov.rows,...dec.rows].find(r=>r.id===id);
      assert.equal(row.postId,journal.id);
      assert.equal(row.jvNo,journal.jvNo);
    }
    for (const id of [before.id,excluded.id,after.id]) {
      assert.equal([...nov.rows,...dec.rows].find(r=>r.id===id).postId,"");
    }
    refused(await run("petty-cash.deletePettyEntry",{id:first.id}),/already posted/);
    refused(await add("2026-12-01",20,{id:second.id}),/already posted/);
    ok(await add("2026-12-03",44,{id:after.id}));
    ok(await add("2026-12-02",5));
    refused(await run("ledger.saveJournal",journalData,"user-poster"),/Expenses changed/);
    refused(await run("ledger.saveJournal",{...journalData,id:journal.id},"user-poster"),/new journal|Expenses changed/);
    const monthly = ok(await run("petty-cash.previewPettyPost",{month},"user-admin","GET"));
    assert.equal(monthly.total,49);
    const later = {from:"2026-12-03",to:"2026-12-05"};
    const laterPlan = ok(await preview(later));
    ok(await control("approve",{range:later,reason:laterPlan.signature,pin:PIN}));
    const laterJournal = ok(await run("ledger.saveJournal",draft(laterPlan),"user-poster"));
    refused(await run("ledger.deleteJournal",{id:journal.id,hiSecPin:PIN}),/Give a reason/);
    ok(await run("ledger.deleteJournal",{id:journal.id,hiSecPin:PIN,pettyReason:"Correct the listed expenses"}));
    const reopened = await sheet(month);
    assert.equal(reopened.rows.find(r=>r.id===second.id).postId,"");
    assert.equal(reopened.rows.find(r=>r.id===after.id).postId,laterJournal.id);
    ok(await add("2026-12-01",20,{id:second.id}));
  });
});

test("petty cash payments post directly to eligible expense and other ledger accounts", async () => {
  await withBooks(async () => {
    const month = "2026-12";
    const date = month + "-05";
    ok(await run("petty-cash.savePettyAccount", { code:"9103" }));
    const personId = ok(await run("petty-cash.savePettyPerson", { name:"Account payments" })).id;
    await booksQuery(`insert into accounts(id,code,name,type,account_kind,is_active) values
      ('pc-loan-owed','9711','Loan payable','LIABILITY','loan-payable',true),
      ('pc-loan-given','9712','Staff loan','ASSET','loan-receivable',true),
      ('pc-owner','9713','Owner current account','EQUITY','',true),
      ('pc-income','9714','Other income','REVENUE','',true),
      ('pc-inactive','9715','Inactive account','EXPENSE','',false),
      ('pc-parent','9716','Grouping account','EQUITY','',true),
      ('pc-child','9717','Equity adjustments','EQUITY','',true)`);
    await booksQuery("update accounts set parent_id='pc-parent' where id='pc-child'");
    const choices = ok(await run("petty-cash.getPettyCash",{},"user-admin","GET"));
    const allowed = new Set(choices.spendAccounts.map(account => account.code));
    for (const code of ["9201","9102","9711","9712","9713","9714","9717"]) assert.ok(allowed.has(code),code);
    for (const code of ["9103","2000","5000","3000","9715","9716"]) assert.ok(!allowed.has(code),code);
    assert.ok(!choices.expenses.some(account => account.code === "9711"));
    const draft = (code, patch={}) => ({personId,date,kind:"PAID",amount:10,lines:[{code,amount:10}],...patch});
    for (const code of ["9103","2000","5000","3000","9715","9716"]) {
      refused(await run("petty-cash.savePettyEntry",draft(code)),/active posting account/);
    }
    refused(await run("petty-cash.savePettyEntry",draft("9711",{createBill:true})),/expense account/);
    refused(await run("petty-cash.savePettyEntry",draft("9713",{purchaseBill:true})),/expense account/);
    const linked = ok(await run("petty-cash.savePettyEntry",draft("9711",{amount:30,lines:[{code:"9711",amount:10},{code:"9713",amount:20}]})));
    ok(await run("petty-cash.pettyControl",{action:"options",personId,month,options:{bulk:true}}));
    ok(await run("petty-cash.pettyControl",{action:"grid",personId,month,date,requestId:"other-accounts-petty",
      rows:[{code:"9712",amount:11},{code:"9102",amount:12},{code:"9714",amount:13}]}));
    const range = {from:date,to:date};
    const review = ok(await run("petty-cash.previewPettyPost",{month,range},"user-admin","GET"));
    assert.equal(review.total,66);
    assert.deepEqual(review.rows.map(row=>[row.code,row.total]),[["9102",12],["9711",10],["9712",11],["9713",20],["9714",13]]);
    const journal = {date,refNo:review.refNo,lines:[
      ...review.rows.map(row=>({code:row.code,debit:row.total,credit:0})),{code:"9103",credit:66,debit:0},
    ]};
    const changed = journal.lines.map(row=>row.code==="9711"?{...row,code:"9201"}:row);
    refused(await run("ledger.saveJournal",{...journal,lines:changed}),/Expenses changed/);
    const saved = ok(await run("ledger.saveJournal",journal));
    const posted = await booksQuery("select account_code, debit, credit from voucher_lines where voucher_id=$1 order by account_code",[saved.id]);
    assert.deepEqual(posted.map(row=>[row.account_code,D(row.debit),D(row.credit)]),
      [["9102",12,0],["9103",0,66],["9711",10,0],["9712",11,0],["9713",20,0],["9714",13,0]]);
    const sheet = ok(await run("petty-cash.getPettySheet",{personId,month},"user-admin","GET"));
    assert.equal(sheet.rows.find(row=>row.id===linked.id).postId,saved.id);
    assert.deepEqual(sheet.rows.find(row=>row.id===linked.id).lines.map(line=>line.code),["9711","9713"]);
    assert.equal(sheet.rows.find(row=>row.lines[0]?.code==="9712").expenseLabel,"Staff loan");
    assert.equal(sheet.posted,null);

    ok(await run("petty-cash.savePettyEntry",draft("9711",{date:month+"-06"})));
    refused(await run("ledger.saveJournal",{date:month+"-31",refNo:"PETTY-"+month,lines:[{code:"9201",debit:10,credit:0},{code:"9103",debit:0,credit:10}]}),/Expenses changed/);
    ok(await run("ledger.saveJournal",{date:month+"-31",refNo:"PETTY-"+month,lines:[{code:"9711",debit:10,credit:0},{code:"9103",debit:0,credit:10}]}));
  });
});

test("Fix 810: Expense Entry also posts to current, loan and other petty cash accounts", async () => {
  await withBooks(async () => {
    await booksQuery(`insert into accounts(id,code,name,type,account_kind,is_active) values
      ('ee-loan','9711','Loan payable','LIABILITY','loan-payable',true),
      ('ee-owner','9713','Owner current account','EQUITY','',true),
      ('ee-inactive','9715','Inactive account','EXPENSE','',false)`);
    const choices = ok(await run("expense-entry.getExpenseEntry", {}, "user-admin", "GET"));
    const codes = choices.expenses.map(account => account.code);
    for (const code of ["9201","9711","9713"]) assert.ok(codes.includes(code), code);
    for (const code of ["2000","9715"]) assert.ok(!codes.includes(code), code);
    assert.ok(codes.indexOf("9201") < codes.indexOf("9711"), "expenses are listed first");
    const expense = (items, payments, requestId) => run("expense-entry.saveExpense", { requestId, date: "2026-12-05", items, payments });
    const saved = ok(await expense([{ code: "9711", amount: 10 }, { code: "9713", amount: 20 }], [{ code: "9101", amount: 30 }], "fix810-expense-other-1"));
    const posted = await lines(saved.id);
    assert.deepEqual(posted.map(row => [row.account_code, D(row.debit), D(row.credit)]), [["9101",0,30],["9711",10,0],["9713",20,0]]);
    refused(await expense([{ code: "9101", amount: 5 }], [{ code: "9101", amount: 5 }], "fix810-expense-same-1"), /same account as Paid from/);
    refused(await expense([{ code: "9715", amount: 5 }], [{ code: "9101", amount: 5 }], "fix810-expense-inactive"), /expense or account/);
    refused(await expense([{ code: "2000", amount: 5 }], [{ code: "9101", amount: 5 }], "fix810-expense-receivable"), /expense or account/);
    ok(await run("expense-entry.saveExpenseGroup", { name: "Loan and owner", items: [{ code: "9711" }, { code: "9713" }] }));
    refused(await run("expense-entry.saveExpenseGroup", { name: "Bad group", items: [{ code: "9715" }] }), /expense or account/);
    const tb = (await booksQuery("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines"))[0];
    assert.equal(D(tb.d), D(tb.c));
  });
});

test("Fix 811: Expense Entry lists recent accounts and saved vouchers; petty split lines keep their description", async () => {
  await withBooks(async () => {
    const expense = async (items, requestId, date = "2026-12-05") => ok(await run("expense-entry.saveExpense", { requestId, date, items, payments: [{ code: "9101", amount: items.reduce((s, l) => s + l.amount, 0) }] }));
    const first = await expense([{ code: "9201", amount: 10 }], "fix811-expense-first-1");
    const second = await expense([{ code: "9202", amount: 7 }, { code: "9201", amount: 3 }], "fix811-expense-second-1", "2026-12-06");
    const data = ok(await run("expense-entry.getExpenseEntry", {}, "user-admin", "GET"));
    assert.deepEqual([...data.recent].sort(), ["9201", "9202"]);
    assert.ok(!data.recent.includes("9101"), "payment accounts are not recent expenses");
    assert.deepEqual(data.saved.map(v => [v.id, v.jvNo, v.date, v.total, v.live]), [[second.id, second.jvNo, "2026-12-06", 10, true], [first.id, first.jvNo, "2026-12-05", 10, true]]);
    const other = ok(await run("expense-entry.getExpenseEntry", {}, "user-poster", "GET"));
    assert.deepEqual(other.recent, [], "recent accounts are per user");
    assert.equal(other.saved.length, 2);

    ok(await run("petty-cash.savePettyAccount", { code: "9103" }));
    const personId = ok(await run("petty-cash.savePettyPerson", { name: "Notes" })).id;
    const entry = ok(await run("petty-cash.savePettyEntry", { personId, date: "2026-12-05", kind: "PAID", amount: 30,
      lines: [{ code: "9201", amount: 10, note: "Taxi to site" }, { code: "9202", amount: 20 }] }));
    const sheet = ok(await run("petty-cash.getPettySheet", { personId, month: "2026-12" }, "user-admin", "GET"));
    const row = sheet.rows.find(r => r.id === entry.id);
    assert.deepEqual(row.lines.map(l => [l.code, l.note ?? ""]), [["9201", "Taxi to site"], ["9202", ""]]);
    assert.equal(row.expenseLabel, "Split (2) · Taxi to site");
  });
});

test("Fix 817: saved expenses show COH state, edit and delete fully (no reversal kept), old reversed pairs can be deleted fully, and a COH send locks them", async () => {
  await withBooks(async () => {
    const count = async () => Number((await booksQuery("select count(*) as n from vouchers"))[0].n);
    const base = { date: "2026-12-07", refNo: "R-1", narration: "Shop", items: [{ code: "9201", amount: 10, narration: "Taxi" }], payments: [{ code: "9101", amount: 10 }] };
    const first = ok(await run("expense-entry.saveExpense", { ...base, requestId: "fix817-expense-edit-1" }));
    const data = async () => ok(await run("expense-entry.getExpenseEntry", {}, "user-admin", "GET"));
    let row = (await data()).saved.find(v => v.requestId === "fix817-expense-edit-1");
    assert.deepEqual(row.payments, [{ code: "9101", name: "Cash on hand", amount: 10, sentAt: "" }]);
    assert.equal(row.draft.items[0].narration, "Taxi");
    const before = await count();
    const edited = ok(await run("expense-entry.saveExpense", { ...base, requestId: "fix817-expense-edit-1", edit: true, items: [{ code: "9202", amount: 15, narration: "Fuel" }], payments: [{ code: "9101", amount: 15 }] }));
    assert.equal(edited.jvNo, first.jvNo, "the edit keeps the JV number");
    assert.equal(await count(), before, "the old version and its reversal are gone");
    assert.equal((await booksQuery("select id from vouchers where id = $1", [first.id])).length, edited.id === first.id ? 1 : 0);
    row = (await data()).saved.find(v => v.requestId === "fix817-expense-edit-1");
    assert.equal(row.id, edited.id);
    assert.equal(row.total, 15);
    assert.deepEqual((await lines(edited.id)).map(l => [l.account_code, D(l.debit), D(l.credit)]), [["9101", 0, 15], ["9202", 15, 0]]);
    refused(await run("expense-entry.saveExpense", { ...base, requestId: "fix817-expense-missing", edit: true }), /not found/);

    const second = ok(await run("expense-entry.saveExpense", { ...base, requestId: "fix817-expense-delete" }));
    refused(await run("expense-entry.deleteExpense", { id: "fix817-expense-delete", hiSecPin: "0000" }));
    const beforeDelete = await count();
    ok(await run("expense-entry.deleteExpense", { id: "fix817-expense-delete", hiSecPin: PIN }));
    assert.equal(await count(), beforeDelete - 1, "deleted fully: no reversal voucher");
    assert.equal((await booksQuery("select id from voucher_lines where voucher_id = $1", [second.id])).length, 0);
    assert.ok(!(await data()).saved.some(v => v.requestId === "fix817-expense-delete"));
    const audit = await booksQuery("select notes, old_data from audit_logs where action = 'ERASE_JOURNAL' order by created_at");
    assert.ok(audit.some(a => String(a.old_data || "").includes("9201")), "the audit log keeps the lines");
    refused(await run("expense-entry.deleteExpense", { id: "fix817-expense-delete", hiSecPin: PIN }), /not found/);

    // An expense deleted earlier in General Journal (reversed pair) is listed and can be deleted fully with its reversal.
    const third = ok(await run("expense-entry.saveExpense", { ...base, requestId: "fix817-expense-reversed" }));
    ok(await run("ledger.deleteJournal", { id: third.id, hiSecPin: PIN }));
    let reversed = (await data()).reversed.find(v => v.id === third.id);
    assert.equal(reversed.source, "Expense entry");
    assert.ok(reversed.reversalJvNo);
    // A petty cash handover journal reversed before Fix 818/819 (an old pair, made here by detaching it and deleting it in General Journal).
    ok(await run("petty-cash.savePettyAccount", { code: "9103" }));
    const personId = ok(await run("petty-cash.savePettyPerson", { name: "Pair" })).id;
    const handover = ok(await run("petty-cash.savePettyEntry", { personId, date: "2026-12-07", kind: "RECEIVED", amount: 50, from: "9101" }));
    const handoverJournal = (await booksQuery("select voucher_id from petty_cash_entries where id=$1", [handover.id]))[0].voucher_id;
    await booksQuery("delete from petty_cash_entries where id=$1", [handover.id]);
    ok(await run("ledger.deleteJournal", { id: handoverJournal, hiSecPin: PIN }));
    const pettyPair = (await data()).reversed.find(v => v.source === "Petty cash");
    assert.ok(pettyPair, "a reversed petty cash voucher is listed");
    const beforeErase = await count();
    refused(await run("expense-entry.eraseReversedVoucher", { id: third.id, hiSecPin: "0000" }));
    ok(await run("expense-entry.eraseReversedVoucher", { id: third.id, hiSecPin: PIN }));
    ok(await run("expense-entry.eraseReversedVoucher", { id: pettyPair.id, hiSecPin: PIN }));
    assert.equal(await count(), beforeErase - 4, "both pairs are gone");
    assert.deepEqual((await data()).reversed, []);
    refused(await run("expense-entry.eraseReversedVoucher", { id: edited.id, hiSecPin: PIN }), /Only a reversed/);

    await booksQuery("update expense_entry_requests set coh_exports = jsonb_build_object('9101', now()::text) where id = $1", ["fix817-expense-edit-1"]);
    row = (await data()).saved.find(v => v.requestId === "fix817-expense-edit-1");
    assert.ok(row.payments[0].sentAt, "COH state is shown");
    refused(await run("expense-entry.saveExpense", { ...base, requestId: "fix817-expense-edit-1", edit: true }), /COH Excel/);
    refused(await run("expense-entry.deleteExpense", { id: "fix817-expense-edit-1", hiSecPin: PIN }), /COH Excel/);
    // Fix 820: after correcting the COH Excel row an administrator deletes it (reason + tick + Hi-Sec PIN); a reversed pair sent to COH the same way.
    refused(await run("expense-entry.deleteExpense", { id: "fix817-expense-edit-1", hiSecPin: PIN, excelCorrected: true, reason: "" }), /reason/);
    await booksQuery("update staff_users set role='ACCOUNTANT', permissions=$1 where id='s-poster'", [JSON.stringify({ journals: { view: true, add: true, edit: true, delete: true } })]);
    refused(await run("expense-entry.deleteExpense", { id: "fix817-expense-edit-1", hiSecPin: PIN, excelCorrected: true, reason: "Row removed from COH" }, "user-poster"));
    const fourth = ok(await run("expense-entry.saveExpense", { ...base, requestId: "fix820-expense-coh-pair" }));
    await booksQuery("update expense_entry_requests set coh_exports = jsonb_build_object('9101', now()::text) where id = $1", ["fix820-expense-coh-pair"]);
    await booksQuery("update expense_entry_requests set coh_exports = null where id = $1", ["fix820-expense-coh-pair"]);
    ok(await run("ledger.deleteJournal", { id: fourth.id, hiSecPin: PIN }));
    await booksQuery("update expense_entry_requests set coh_exports = jsonb_build_object('9101', now()::text) where id = $1", ["fix820-expense-coh-pair"]);
    const sentPair = (await data()).reversed.find(v => v.id === fourth.id);
    assert.equal(sentPair.cohSent, true, "the list shows the pair was sent to COH Excel");
    refused(await run("expense-entry.eraseReversedVoucher", { id: fourth.id, hiSecPin: PIN }), /COH Excel/);
    const beforeFix = await count();
    ok(await run("expense-entry.eraseReversedVoucher", { id: fourth.id, hiSecPin: PIN, excelCorrected: true, reason: "Row removed from COH" }));
    ok(await run("expense-entry.deleteExpense", { id: "fix817-expense-edit-1", hiSecPin: PIN, excelCorrected: true, reason: "Row removed from COH" }));
    assert.equal(await count(), beforeFix - 3, "the COH-corrected pair and the expense are gone");
    const fixAudit = await booksQuery("select notes from audit_logs where action = 'ERASE_JOURNAL' and notes like '%Row removed from COH%'");
    assert.equal(fixAudit.length, 2, "Logs keeps the reason");
    refused(await run("expense-entry.saveExpense", { ...base, requestId: "fix817-expense-edit-1", edit: true }, "user-viewer"));
    const tb = (await booksQuery("select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from voucher_lines"))[0];
    assert.equal(D(tb.d), D(tb.c));
  });
});
