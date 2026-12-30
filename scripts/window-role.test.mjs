import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs, { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { laneActionAllowed } from "../desktop/lane-permissions.mjs";

const require = createRequire(import.meta.url);
const {
  CHILD_ARG,
  MAIN_ARG,
  windowRoleFromArgv,
  webPreferenceArgs,
  closeDecision,
} = require("../desktop/window-role.cjs");

const root = new URL("..", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");

function loadSafeAppPath() {
  const src = read("desktop/electron-main.cjs");
  const start = src.indexOf("function safeAppPath");
  const end = src.indexOf("function safeWindowKey");
  const sandbox = {};
  vm.runInNewContext(`${src.slice(start, end)}\nthis.safeAppPath = safeAppPath;`, sandbox);
  return sandbox.safeAppPath;
}

function applyClose(state, { role, key, confirmed }) {
  const decision = closeDecision(role, confirmed);
  if (decision.prevent) return { ...state, prevented: true };
  const children = new Map(state.children);
  if (decision.destroyChildren) children.clear();
  else if (role === "child" && key) children.delete(key);
  return { prevented: false, mainOpen: role === "main" ? false : state.mainOpen, children };
}

test("window role comes from the process arguments, not the address", () => {
  assert.equal(windowRoleFromArgv(["electron", CHILD_ARG]), "child");
  assert.equal(windowRoleFromArgv(["electron", CHILD_ARG, "--sjmr-client"]), "child");
  assert.equal(windowRoleFromArgv(["electron", MAIN_ARG]), "main");
  assert.equal(windowRoleFromArgv(["electron", MAIN_ARG, "--sjmr-client"]), "main");
  assert.equal(windowRoleFromArgv(["electron"]), "browser");
  assert.equal(windowRoleFromArgv(["electron", "/login"]), "browser");
  assert.equal(windowRoleFromArgv(["electron", CHILD_ARG, "/login"]), "child");
});

test("the main window starts maximized by default and honors the next startup preference", () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "sjmr-window-startup-"));
  const source = read("desktop/electron-main.cjs");
  const code = source.slice(source.indexOf("function startMaximizedPath"), source.indexOf("function showClientSetup"));
  const origin = "http://127.0.0.1:18765";
  class StartupWindow extends EventEmitter {
    constructor() {
      super();
      this.steps = [];
      this.webContents = { owner: this, mainFrame: { url: origin + "/settings#ui" } };
    }
    maximize() { this.steps.push("maximize"); }
    show() { this.steps.push("show"); }
    focus() { this.steps.push("focus"); }
    isDestroyed() { return false; }
    static fromWebContents(sender) { return sender.owner; }
  }
  function start() {
    let change;
    const context = {
      mainWindow: null, mainAppOrigin: origin, isClientLaunch: false, docWindows: new Map(),
      fs, path, URL, BrowserWindow: StartupWindow, app: { getPath: () => dir },
      ipcMain: { handle: (_name, callback) => { change = callback; } },
      iconIco: "", setupMenu() {}, appWebPreferences() {}, attachWebGuards() {}, restoreMinimizedWithMain() {},
      setSplash() {}, closeSplash() {},
    };
    const win = vm.runInNewContext(code + "\nensureWindow();", context);
    win.emit("ready-to-show");
    return { win, change, event: { sender: win.webContents, senderFrame: win.webContents.mainFrame } };
  }
  try {
    const first = start();
    assert.deepEqual(first.win.steps, ["maximize", "show", "focus"]);
    assert.equal(first.change(first.event), true);
    assert.throws(() => first.change(first.event, "false"), /Choose On or Off/);
    assert.throws(() => first.change({ ...first.event, senderFrame: { url: origin + "/settings" } }, false), /available in SJMR Settings/);
    first.event.senderFrame.url = "https://example.test/settings";
    assert.throws(() => first.change(first.event, false), /available in SJMR Settings/);
    first.event.senderFrame.url = origin + "/settings#ui";
    assert.equal(first.change(first.event, false), false);
    assert.deepEqual(start().win.steps, ["show", "focus"]);
    assert.equal(first.change(first.event, true), true);
    assert.deepEqual(start().win.steps, ["maximize", "show", "focus"]);
    fs.writeFileSync(path.join(dir, "window-startup.json"), "broken json");
    assert.deepEqual(start().win.steps, ["maximize", "show", "focus"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("child and main preferences do not overlap and do not add permissions", () => {
  const child = webPreferenceArgs({ client: true, role: "child" });
  const main = webPreferenceArgs({ client: false, role: "main" });
  assert.deepEqual(child, ["--sjmr-client", CHILD_ARG]);
  assert.deepEqual(main, [MAIN_ARG]);
  assert.equal(child.includes(MAIN_ARG), false);
  assert.equal(main.includes(CHILD_ARG), false);
  const src = read("desktop/window-role.cjs");
  assert.doesNotMatch(src, /requireModule|hiSec|passwordHash|permissions/);
});

test("child close is immediate and main No leaves every window open", () => {
  const start = {
    mainOpen: true,
    children: new Map([["a", 1], ["b", 2]]),
  };
  const no = applyClose(start, { role: "main", confirmed: false });
  assert.equal(no.prevented, true);
  assert.equal(no.mainOpen, true);
  assert.equal(no.children.size, 2);
  const yes = applyClose(start, { role: "main", confirmed: true });
  assert.equal(yes.prevented, false);
  assert.equal(yes.mainOpen, false);
  assert.equal(yes.children.size, 0);
  const one = applyClose(start, { role: "child", key: "a", confirmed: true });
  assert.equal(one.prevented, false);
  assert.equal(one.mainOpen, true);
  assert.deepEqual([...one.children.keys()], ["b"]);
  assert.equal(closeDecision("child", false).prevent, false);
  assert.equal(closeDecision("child", false).destroyChildren, false);
});

test("the packaged main process uses that decision and Enter defaults to Yes", () => {
  const main = read("desktop/electron-main.cjs");
  const preload = read("desktop/preload.cjs");
  const doc = read("src/lib/doc-window.ts");
  const shell = read("src/components/app-shell.tsx");
  const root = read("src/routes/__root.tsx");
  assert.match(main, /appWebPreferences\("main"\)/);
  assert.match(main, /appWebPreferences\("child"\)/);
  assert.match(main, /closeDecision\(role, confirmed\)/);
  assert.match(main, /buttons: \["Yes", "No"\]/);
  assert.match(main, /defaultId: 0/);
  assert.match(main, /cancelId: 1/);
  assert.match(main, /Do you want to close SJMR Accounting\?/);
  assert.match(main, /function askMainClose/);
  // a blank or busy window never answers the script: Yes must still close it (the wait is limited)
  const ask = main.slice(main.indexOf('function askMainClose'), main.indexOf('function armCloseGuard'));
  assert.match(ask, /Promise\.race\(\[[\s\S]*executeJavaScript[\s\S]*setTimeout\(resolve, 2000\)/);
  assert.match(main, /quitApproved/);
  assert.doesNotMatch(main, /role:\s*"quit"/);
  assert.match(main, /if \(stopping \|\| quitApproved\) return/);
  assert.match(main, /if \(decision\.destroyChildren\) closeDocWindows\(\)/);
  assert.doesNotMatch(main, /mainWindow\.on\("close", \(\) => \{\s*closeDocWindows\(\)/);
  assert.match(preload, /CHILD_ARG|sjmr-child-window/);
  assert.match(preload, /role,/);
  assert.doesNotMatch(preload, /requireModule|passwordHash|hiSec/);
  assert.ok(preload.includes(CHILD_ARG));
  assert.ok(preload.includes(MAIN_ARG));
  const childAt = doc.indexOf("if (child || isDesktopChild())");
  const askAt = doc.indexOf('askDiscard("close")');
  assert.ok(childAt > 0 && askAt > childAt);
  const childBranch = doc.slice(childAt, askAt);
  assert.match(childBranch, /confirmClose/);
  assert.doesNotMatch(childBranch, /askDiscard|saveReceipt|saveVendorPayment|saveInvoice/);
  assert.match(shell, /if \(isChildWindow\(\)\) return/);
  assert.match(shell, /sjmr-allow-unload/);
  assert.match(shell, /if \(isDesktopChild\(\)\) void closeCurrentSurface\(true\)/);
  assert.match(root, /sjmrOffice\.role==="child"/);
  assert.match(read("src/routes/_authed/vendor-payments/new.tsx"), /saveVendorPayment/);
  assert.match(read("src/routes/_authed/vendor-payments/$id.tsx"), /saveVendorPayment/);
  assert.doesNotMatch(read("src/routes/_authed/vendor-payments/index.tsx"), /saveVendorPayment/);
  assert.match(read("src/components/app-shell.tsx"), /formOnly \?/);
  assert.match(read("src/lib/ui-prefs.ts"), /noteChildSurfaceFromLocation/);
  assert.doesNotMatch(read("src/lib/ui-prefs.ts"), /sessionStorage\.setItem\(CHILD_KEY/);
  assert.match(read("src/routes/_authed/index.tsx"), /TxnLink to="\/invoices\/\$id"/);
  assert.match(read("src/routes/_authed/pdc.tsx"), /TxnLink to="\/vendor-payments\/new"/);
  assert.match(read("src/routes/_authed/pdc.tsx"), /TxnLink to="\/receipts\/new"/);
  assert.match(read("src/routes/_authed/jobs.tsx"), /openAppPath\(path, "sjmr_invoice_new"/);
});

test("document, history and report paths can open in a child window", () => {
  const safeAppPath = loadSafeAppPath();
  const paths = [
    "/invoices/new",
    "/invoices/abc",
    "/invoices?customerId=c1&view=history&child=1",
    "/quotations/new",
    "/quotations/abc",
    "/proformas/new",
    "/purchases/new",
    "/purchases/abc",
    "/purchase-orders/new",
    "/receipts/new",
    "/receipts/abc",
    "/receipts?customerId=c1&view=history",
    "/vendor-payments/new?purchaseId=p1&child=1",
    "/vendor-payments/abc",
    "/vendor-payments?listSupplier=s1",
    "/reports?tab=supp&supplier=s1",
    "/journals",
    "/journals?open=expense-jv&form=edit&child=1",
    "/expense-entry?child=1",
    "/settings?section=tax",
    "/timesheets?employeeId=e1",
    "/customers",
    "/vendors",
    "/credit-notes/new",
    "/credit-notes/abc",
    "/debit-notes/abc",
    "/delivery-notes/abc",
    "/payroll/abc",
  ];
  for (const path of paths) assert.equal(safeAppPath(path), path, path);
  assert.equal(safeAppPath("/database"), "");
  assert.equal(safeAppPath("/login"), "");
  assert.equal(safeAppPath("/invoices/../settings"), "");
});



test("the actual document-window IPC accepts journal and expense keys while rejecting unsafe paths", async () => {
  const src=read("desktop/electron-main.cjs"), sandbox={};
  const start=src.indexOf("function safeAppPath"), end=src.indexOf("const closeAllowed",start);
  vm.runInNewContext(`${src.slice(start,end)};this.safeAppPath=safeAppPath;this.safeWindowKey=safeWindowKey;`,sandbox);
  const ref=read("src/lib/doc-ref.ts"), keySource=ref.slice(ref.indexOf('export function docWindowKey'),ref.indexOf('export function reportDrillPath'));
  const keyJs=keySource.replace('export function','function').replace('kind: string, id: string): string','kind, id)');
  vm.runInNewContext(`${keyJs};this.docWindowKey=docWindowKey;`,sandbox);
  let handler;const created=[];
  class Window { constructor(options){created.push(options);this.webContents={getURL:()=>''};} once(){} on(){} loadURL(url){this.url=url;} }
  Object.assign(sandbox,{ipcMain:{handle:(name,fn)=>{assert.equal(name,'sjmr-open-window');handler=fn;}},URL,isClientLaunch:false,docWindows:new Map(),BrowserWindow:Window,fs:{existsSync:()=>false},iconIco:'test.ico',appWebPreferences:role=>({role}),attachWebGuards:()=>{}});
  const ipcStart=src.indexOf('ipcMain.handle("sjmr-open-window"'),ipcEnd=src.indexOf('\nfunction createWindow',ipcStart);
  vm.runInNewContext(src.slice(ipcStart,ipcEnd),sandbox);
  const event={sender:{getURL:()=> 'http://127.0.0.1:18765/journals'}};
  for(const [kind,id,path] of [['Journal','new','/journals?form=new&child=1'],['Journal','expense-jv','/journals?open=expense-jv&form=edit&child=1'],['Expense','entry','/expense-entry?child=1']]) {
    const key=sandbox.docWindowKey(kind,id);assert.ok(sandbox.safeWindowKey(key));
    const result=await handler(event,{path,key,title:'Voucher'});assert.equal(result.ok,true);
  }
  assert.equal(created.length,3);assert.ok(created.every(w=>w.webPreferences.role==='child'));
  await assert.rejects(()=>handler(event,{path:'/database',key:'sjmr_invalid'}),/not available/);
  await assert.rejects(()=>handler(event,{path:'https://other.example/',key:'sjmr_invalid'}),/not available/);
  await assert.rejects(()=>handler(event,{path:'/journals',key:'journal-edit:expense-jv'}),/not available/);
});

// Fix 937: "Repeat This Invoice" was refused with "This transaction is not available": its screen was not in the list of the desktop program.
test("every screen that is opened with openAppPath is one the desktop program accepts", () => {
  const safeAppPath = loadSafeAppPath(), refused = [];
  let calls = 0;
  const look = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) { look(file); continue; }
      if (!/\.tsx?$/.test(e.name) || /\.test\.|routeTree/.test(e.name)) continue;
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/(?:openAppPath|openAppPathReported|guardNewWindowClick|onDocWindowClick)\(\s*(?:event,|e,)?\s*([`"'])(\/[^`"']*)\1/g)) {
        // `/${to}/new` is proformas or invoices
        const target = m[2].replace(/^\/\$\{[^}]*\}\//, "/invoices/").replace(/\$\{[^}]*\}+/g, "x");
        calls += 1;
        if (!safeAppPath(target)) refused.push(`${file}: ${target}`);
      }
    }
  };
  look(fileURLToPath(new URL("src", root)));
  assert.ok(calls > 40, `${calls} calls found`);
  assert.deepEqual(refused, []);
  assert.equal(safeAppPath("/repeat-invoices?from=i1&child=1"), "/repeat-invoices?from=i1&child=1");
});
