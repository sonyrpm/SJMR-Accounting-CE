import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { resolveInstallRole, pathIsInside } = require("./install-role.cjs");

test("a client manifest stays a client without the shortcut argument", () => {
  const role = resolveInstallRole({ manifestText: JSON.stringify({ schema: 1, role: "client" }), argv: [] });
  assert.equal(role.role, "client");
  assert.equal(role.error, "");
});

test("a server folder refuses the client argument", () => {
  const role = resolveInstallRole({ manifestText: JSON.stringify({ role: "server" }), argv: ["electron.exe", "--client"] });
  assert.equal(role.role, null);
  assert.match(role.error, /Server installation/);
});

test("a legacy copy still honours --client and otherwise stays the server", () => {
  assert.equal(resolveInstallRole({ manifestText: "", argv: ["--client"] }).role, "client");
  assert.equal(resolveInstallRole({ manifestText: "", argv: [] }).role, "server");
});

test("a damaged role file does not start books", () => {
  const role = resolveInstallRole({ manifestText: "{", argv: [] });
  assert.equal(role.role, null);
  assert.match(role.error, /damaged/);
});

test("a sibling install folder is not inside the server folder", () => {
  assert.equal(pathIsInside("C:/Users/a/AppData/Local/SJMRAccountingOffice/app-window/electron.exe", "C:/Users/a/AppData/Local/SJMRAccounting"), false);
  assert.equal(pathIsInside("C:/Users/a/AppData/Local/SJMRAccounting/app-window/electron.exe", "C:/Users/a/AppData/Local/SJMRAccounting"), true);
});
