// Electron 45: the printer default no longer comes from Electron (isDefault was removed in Electron 36), the version is pinned with its
// official SHA-256, and the preload uses nothing that sandboxed preloads lost in Electron 45 (Buffer, setImmediate, node module shims).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const main = fs.readFileSync(new URL("./electron-main.cjs", import.meta.url), "utf8");
const preload = fs.readFileSync(new URL("./preload.cjs", import.meta.url), "utf8");
const pack = fs.readFileSync(new URL("../scripts/pack-windows.mjs", import.meta.url), "utf8");

function loadDefaultPrinter(platform, spawn) {
  const start = main.indexOf("function systemDefaultPrinter()");
  const end = main.indexOf('ipcMain.handle("sjmr-list-printers"');
  assert.ok(start > 0 && end > start, "systemDefaultPrinter is in electron-main.cjs");
  const context = { process: { platform }, spawn, setTimeout, clearTimeout, String };
  vm.createContext(context);
  vm.runInContext(main.slice(start, end) + "\nthis.fn = systemDefaultPrinter;", context);
  return context.fn;
}

test("the Windows default printer is read from Windows, not from Electron's list", async () => {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit("data", "HP LaserJet 1020\r\nignored\r\n");
      child.emit("close", 0);
    });
    return child;
  };
  assert.equal(await loadDefaultPrinter("win32", spawn)(), "HP LaserJet 1020");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "powershell");
  assert.match(calls[0].args.join(" "), /System\.Drawing\.Printing\.PrinterSettings/);
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(await loadDefaultPrinter("linux", spawn)(), "", "not Windows: nothing to ask");
  assert.equal(calls.length, 1);
  const broken = () => { throw new Error("no powershell"); };
  assert.equal(await loadDefaultPrinter("win32", broken)(), "");
});

test("a cheque never goes to 'the first printer' any more; the printer list marks the default from Windows", () => {
  assert.doesNotMatch(main, /\.isDefault\)/, "Electron's isDefault is gone (Electron 36)");
  assert.doesNotMatch(main, /\|\| \(printers \|\| \[\]\)\[0\]/);
  assert.match(main, /const standard = await systemDefaultPrinter\(\);/);
  assert.match(main, /names\.includes\(standard\) \? standard : names\.length === 1 \? names\[0\] : ""/);
  assert.match(main, /isDefault: Boolean\(standard\) && p\.name === standard/);
});

test("Electron 45.8.2 is pinned with the official SHA-256 of the Windows zip", () => {
  assert.match(pack, /"v45\.8\.2": "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3"/);
  assert.match(pack, /\|\| "v45\.8\.2";/, "the default version is 45.8.2");
  assert.match(pack, /ELECTRON_SHA256S\[ELECTRON_VER\]/);
});

test("the sandboxed preload uses only what Electron 45 still gives it", () => {
  const requires = [...preload.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
  assert.deepEqual(requires, ["electron"]);
  assert.doesNotMatch(preload, /\bBuffer\b|\bsetImmediate\b|\bclearImmediate\b/);
});
