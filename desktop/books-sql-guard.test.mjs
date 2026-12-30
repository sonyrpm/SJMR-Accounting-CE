import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  actorRole,
  booksQuery,
  closeBooks,
  handleBooksRequest,
  initBooks,
  recordLogin,
  reviewBooksSql,
  sqlRowsForCaller,
} from "./books-server.mjs";
import { createRemotePrint, printActorName, requireNetUser } from "./print-office.mjs";
import { handleSuperAdminSecurityHttp, hashSecret } from "./superadmin-security-store.mjs";

function captureRes() {
  return {
    statusCode: 0,
    body: "",
    setHeader() {},
    end(text) {
      this.body = String(text || "");
    },
  };
}

function jsonReq(body, headers = {}, ip = "127.0.0.1") {
  return {
    method: "POST",
    headers,
    socket: { remoteAddress: ip },
    on(event, fn) {
      if (event === "data") fn(Buffer.from(JSON.stringify(body)));
      if (event === "end") fn();
    },
  };
}

test("Fix 111: the books server applies the balance and wipe rules to LAN staff, not to the main PC", () => {
  const review = (localTrusted, role, text) => reviewBooksSql({ localTrusted, role, text, params: [] }).ok;
  assert.equal(review(false, "ACCOUNTANT", "delete from invoices"), false);
  assert.equal(review(false, "SALES", "update customers set balance = 0 where id = $1"), false);
  assert.equal(review(false, "ADMIN", "update suppliers set balance = 100 where id = $1"), false);
  assert.equal(review(false, "ACCOUNTANT", "update customers set balance = balance + $1 where id = $2"), true);
  assert.equal(review(false, "ACCOUNTANT", "delete from invoices where id = $1"), true);
  assert.equal(review(false, "ADMIN", "delete from invoices"), true);
  assert.equal(review(true, "ACCOUNTANT", "delete from invoices"), true);
});

test("staff result projection removes nested synthetic secrets without changing privileged results", () => {
  const rows = [{ data: { password_hash: 'synthetic', children: [{ hi_sec_pin: 'synthetic', amount: 12 }] }, name: 'Visible' }];
  assert.deepEqual(sqlRowsForCaller(rows, { role: 'SALES' }), [{ data: { children: [{ amount: 12 }] }, name: 'Visible' }]);
  assert.equal(rows[0].data.password_hash, 'synthetic', 'the source row is not mutated');
  assert.equal(sqlRowsForCaller(rows, { localTrusted: true, role: 'SALES' }), rows);
  assert.equal(sqlRowsForCaller(rows, { role: 'SUPERADMIN' }), rows);
  assert.equal(sqlRowsForCaller(rows, { role: 'ADMIN' }), rows);
});
