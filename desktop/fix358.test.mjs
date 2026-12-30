import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import { initBooks, closeBooks, booksQuery, booksStatus, handleBooksRequest, rememberLicense, pinLicense, recordLogin, networkSessionLive, readCompanyRegistry } from "./books-server.mjs";

// Fix 358: creating a company clears every sign-in on a company switch; the window that asks must keep its own sign-in while the new
// company is pending, so the details (GSTIN, state, address) can be saved; Cancel gives it back, confirming ends it.
async function withWindow(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix358-"));
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "server-functions.json"), '{"mode":"off"}\n');
  const token = crypto.randomUUID();
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  try {
    await initBooks(root);
    pinLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null, expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
    await booksQuery("insert into settings(id,company_name) values('company','Old Co') on conflict(id) do nothing");
    await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active,password_hash) values('s','check-admin','admin','Check','ADMIN','{}',true,'x') on conflict do nothing");
    const session = recordLogin({ user_id: "check-admin", username: "admin", name: "Check", role: "ADMIN" }, "127.0.0.1", "");
    const call = async (url, body, withSession = true) => {
      const headers = { "x-sjmr-host-token": token, ...(withSession ? { "x-sjmr-net-session": session } : {}) };
      const req = { method: "POST", headers, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
      const res = { statusCode: 0, body: "", setHeader() {}, end(s) { this.body = String(s || ""); }, writeHead(c) { this.statusCode = c; } };
      await handleBooksRequest(req, res, new URL("http://127.0.0.1" + url), 18765);
      return { status: res.statusCode, json: JSON.parse(res.body || "{}") };
    };
    await fn({ call, session, root });
  } finally {
    await closeBooks();
    pinLicense(null);
    rememberLicense({ state: "none", canPost: false });
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN; else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const PROFILE = { name: "New KL", country: "AE", trn: "100000000000003", address: "Sample Road", phone: "0000000", email: "x@example.com", fyStart: "01-01", legalName: "New KL Pvt", currency: "AED", currencySymbol: "AED", invoiceDecimals: "2", username: "admin", password: "admin" };

test("Fix 358: the window keeps its sign-in while the new company is pending, so its details can be saved", () =>
  withWindow(async ({ call, session }) => {
    const created = await call("/__desktop/companies/create", PROFILE);
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.ok(networkSessionLive(session), "the sign-in of the asking window is still live");
    // the window saves the company's details with SQL (the same path as saveNewCompanyProfile)
    const saved = await call("/__desktop/sql", { text: "insert into settings (id, company_name, vat_trn, address) values ('company', $1, $2, $3) on conflict (id) do update set company_name = excluded.company_name, vat_trn = excluded.vat_trn, address = excluded.address", params: ["New KL", "100000000000003", "Sample Road"] });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal((await booksQuery("select vat_trn from settings where id = 'company'"))[0].vat_trn, "100000000000003");
    // everything typed is kept with the pending company for a resumed setup
    const status = await booksStatus();
    assert.equal(status.pending, true);
    assert.equal(status.pendingDraft.trn, "100000000000003");
    assert.equal(status.pendingDraft.address, "Sample Road");
    assert.equal(status.pendingDraft.legalName, "New KL Pvt");
    assert.equal(status.pendingDraft.currencySymbol, "AED");
    assert.equal(status.pendingDraft.password, undefined, "no password in the draft");
  }));

test("Fix 358: cancel returns to the old company with the window still signed in", () =>
  withWindow(async ({ call, session, root }) => {
    await call("/__desktop/companies/create", PROFILE);
    const aborted = await call("/__desktop/companies/abort", { username: "admin", password: "admin" });
    assert.equal(aborted.status, 200, JSON.stringify(aborted.json));
    assert.ok(networkSessionLive(session), "signed in again after Cancel");
    assert.equal(readCompanyRegistry(root)?.active, "main");
    assert.equal((await booksQuery("select company_name from settings where id = 'company'"))[0].company_name, "Old Co");
    const sql = await call("/__desktop/sql", { text: "select 1 as one", params: [] });
    assert.equal(sql.status, 200);
  }));
