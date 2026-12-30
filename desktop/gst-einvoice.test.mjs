// Fix 362: the WhiteBooks connection of the main PC, against a fake WhiteBooks host (no network, no real keys).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ackOf, createGstEinvoice, failureOf, findIrnObject, gstinDetailsOf, validEmail, validIp } from "./gst-einvoice.mjs";

const IRN = "b".repeat(64);
const SECRET = { clientId: "client-id-AAAA1111", clientSecret: "client-secret-BBBB2222", password: "Pass-word-CCCC3333" };
const cfg = { environment: "SANDBOX", email: "me@example.com", username: "USER1", ipAddress: "203.0.113.5", ...SECRET };

function make(handler) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-gstei-"));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const r = await handler(String(url), init, calls.length);
    return { status: r.status ?? 200, text: async () => (typeof r.body === "string" ? r.body : JSON.stringify(r.body)) };
  };
  const g = createGstEinvoice({ root: () => root, companyId: () => "co1", fetchImpl });
  return { g, calls, root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const auth = { status_cd: "1", data: { AuthToken: "T1" } };
const okAck = { status_cd: "1", data: { AckNo: 11, AckDt: "2026-11-17 10:00:00", Irn: IRN, SignedQRCode: "QR" } };

test("settings: secrets are sealed on the main PC and never returned", () => {
  const { g, root, done } = make(() => ({ body: auth }));
  try {
    assert.throws(() => g.configure(cfg, { mainWindow: false }), /main PC/);
    const s = g.configure(cfg, { mainWindow: true });
    assert.equal(s.ready, true);
    assert.equal(s.clientIdHint, "...1111");
    assert.ok(!JSON.stringify(s).includes(SECRET.clientSecret));
    const file = fs.readFileSync(path.join(root, "books", "gst-einvoice.json"), "utf8");
    for (const v of Object.values(SECRET)) assert.ok(!file.includes(v), "the file holds no plain secret");
    assert.throws(() => g.configure({ environment: "LIVE" }, { mainWindow: true }), /Confirm Live/);
    assert.throws(() => g.configure({ email: "nope" }, { mainWindow: true }), /e-mail/);
    assert.throws(() => g.configure({ ipAddress: "not an ip" }, { mainWindow: true }), /IP address/);
    assert.throws(() => g.configure({ sandboxGstin: "bad" }, { mainWindow: true }), /sandbox test GSTIN/);
    g.configure({ removeAll: true }, { mainWindow: true });
    assert.equal(g.status().ready, false);
  } finally { done(); }
});

test("generate: signs in once, sends the IRP JSON with the headers, returns the acknowledgement", async () => {
  const { g, calls, done } = make((url) => (url.includes("/authenticate") ? { body: auth } : { body: okAck }));
  try {
    g.configure(cfg, { mainWindow: true });
    const doc = { DocDtls: { Typ: "INV", No: "I-1", Dt: "10/11/2026" } };
    const r = await g.generate(doc, "29aagcb1286q000");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.irn, IRN);
    assert.equal(r.ackNo, "11");
    const gen = calls.find((c) => c.url.includes("/type/GENERATE/"));
    assert.ok(gen.url.startsWith("https://apisandbox.whitebooks.in/einvoice/type/GENERATE/version/V1_03?email=me%40example.com"));
    assert.equal(gen.init.headers["auth-token"], "T1");
    assert.equal(gen.init.headers.gstin, "29AAGCB1286Q000");
    assert.deepEqual(JSON.parse(gen.init.body), doc);
    await g.generate(doc, "29AAGCB1286Q000");
    assert.equal(calls.filter((c) => c.url.includes("/authenticate")).length, 1, "the token is reused");
  } finally { done(); }
});

test("generate: an old token is renewed once; a refusal is plain words without any secret", async () => {
  let gens = 0;
  const { g, calls, done } = make((url) => {
    if (url.includes("/authenticate")) return { body: { status_cd: "1", data: { AuthToken: `T${calls.length}` } } };
    gens += 1;
    if (gens === 1) return { body: { status_cd: "0", error: { error_cd: "1005", message: "Invalid Token" } } };
    return { body: okAck };
  });
  try {
    g.configure(cfg, { mainWindow: true });
    const r = await g.generate({ DocDtls: {} }, "29AAGCB1286Q000");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(calls.filter((c) => c.url.includes("/authenticate")).length, 2);
  } finally { done(); }
  const bad = make((url) => (url.includes("/authenticate") ? { body: auth } : { body: { status_cd: "0", error: { error_cd: "2172", message: `Buyer GSTIN invalid ${SECRET.clientSecret}` } } }));
  try {
    bad.g.configure(cfg, { mainWindow: true });
    const r = await bad.g.generate({ DocDtls: {} }, "29AAGCB1286Q000");
    assert.equal(r.ok, false);
    assert.match(r.error, /2172/);
    assert.ok(!r.error.includes(SECRET.clientSecret), "a secret is never in a message");
  } finally { bad.done(); }
});

