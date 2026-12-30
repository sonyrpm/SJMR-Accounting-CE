// Fix 303: the route of the calling device, read from the file the VPN helper writes; the ping answers it.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleSpeedRoute, pathOfCaller, peerPathsFile } from "./speed-test.mjs";

const NOW = 1_700_000_000_000;
function peerFile(rows, at = NOW) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-peers-"));
  const file = path.join(dir, "peer-paths.json");
  fs.writeFileSync(file, JSON.stringify({ at, peers: rows }));
  return file;
}

test("this PC and the office network are named without a file", () => {
  assert.deepEqual(pathOfCaller("127.0.0.1", "/nope"), { kind: "local" });
  assert.deepEqual(pathOfCaller("::ffff:127.0.0.1", "/nope"), { kind: "local" });
  assert.deepEqual(pathOfCaller("", "/nope"), { kind: "local" });
  assert.deepEqual(pathOfCaller("192.168.10.55", "/nope"), { kind: "lan" });
});

test("a VPN device is direct, relay, idle or offline as the helper wrote it", () => {
  const file = peerFile([
    { ip: "100.64.0.1", kind: "direct", online: true },
    { ip: "100.64.0.2", kind: "relay", relay: "fra", online: true },
    { ip: "100.64.0.3", kind: "idle", online: true },
    { ip: "100.64.0.4", kind: "offline", online: false },
    { ip: "100.64.0.5", kind: "something-new", online: true },
  ]);
  assert.deepEqual(pathOfCaller("100.64.0.1", file, NOW + 1000), { kind: "direct" });
  assert.deepEqual(pathOfCaller("100.64.0.2", file, NOW + 1000), { kind: "relay", relay: "fra" });
  assert.equal(pathOfCaller("100.64.0.3", file, NOW + 1000).kind, "idle");
  assert.equal(pathOfCaller("100.64.0.4", file, NOW + 1000).kind, "offline");
  assert.equal(pathOfCaller("100.64.0.5", file, NOW + 1000).kind, "unknown");
  assert.equal(pathOfCaller("100.64.0.99", file, NOW + 1000).kind, "unknown");
});

test("an old, missing or damaged file means unknown, never an error", () => {
  const file = peerFile([{ ip: "100.64.0.2", kind: "relay", online: true }]);
  assert.equal(pathOfCaller("100.64.0.2", file, NOW + 31_000).kind, "unknown");
  assert.equal(pathOfCaller("100.64.0.2", path.join(os.tmpdir(), "no-such-sjmr-file.json"), NOW).kind, "unknown");
  fs.writeFileSync(file, "{ not json");
  assert.equal(pathOfCaller("100.64.0.2", file, NOW).kind, "unknown");
  assert.equal(pathOfCaller("100.64.0.2", "", NOW).kind, "unknown");
});

test("the file sits next to the VPN settings of this PC", () => {
  assert.equal(peerPathsFile({ SJMR_VPN_CONFIG: path.join("/u", "vpn", "vpn-dev.json") }), path.join("/u", "vpn", "vpn-host", "peer-paths.json"));
  assert.equal(peerPathsFile({}), "");
});

test("the ping answers the route of the caller", async () => {
  const file = peerFile([{ ip: "100.64.0.2", kind: "relay", relay: "dxb", online: true }], Date.now());
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    await handleSpeedRoute(req, res, url, req.method, { callerIp: "100.64.0.2", peerFile: file });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/__desktop/speed-ping`)).json();
    assert.deepEqual(body.path, { kind: "relay", relay: "dxb" });
  } finally {
    server.close();
  }
});

test("wiring: run.mjs gives the caller address", () => {
  const run = fs.readFileSync(new URL("./run.mjs", import.meta.url), "utf8");
  assert.match(run, /callerIp: clientAddress\(req/);
});
