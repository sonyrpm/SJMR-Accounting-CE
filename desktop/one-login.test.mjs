import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  booksQuery,
  closeBooks,
  enforceOneLogin,
  handleBooksRequest,
  heartbeat,
  initBooks,
  listOnline,
  readLanSettings,
  readNetLog,
  recordLogin,
  rememberLicense,
  resetLoginLocks,
  writeLanSettings,
} from "./books-server.mjs";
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

function httpReq({ method = "POST", ip = "10.1.0.5", headers = {}, body = null } = {}) {
  return {
    method,
    headers,
    socket: { remoteAddress: ip },
    on(event, fn) {
      if (body != null && event === "data") fn(Buffer.from(JSON.stringify(body)));
      if (event === "end") fn();
    },
  };
}

test("a new sign-in clears the old signed-in-elsewhere table", () => {
  const form = fs.readFileSync(new URL("../src/components/login-form.tsx", import.meta.url), "utf8");
  assert.match(form, /const beginSignIn = \(force: boolean\) => \{\s*setError\(""\);\s*setDup\(null\);/);
});
