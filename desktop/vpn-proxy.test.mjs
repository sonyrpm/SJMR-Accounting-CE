import assert from "node:assert/strict";
import test from "node:test";
import { clientAddress, hostProxyHeaders, requestIsLoopback, viaVpnProxy } from "./vpn-proxy.mjs";

const secret = "proxy-secret-value";

function req(headers, ip = "127.0.0.1") {
  return { headers, socket: { remoteAddress: ip } };
}

test("vpn proxy marker is required before forwarded headers are trusted", () => {
  const spoof = req({ "x-forwarded-for": "1.2.3.4", "x-sjmr-host-token": "host" });
  assert.equal(viaVpnProxy(spoof, secret), false);
  assert.equal(clientAddress(spoof, secret), "127.0.0.1");
  assert.equal(requestIsLoopback(spoof, secret), true);
  const bad = req({ "x-sjmr-vpn-proxy": "wrong", "x-forwarded-for": "9.9.9.9" });
  assert.equal(viaVpnProxy(bad, secret), false);
  assert.equal(clientAddress(bad, secret), "127.0.0.1");
  const good = req({ "x-sjmr-vpn-proxy": secret, "x-forwarded-for": "100.64.1.8", "x-sjmr-host-token": "stolen" });
  assert.equal(viaVpnProxy(good, secret), true);
  assert.equal(requestIsLoopback(good, secret), false);
  assert.equal(clientAddress(good, secret), "100.64.1.8");
  const stamped = hostProxyHeaders({ "x-sjmr-host-token": "stolen", "accept": "text/html" }, "100.64.1.8", secret);
  assert.equal(stamped["x-sjmr-host-token"], undefined);
  assert.equal(stamped["x-forwarded-for"], "100.64.1.8");
  assert.equal(stamped["x-sjmr-vpn-proxy"], secret);
  assert.equal(stamped.accept, "text/html");
});