test("generate: a duplicate IRN is read back, not created twice; a lost connection says the portal may have it", async () => {
  const dup = make((url) => {
    if (url.includes("/authenticate")) return { body: auth };
    if (url.includes("/type/GENERATE/")) return { body: { status_cd: "0", error: { error_cd: "2150", message: "Duplicate IRN" } } };
    return { body: { status_cd: "1", data: { AckNo: 5, AckDt: "2026-11-01 09:00:00", Irn: IRN, SignedQRCode: "Q" } } };
  });
  try {
    dup.g.configure(cfg, { mainWindow: true });
    const r = await dup.g.generate({ DocDtls: { Typ: "INV", No: "I-9", Dt: "2026-11-01" } }, "29AAGCB1286Q000");
    assert.equal(r.ok, true);
    assert.equal(r.duplicate, true);
    const find = dup.calls.find((c) => c.url.includes("GETIRNBYDOCDETAILS"));
    assert.equal(find.init.headers.docnum, "I-9");
    assert.equal(find.init.headers.docdate, "01/11/2026");
  } finally { dup.done(); }
  const lost = make((url) => { if (url.includes("/authenticate")) return { body: auth }; throw Object.assign(new Error("x"), { name: "TimeoutError" }); });
  try {
    lost.g.configure(cfg, { mainWindow: true });
    const r = await lost.g.generate({ DocDtls: {} }, "29AAGCB1286Q000");
    assert.equal(r.ok, false);
    assert.equal(r.networkLost, true);
  } finally { lost.done(); }
});

test("test connection: signs in only; missing GSTIN or credentials are said in words", async () => {
  const { g, calls, done } = make(() => ({ body: auth }));
  try {
    await assert.rejects(() => g.test("29AAGCB1286Q000"), /not complete/);
    g.configure(cfg, { mainWindow: true });
    assert.equal((await g.test("")).ok, false);
    const ok = await g.test("29AAGCB1286Q000");
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.password, SECRET.password, "the password goes only to WhiteBooks");
  } finally { done(); }
  const refused = make(() => ({ status: 401, body: { error: { message: "bad" } } }));
  try {
    refused.g.configure(cfg, { mainWindow: true });
    const r = await refused.g.test("29AAGCB1286Q000");
    assert.equal(r.ok, false);
    assert.match(r.error, /did not accept the credentials/);
  } finally { refused.done(); }
});

test("answer readers and checks", () => {
  assert.equal(findIrnObject({ a: { b: [{ Irn: IRN }] } }).Irn, IRN);
  assert.equal(findIrnObject({ Irn: "short" }), null);
  assert.equal(ackOf({ data: { Irn: IRN.toUpperCase(), AckNo: 3 } }).irn, IRN);
  assert.equal(failureOf(500, null).code, "");
  assert.match(failureOf(429, null).message, /too many/);
  assert.equal(validEmail("a@b.co"), true);
  assert.equal(validEmail("a@b"), false);
  assert.equal(validIp("203.0.113.9"), true);
  assert.equal(validIp("hello world"), false);
});

test("wiring: packed, hooked to the main PC, cleaned with the company", () => {
  const r = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  for (const f of ["scripts/pack-windows.mjs", "scripts/pack-electron.mjs"]) assert.match(r(f), /gst-einvoice\.mjs/);
  assert.match(r("desktop/books-server.mjs"), /gstEinvoice: async/);
  assert.match(r("desktop/server-fns-host.mjs"), /gstEinvoice: \(action, data\)/);
  assert.match(r("desktop/company-delete.mjs"), /forgetGstEinvoice\(root, id\)/);
  assert.match(r("desktop/server-fns-manifest.mjs"), /gst-einvoice\.sendGstEinvoice/);
});

