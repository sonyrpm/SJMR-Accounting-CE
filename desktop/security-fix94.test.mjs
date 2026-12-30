import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defaultOpenCommand } from "./pdf-delivery.mjs";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");

test("S9: opening a file never goes through a shell", () => {
  const evil = "C:\\PDF\\a & calc.exe & b.pdf";
  const win = defaultOpenCommand(evil, "win32");
  assert.equal(win.command, "rundll32.exe");
  assert.deepEqual(win.args, ["url.dll,FileProtocolHandler", evil]);
  assert.deepEqual(defaultOpenCommand("/tmp/a b.pdf", "linux"), { command: "xdg-open", args: ["/tmp/a b.pdf"] });
  assert.deepEqual(defaultOpenCommand("/tmp/a.pdf", "darwin"), { command: "open", args: ["/tmp/a.pdf"] });
  assert.equal(defaultOpenCommand("https://accounts.example.com/x?a=1&b=2", "win32").args[1], "https://accounts.example.com/x?a=1&b=2");
});

test("S9: only absolute files and web addresses are opened", () => {
  assert.equal(defaultOpenCommand("calc.exe", "win32"), null);
  assert.equal(defaultOpenCommand("..\\x.pdf", "win32"), null);
  assert.equal(defaultOpenCommand("javascript:alert(1)", "win32"), null);
  assert.equal(defaultOpenCommand("file:///c:/x", "win32"), null);
  assert.equal(defaultOpenCommand("C:\\a.pdf\nb", "win32"), null);
  assert.equal(defaultOpenCommand("", "win32"), null);
  assert.equal(defaultOpenCommand(null, "linux"), null);
});

test("S9: run.mjs uses the helper, no cmd /c start; the Community Edition cloud-backup stub opens nothing", () => {
  const run = read("./run.mjs");
  assert.match(run, /defaultOpenCommand/);
  assert.doesNotMatch(run, /spawn\("cmd",\s*\["\/c",\s*"start"/);
  const cloud = read("./cloud-backup.mjs");
  assert.doesNotMatch(cloud, /spawn\(|exec\(|child_process/);
});

test("S8: server error handler does not send stack traces to the browser", () => {
  const src = read("./run.mjs");
  const at = src.indexOf("if (res.headersSent || res.writableEnded) return;\n        res.statusCode = 500;");
  assert.ok(at > 0);
  const block = src.slice(at, at + 400);
  assert.doesNotMatch(block, /res\.end\([^)]*(stack|message)/);
  assert.match(block, /console\.error/);
});

test("S10: cheque print window is sandboxed and cannot leave its own file", () => {
  const src = read("./electron-main.cjs");
  const at = src.indexOf('ipcMain.handle("sjmr-print-cheque"');
  assert.ok(at > 0);
  const block = src.slice(at, at + 5000);
  assert.match(block, /sandbox: true/);
  assert.doesNotMatch(block, /sandbox: false/);
  assert.match(block, /setWindowOpenHandler\(\(\) => \(\{ action: "deny" \}\)\)/);
  assert.match(block, /will-navigate/);
  assert.match(block, /onBeforeRequest/);
  assert.match(block, /partition:/);
});
