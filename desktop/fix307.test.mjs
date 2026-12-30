// Fix 307 (Community edition): run a normal install as an office client PC and back. The books folder is never touched.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import {
  clientModeSwitchPath,
  modeStatus,
  ownHostNames,
  pointsToThisPc,
  readClientModeSwitchOn,
  readModeFile,
  removeModeFile,
  switchRefusal,
  writeClientModeSwitch,
  writeModeFile,
} from "./client-mode.mjs";

const require = createRequire(import.meta.url);
const { resolveInstallRole, readModeOverride } = require("./install-role.cjs");

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), "utf8");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix307-"));
const SERVER = JSON.stringify({ role: "server" });
const CLIENT = JSON.stringify({ role: "client" });
const OVERRIDE = JSON.stringify({ mode: "client" });

test("a Server installation with the mode file starts as a client; without it as a server", () => {
  assert.equal(resolveInstallRole({ manifestText: SERVER, argv: [] }).role, "server");
  const on = resolveInstallRole({ manifestText: SERVER, argv: [], modeOverrideText: OVERRIDE });
  assert.equal(on.role, "client");
  assert.equal(on.source, "switch");
  // a damaged or empty mode file never turns a main PC into a client
  assert.equal(resolveInstallRole({ manifestText: SERVER, argv: [], modeOverrideText: "{oops" }).role, "server");
  assert.equal(resolveInstallRole({ manifestText: SERVER, argv: [], modeOverrideText: "" }).role, "server");
  // the installed client role is unchanged by the file, and a damaged role file still stops the start
  assert.equal(resolveInstallRole({ manifestText: CLIENT, argv: [], modeOverrideText: OVERRIDE }).role, "client");
  assert.equal(resolveInstallRole({ manifestText: "{bad", argv: [], modeOverrideText: OVERRIDE }).role, null);
});

