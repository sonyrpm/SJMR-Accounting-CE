// Community edition: Network > LAN shows office and Tailscale addresses, says how to reach the books from outside the office, and
// offers no built-in VPN.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { COMMUNITY_MAX_CLIENTS, COMMUNITY_MAX_COMPANIES, WAN_HELP, isTailscaleHost, networkAddressRows } from "./network-addresses.ts";

const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), "utf8");

test("addresses: office LAN first, Tailscale (100.64.0.0/10) labelled for outside the office, nothing while LAN is off", () => {
  assert.equal(isTailscaleHost("100.101.102.103"), true);
  assert.equal(isTailscaleHost("100.64.0.1"), true);
  assert.equal(isTailscaleHost("100.128.0.1"), false);
  assert.equal(isTailscaleHost("main-pc.tail1234.ts.net"), true);
  assert.equal(isTailscaleHost("192.168.1.10"), false);
  const rows = networkAddressRows({
    lanEnabled: true,
    lanUrls: ["http://100.101.102.103:18765", "http://192.168.1.10:18765", "http://192.168.1.10:18765", ""],
  });
  assert.deepEqual(rows.map((r) => [r.kind, r.url]), [
    ["lan", "http://192.168.1.10:18765"],
    ["tailscale", "http://100.101.102.103:18765"],
  ]);
  assert.deepEqual(networkAddressRows({ lanEnabled: false, lanUrls: ["http://192.168.1.10:18765"] }), []);
});

test("limits match the desktop licence", () => {
  const core = read("../../desktop/license-core.mjs");
  assert.match(core, new RegExp(`FREE_MAX_CLIENTS = ${COMMUNITY_MAX_CLIENTS};`));
  assert.match(core, new RegExp(`FREE_MAX_COMPANIES = ${COMMUNITY_MAX_COMPANIES};`));
});

test("Network page: LAN switch, connected devices, Tailscale note for WAN, client mode, no built-in VPN", () => {
  const page = read("../routes/_authed/network.tsx");
  assert.match(page, /<NetworkAddresses/);
  assert.match(page, /onSetLan=\{\(enabled\) => void save\(\{ enabled \}\)\}/);
  assert.match(page, /Access from outside the office \(WAN\)/);
  assert.match(page, /\{WAN_HELP\}/);
  assert.match(page, /<ClientModeCard \/>/);
  assert.doesNotMatch(page, /VpnStatusCard|ClientVpnCard|NetworkLanes|PrinterLaneCard|vpnApi|joinWithInvite/);
  assert.match(WAN_HELP, /Install the free Tailscale app on the main PC and on every client PC or phone/);
  assert.match(read("./settings-navigation.ts"), /\{ id: "network", label: "Network & internet", group: PC, path: "\/network", module: "network"/);
  assert.match(read("../components/app-shell.tsx"), /\{ name: "Network & internet", href: "\/network", module: "network", section: "Tools" \}/);
  assert.match(read("../routeTree.gen.ts"), /'\/_authed\/network'/);
  assert.doesNotMatch(read("./module-flags.ts").slice(0, read("./module-flags.ts").indexOf("const DEFAULT_OFF =")), /"network",/);
});
