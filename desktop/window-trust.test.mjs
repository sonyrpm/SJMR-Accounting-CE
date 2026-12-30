import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { allowsServerPrivilege, isVpnForwarderUrl } = require("./window-trust.cjs");

test("a vpn client window does not get server privileges", () => {
  assert.equal(allowsServerPrivilege({ role: "client", vpnClient: true }), false);
  assert.equal(allowsServerPrivilege({ role: "server", vpnClient: true }), false);
  assert.equal(allowsServerPrivilege({ role: "server", vpnClient: false }), true);
  assert.equal(isVpnForwarderUrl("http://127.0.0.1:18766/login", 18766), true);
  assert.equal(isVpnForwarderUrl("http://127.0.0.1:8080/", 18766), false);
  assert.equal(isVpnForwarderUrl("http://192.168.1.4:18766/", 18766), false);
});