test("e-way bill (Fix 364): needs the IRN, returns number and dates, reads an existing bill back", async () => {
  const IRN2 = "d".repeat(64);
  const { g, calls, done } = make((url) => {
    if (url.includes("/authenticate")) return { body: auth };
    if (url.includes("GENERATE_EWAYBILL")) return { body: { status_cd: "0", error: { error_cd: "4002", message: "E-way bill already generated" } } };
    return { body: { status_cd: "1", data: { EwbNo: 281000000555, EwbDt: "2026-11-16 08:00:00", EwbValidTill: "2026-11-17 23:59:00" } } };
  });
  try {
    g.configure(cfg, { mainWindow: true });
    assert.match((await g.ewayBill({ Irn: "x" }, "29AAGCB1286Q000")).error, /no IRN/);
    const r = await g.ewayBill({ Irn: IRN2, Distance: 10, TransMode: "1", VehNo: "KL07CD1234" }, "29AAGCB1286Q000");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.duplicate, true);
    assert.equal(r.ewbNo, "281000000555");
    assert.ok(calls.some((c) => c.url.includes("GETEWAYBILLIRN") && c.url.includes(IRN2)));
  } finally { done(); }
});

// Fix 367: Verify GSTIN (portal GSTNDETAILS)
const GSTIN_ANSWER = { status_cd: "1", data: { Gstin: "29AWGPV7107B1Z1", TradeName: "Acme Traders", LegalName: "Acme Traders Private Limited", AddrBnm: "Tower 2", AddrBno: "12", AddrFlno: "3rd floor", AddrSt: "MG Road", AddrLoc: "Bengaluru", StateCode: 29, AddrPncd: 560001, TxpType: "REG", Status: "ACT", BlkStatus: "U", DtReg: "2018-07-01", DtDReg: "" } };

test("Fix 367: the portal's GSTIN record is read into plain fields, tolerant of upper / lower case names", () => {
  const d = gstinDetailsOf(GSTIN_ANSWER);
  assert.equal(d.gstin, "29AWGPV7107B1Z1");
  assert.equal(d.legalName, "Acme Traders Private Limited");
  assert.equal(d.active, true);
  assert.equal(d.blocked, false);
  assert.equal(d.stateCode, "29");
  assert.equal(d.pin, "560001");
  assert.equal(d.address, "12, 3rd floor, Tower 2, MG Road");
  assert.equal(d.city, "Bengaluru");
  const cancelled = gstinDetailsOf({ data: { gstin: "29AWGPV7107B1Z1", legalName: "X Co", status: "CNL", blkStatus: "B", dtDReg: "2024-01-01" } });
  assert.equal(cancelled.active, false);
  assert.equal(cancelled.blocked, true);
  assert.equal(cancelled.cancelled, "2024-01-01");
  assert.equal(gstinDetailsOf({ data: { hello: 1 } }), null);
  assert.equal(gstinDetailsOf(null), null);
});

test("Fix 367: gstinDetails asks the portal with the sign-in token and returns the record; a refusal is plain words", async () => {
  const { g, calls, done } = make((url) => (url.includes("/authenticate") ? { body: auth } : url.includes("GSTNDETAILS") ? { body: GSTIN_ANSWER } : { status: 404, body: {} }));
  try {
    g.configure(cfg, { mainWindow: true });
    const r = await g.gstinDetails("29awgpv7107b1z1", "29AAGCB1286Q000");
    assert.equal(r.ok, true);
    assert.equal(r.active, true);
    assert.equal(r.legalName, "Acme Traders Private Limited");
    const lookup = calls.find((c) => c.url.includes("GSTNDETAILS"));
    assert.ok(lookup.url.includes("param1=29AWGPV7107B1Z1"));
    assert.equal(lookup.init.headers["auth-token"], "T1");
    assert.equal(lookup.init.headers.gstin, "29AAGCB1286Q000");
    for (const v of Object.values(SECRET)) assert.ok(!JSON.stringify(r).includes(v));
    const bad = await g.gstinDetails("short", "29AAGCB1286Q000");
    assert.equal(bad.ok, false);
    assert.match(bad.error, /15 letters/);
  } finally {
    done();
  }
});

test("Fix 367: an unknown GSTIN answers with the portal's own message", async () => {
  const { g, done } = make((url) => (url.includes("/authenticate") ? { body: auth } : { status: 200, body: { status_cd: "0", error: { error_cd: "3028", message: "GSTIN is not available in the master database" } } }));
  try {
    g.configure(cfg, { mainWindow: true });
    const r = await g.gstinDetails("29AWGPV7107B1Z1", "29AAGCB1286Q000");
    assert.equal(r.ok, false);
    assert.match(r.error, /not available|3028/);
  } finally {
    done();
  }
});
