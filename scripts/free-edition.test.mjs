import assert from "node:assert/strict";
import test from "node:test";
import { freeLicenseState, onlineCheckWanted, netCmdOk } from "../desktop/license-core.mjs";
import { lanBindAddress } from "../desktop/lan-bind.mjs";
import { devRemoteAllows, readDevRemote } from "../desktop/dev-remote.mjs";
import { handleTailscaleRequest } from "../desktop/tailscale-access.mjs";
import { createBillScanner } from "../desktop/bill-scanning.mjs";
import { sendCustomerWhatsApp } from "../src/lib/server/whatsapp.ts";

test("Free books work offline; the office LAN allows 5 client devices and 5 companies", () => {
  const state = freeLicenseState();
  assert.equal(state.free, true);
  assert.equal(state.canPost, true);
  assert.equal(state.maxClients, 5);
  assert.equal(state.maxCompanies, 5);
  assert.equal(state.modules.includes("network"), true);
  assert.equal(state.expiresAt, null);
  assert.equal(onlineCheckWanted(), false);
  assert.equal(lanBindAddress(true), "0.0.0.0");
  assert.equal(lanBindAddress(false), "127.0.0.1");
  assert.equal(lanBindAddress(undefined), "127.0.0.1");
  assert.equal(lanBindAddress("yes"), "127.0.0.1");
  assert.equal(netCmdOk(), false);
  assert.equal(readDevRemote(), null);
  assert.equal(devRemoteAllows("", "127.0.0.1"), false);
});

test("Free excludes paid integrations even when called outside the menu", async () => {
  const { modules } = freeLicenseState();
  for (const key of ["whatsapp", "billScanning", "cohExcel", "tailscale"]) {
    assert.equal(modules.includes(key), false, key);
  }
  assert.equal((await handleTailscaleRequest()).status, 410);
  const scanner = createBillScanner();
  assert.equal(scanner.state().enabled, false);
  assert.throws(() => scanner.configure({}), /paid edition/);
  assert.equal((await sendCustomerWhatsApp({ data: { customerId: "fixture", message: "test" } })).ok, false);
});