test("readModeOverride reads the file in the program-data folder", () => {
  const dir = tmp();
  try {
    assert.equal(readModeOverride(dir), "");
    writeModeFile(dir, { url: "http://192.168.1.10:18765" });
    assert.equal(resolveInstallRole({ manifestText: SERVER, argv: [], modeOverrideText: readModeOverride(dir) }).role, "client");
    assert.equal(readModeFile(dir).url, "http://192.168.1.10:18765");
    assert.equal(removeModeFile(dir), true);
    assert.equal(removeModeFile(dir), true, "removing it twice is fine");
    assert.equal(resolveInstallRole({ manifestText: SERVER, argv: [], modeOverrideText: readModeOverride(dir) }).role, "server");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Community edition: client mode is always offered to an administrator (no Developer or licence switch)", () => {
  const root = tmp();
  try {
    assert.equal(readClientModeSwitchOn(root), true);
    writeClientModeSwitch(root, false);
    assert.equal(readClientModeSwitchOn(root), true, "an old switch file does not turn it off");
    assert.equal(JSON.parse(fs.readFileSync(clientModeSwitchPath(root), "utf8")).on, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("what the screen may offer: client-only installs never switch, a switched Server PC can return", () => {
  const full = { role: "server", serverFiles: true };
  // main PC, switch Off (the default)
  let s = modeStatus({ ...full, isClient: false, switchOn: false, modeFile: null });
  assert.equal(s.canSwitchToClient, false);
  assert.match(s.reason, /switched off/);
  // main PC, switch On
  s = modeStatus({ ...full, isClient: false, switchOn: true, modeFile: null });
  assert.equal(s.canSwitchToClient, true);
  // main PC without server files (broken install)
  s = modeStatus({ role: "server", serverFiles: false, isClient: false, switchOn: true, modeFile: null });
  assert.equal(s.canSwitchToClient, false);
  // client-only installation: no mode file, no server files -> no switch either way
  s = modeStatus({ role: "client", serverFiles: false, isClient: true, switchOn: false, modeFile: null });
  assert.equal(s.canSwitchToClient, false);
  assert.equal(s.canSwitchToServer, false);
  assert.match(s.reason, /client-only/);
  // a client-only install that somehow has server files but never was a main PC stays a client
  s = modeStatus({ role: "client", serverFiles: true, isClient: true, switchOn: false, modeFile: null });
  assert.equal(s.canSwitchToServer, false);
  // a Server PC that was switched to client mode can return
  s = modeStatus({ ...full, isClient: true, switchOn: false, modeFile: { mode: "client" } });
  assert.equal(s.canSwitchToServer, true);
  assert.equal(s.switched, true);
  // ... but not when the server files are gone
  s = modeStatus({ role: "server", serverFiles: false, isClient: true, switchOn: false, modeFile: { mode: "client" } });
  assert.equal(s.canSwitchToServer, false);
});

test("a client must never point to this PC, and the other PC must answer", () => {
  const names = ownHostNames({ eth0: [{ address: "192.168.1.50" }] }, "ACCOUNTS");
  assert.equal(pointsToThisPc("http://127.0.0.1:18765", names), true);
  assert.equal(pointsToThisPc("http://localhost:18765", names), true);
  assert.equal(pointsToThisPc("http://192.168.1.50:18765", names), true);
  assert.equal(pointsToThisPc("http://accounts:18765", names), true);
  assert.equal(pointsToThisPc("http://192.168.1.10:18765", names), false);
  const status = { canSwitchToClient: true };
  assert.match(switchRefusal({ status, address: "", probe: null, ownNames: names }), /Enter the address/);
  assert.match(switchRefusal({ status, address: "http://192.168.1.50:18765", probe: null, ownNames: names }), /this PC/);
  assert.match(switchRefusal({ status, address: "http://192.168.1.10:18765", probe: { ok: false, error: "did not answer" }, ownNames: names }), /did not answer/);
  assert.equal(switchRefusal({ status, address: "http://192.168.1.10:18765", probe: { ok: true }, ownNames: names }), "");
  assert.match(switchRefusal({ status: { canSwitchToClient: false, reason: "off" }, address: "http://192.168.1.10:18765", probe: { ok: true }, ownNames: names }), /off/);
});

test("wiring: Electron checks the PIN, makes a safety copy before changing anything, and never touches books", () => {
  const main = read("./electron-main.cjs");
  const block = main.slice(main.indexOf("Fix 307"), main.indexOf('ipcMain.handle("sjmr-office-save"'));
  assert.match(main, /modeOverrideText: readModeOverride\(serverUserData\)/);
  assert.match(block, /assertModeActor/);
  assert.match(block, /action: "copy-now"/);
  // the safety copy comes before the mode file is written
  assert.ok(block.indexOf("copy-now") < block.indexOf("writeModeFile"));
  // the probe of the other PC comes before the PIN question has any effect
  assert.ok(block.indexOf("probeSjmrServer") < block.indexOf("writeModeFile"));
  assert.doesNotMatch(block, /rmSync|rmdirSync|unlinkSync\([^)]*books/, "no books file is deleted");
  assert.match(read("./preload.cjs"), /switchTo: \(input\) => vpnInvoke\("sjmr-mode-switch"/);
  assert.match(read("./client-setup.html"), /Run this PC as the main PC again/);
});

test("wiring: Network page card, Settings return button, client setup has no VPN invite", () => {
  assert.match(read("../src/routes/_authed/network.tsx"), /<ClientModeCard \/>/);
  assert.match(read("../src/routes/_authed/settings.tsx"), /<ReturnToMainPc \/>/);
  assert.match(read("./electron-main.cjs"), /const isClientLaunch = installRole\.role === "client";/);
  const setup = read("./client-setup.html");
  assert.doesNotMatch(setup, /invite|joinWithInvite|saved-vpn/i);
  assert.match(setup, /Tailscale app on the main PC and on this PC \(or phone\)/);
  assert.match(read("../scripts/pack-windows.mjs"), /"client-mode.mjs"/);
  assert.match(read("../scripts/pack-electron.mjs"), /\["client-mode.mjs", "client-mode.mjs"\]/);
});
