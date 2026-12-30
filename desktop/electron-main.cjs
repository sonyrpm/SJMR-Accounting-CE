"use strict";

const { app, BrowserWindow, Menu, dialog, shell, ipcMain, safeStorage, session, powerMonitor, net: electronNet } = require("electron");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn, execFile } = require("child_process");
const net = require("net");
const os = require("os");
const crypto = require("crypto");
const { webPreferenceArgs, closeDecision } = require("./window-role.cjs");
const { resolveInstallRole, readRoleFile, readModeOverride, parseRoleManifest } = require("./install-role.cjs");
const { shouldClearClientStorage, readLastClientUrl, writeLastClientUrl } = require("./client-session.cjs");
const { makeSecureText } = require("./secure-text.cjs");
const secureText = makeSecureText(safeStorage);
const { allowsServerPrivilege, isVpnForwarderUrl } = require("./window-trust.cjs");
const { resolveDataRoot } = require("./data-root.cjs");
const { verifyServerFiles } = require("./server-manifest.cjs");

const electronRoot = path.resolve(__dirname, "../..");
const appRoot = path.resolve(electronRoot, "..");
/** Books, backups, PDFs, security and logs. Same as appRoot unless setup chose another data folder. */
let dataFolderError = null;
let dataRoot = appRoot;
const readyFile = path.join(appRoot, "server.ready");
const pidFile = path.join(appRoot, "server.pid");
const nodeExe = path.join(appRoot, "node.exe");
const runJs = path.join(appRoot, "run.mjs");
const packedIcon = path.join(__dirname, "icon.ico");
const iconIco = fs.existsSync(packedIcon)
  ? packedIcon
  : path.join(appRoot, "SJMR.ico");
const hostTokenFile = path.join(appRoot, "host-open.token");
const VPN_LOCAL_PORT = 18766;
const vpnProxySecret = crypto.randomBytes(24).toString("hex");
const vpnClientToken = crypto.randomBytes(24).toString("hex");
let vpnManager = null;
let vpnOptions = null;
let filesRuntime = null;
let filesWindow = null;
let filesTokenArmed = false;

// Fix 307: the program-data folder of a Server installation (read before a client start moves userData).
const serverUserData = app.getPath("userData");
const installRole = resolveInstallRole({
  manifestText: readRoleFile(appRoot),
  argv: process.argv,
  modeOverrideText: readModeOverride(serverUserData),
});
// Community edition: an office client PC is a normal install switched to client mode (Network > This PC), or a role file.
const isClientLaunch = installRole.role === "client";
if (!isClientLaunch) {
  try {
    dataRoot = resolveDataRoot(appRoot);
  } catch (err) {
    dataFolderError = err;
  }
}
// A Client shortcut still passes --client. installation-role.json stays authoritative if that argument disagrees.

try {
  app.setAppUserModelId(isClientLaunch ? "SJMR.Accounting.Office" : "SJMR.Accounting");
} catch {
  /* ignore */
}

// Windows treats a covered Electron window as idle and then stops delivering
// clicks and keystrokes until the window is resized. Minimize/maximize only
// hid that. Keep the books window awake and do not use that occlusion check.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

if (isClientLaunch) {
  try {
    app.setPath("userData", path.join(app.getPath("appData"), "SJMRAccountingOffice"));
  } catch {
    /* ignore */
  }
}

const clientCfgPath = () => path.join(app.getPath("userData"), "office-client.json");
function readClientCfg() {
  try {
    return JSON.parse(fs.readFileSync(clientCfgPath(), "utf8"));
  } catch {
    return null;
  }
}
function writeClientCfg(cfg) {
  fs.mkdirSync(path.dirname(clientCfgPath()), { recursive: true });
  fs.writeFileSync(clientCfgPath(), JSON.stringify(cfg, null, 2));
}

const INSTANCE_LOCK =
  process.platform === "win32"
    ? "\\\\.\\pipe\\SJMR-Accounting-books"
    : path.join(os.tmpdir(), "SJMR-Accounting-books.sock");

let mainWindow = null;
let mainAppOrigin = "";
let splashWindow = null;
let splashState = { percent: 6, label: "Starting SJMR Accounting" };
let stopping = false;
const docWindows = new Map();

function appWebPreferences(role) {
  return {
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    spellcheck: false,
    preload: path.join(__dirname, "preload.cjs"),
    additionalArguments: webPreferenceArgs({ client: isClientLaunch, role }),
  };
}

function safeAppPath(raw) {
  const s = String(raw || "").trim();
  if (!s.startsWith("/") || s.startsWith("//") || s.length > 500) return "";
  let decoded;
  try {
    decoded = decodeURI(s);
  } catch {
    return "";
  }
  // Reject ASCII controls so a document path cannot smuggle a newline or null.
  // eslint-disable-next-line no-control-regex
  if (decoded.includes("..") || decoded.includes("\\") || /[\u0000-\u001f]/.test(decoded)) return "";
  const pathOnly = s.split("?")[0].replace(/\/+$/, "") || "/";
  const prefixes = [
    "/invoices/",
    "/receipts/",
    "/purchases/",
    "/vendor-payments/",
    "/credit-notes/",
    "/debit-notes/",
    "/quotations/",
    "/proformas/",
    "/delivery-notes/",
    "/purchase-orders/",
    "/payroll/",
    "/print/adjustment/",
  ];
  const exact = new Set([
    "/invoices",
    "/receipts",
    "/journals",
    "/expense-entry",
    "/employee-payments",
    "/advances",
    "/reports",
    "/customers",
    "/vendors",
    "/inventory",
    "/accounts",
    "/vendor-payments",
    "/timesheets",
    "/settings",
    // Fix 937: these are opened from a menu or a list too (Repeat This Invoice, Purchase History, Adjust, assembly build, job of a report)
    "/repeat-invoices",
    "/purchases",
    "/inventory-adjustments",
    "/manufacturing",
    "/jobs",
  ]);
  if (exact.has(pathOnly) || prefixes.some((p) => pathOnly.startsWith(p))) return s;
  return "";
}

function safeWindowKey(raw) {
  const key = String(raw || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  return key.startsWith("sjmr") ? key : "";
}

const closeAllowed = new Set();
const quitAsking = new Set();
let quitApproved = false;

function askMainClose(win) {
  if (!win || win.isDestroyed()) return;
  const id = win.webContents.id;
  if (quitAsking.has(id)) return;
  quitAsking.add(id);
  dialog.showMessageBox(win, {
    type: "question",
    buttons: ["Yes", "No"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    title: "SJMR Accounting",
    message: "Do you want to close SJMR Accounting?",
    detail: "No leaves every window open. Yes closes document windows, then this one. Nothing is saved or posted.",
  }).then(async (result) => {
    quitAsking.delete(id);
    if (result.response !== 0 || win.isDestroyed()) return;
    try {
      // A window that is blank or busy never answers this script. Waiting for it for ever made "Yes" do nothing (a test PC, 2026-11-04:
      // the window was stuck and the close dialog could not close it), so the wait is limited and the window is closed anyway.
      await Promise.race([
        win.webContents.executeJavaScript("window.dispatchEvent(new CustomEvent('sjmr-allow-unload'))"),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    } catch {
      /* the window can still close */
    }
    if (win.isDestroyed()) return;
    closeAllowed.add(win.webContents.id);
    quitApproved = true;
    win.close();
  }).catch(() => {
    quitAsking.delete(id);
  });
}

function armCloseGuard(win, role) {
  win.on("close", (event) => {
    if (win.isDestroyed()) return;
    if (stopping) {
      if (role === "main") closeDocWindows();
      return;
    }
    const id = win.webContents.id;
    const confirmed = closeAllowed.has(id);
    const decision = closeDecision(role, confirmed);
    if (!decision.prevent) {
      if (confirmed) closeAllowed.delete(id);
      if (decision.destroyChildren) closeDocWindows();
      return;
    }
    event.preventDefault();
    askMainClose(win);
  });
}

ipcMain.handle("sjmr-confirm-close", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return { ok: false };
  closeAllowed.add(win.webContents.id);
  win.close();
  return { ok: true };
});

// Fix 143: "Minimize SJMR" on the operation bar. Every open window of the program is minimized, and they all come back
// together when the main window is restored from the taskbar. Only windows of this program have the bridge that calls it.
const minimizedForOperation = new Set();
// Database engine card: "Browse..." for the PostgreSQL package file. Only a path is returned; the books server checks the file
// (administrator + SHA-256) before anything is used.
ipcMain.handle("sjmr-pick-package-file", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || undefined;
  const picked = await dialog.showOpenDialog(win, {
    title: "Choose the PostgreSQL package file",
    filters: [{ name: "PostgreSQL package (zip)", extensions: ["zip"] }],
    properties: ["openFile"],
  });
  if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: false, error: "" };
  return { ok: true, path: picked.filePaths[0] };
});
ipcMain.handle("sjmr-minimize-all", () => {
  let count = 0;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isMinimizable()) continue;
    minimizedForOperation.add(win);
    win.minimize();
    count += 1;
  }
  return { ok: true, count };
});
// Fix 164: memory and processor of the whole computer, for the guard that refuses a heavy print / export above 80 %.
// Processor = busy share of all cores over a 0.4 s sample. Read only; a failure answers {} and the guard then allows the job.
function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const value of Object.values(cpu.times)) total += value;
    idle += cpu.times.idle;
  }
  return { idle, total };
}
ipcMain.handle("sjmr-resource-status", async () => {
  try {
    const first = cpuTimes();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const second = cpuTimes();
    const total = second.total - first.total;
    const cpuPct = total > 0 ? (1 - (second.idle - first.idle) / total) * 100 : undefined;
    const totalMem = os.totalmem();
    const memoryPct = totalMem > 0 ? (1 - os.freemem() / totalMem) * 100 : undefined;
    return { memoryPct, cpuPct };
  } catch {
    return {};
  }
});
function restoreMinimizedWithMain() {
  for (const win of [...minimizedForOperation]) {
    minimizedForOperation.delete(win);
    if (!win.isDestroyed() && win.isMinimized()) win.restore();
  }
}

function attachWebGuards(win, role) {
  armCloseGuard(win, role);
  win.webContents.setBackgroundThrottling(false);
  // Electron keeps document.visibilityState visible with background throttling off.
  const notifyWindowVisibility = () => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send("sjmr-window-hidden", win.isMinimized() || !win.isVisible());
    }
  };
  for (const event of ["minimize", "restore", "show", "hide"]) win.on(event, notifyWindowVisibility);
  win.webContents.on("did-finish-load", notifyWindowVisibility);
  win.webContents.setWindowOpenHandler(({ url }) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return { action: "deny" };
    }
    const host = parsed.hostname;
    const local = host === "127.0.0.1" || host === "localhost";
    if (local || isClientLaunch) {
      const m = parsed.pathname.match(/\/print\/([^/]+)\/([^/]+)/);
      if (m && win && !win.isDestroyed()) {
        const kind = decodeURIComponent(m[1]);
        const id = decodeURIComponent(m[2]);
        const pdf = parsed.searchParams.get("pdf") === "1";
        win.webContents
          .executeJavaScript(
            `window.dispatchEvent(new CustomEvent("sjmr-print-preview",{detail:${JSON.stringify({ kind, id, pdf })}}))`,
          )
          .catch(() => undefined);
      }
      return { action: "deny" };
    }
    if (/^https?:$/i.test(parsed.protocol)) shell.openExternal(url);
    return { action: "deny" };
  });
}

function closeDocWindows() {
  for (const win of docWindows.values()) {
    if (!win.isDestroyed()) win.destroy();
  }
  docWindows.clear();
}

function readPort() {
  try {
    const p = String(fs.readFileSync(readyFile, "utf8")).trim();
    return /^\d+$/.test(p) ? p : "";
  } catch {
    return "";
  }
}

function readPid() {
  try {
    const pid = String(fs.readFileSync(pidFile, "utf8")).trim();
    return /^\d+$/.test(pid) ? pid : "";
  } catch {
    return "";
  }
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

function serverAlive() {
  return pidAlive(readPid());
}

function instanceLockHeld() {
  return new Promise((resolve) => {
    const sock = net.connect({ path: INSTANCE_LOCK });
    const timer = setTimeout(() => {
      sock.destroy();
      resolve(false);
    }, 400);
    sock.once("connect", () => {
      clearTimeout(timer);
      sock.destroy();
      resolve(true);
    });
    sock.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

function getJson(url, timeoutMs) {
  return new Promise((resolve) => {
    const lib = String(url).startsWith("https:") ? require("https") : http;
    const req = lib.get(url, { timeout: timeoutMs }, (res) => {
      let data = "";
      res.on("data", (c) => {
        data += c;
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve(null);
        }
      });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function probeExistingPort() {
  const base = Number(process.env.SJMR_PORT || 18765);
  for (let i = 0; i < 12; i += 1) {
    const port = base + i;
    for (const name of ["sjmr-desktop.json"]) {
      const body = await getJson(`http://127.0.0.1:${port}/${name}`, 500);
      if (body && (body.installed === true || body.lan === true || body.name)) return String(port);
    }
  }
  return "";
}

const startupLogPath = dataFolderError ? path.join(os.tmpdir(), "books-startup.log") : path.join(dataRoot, "books-startup.log");

function appendStartupLog(line) {
  try {
    fs.appendFileSync(startupLogPath, line.endsWith("\n") ? line : `${line}\n`);
  } catch {
    /* a diagnostic-log failure must not block or change the books */
  }
}

/** Fix 848: what this start wrote to the log (at most the last 256 KB). */
function startupLogSince(offset) {
  try {
    const text = fs.readFileSync(startupLogPath);
    const from = offset > 0 && offset <= text.length ? offset : 0;
    return text.subarray(Math.max(from, text.length - 262144)).toString("utf8");
  } catch {
    return "";
  }
}

function licenseDir() {
  return path.join(app.getPath("userData"), "licensing");
}

async function openLicenseStore() {
  const { openLicense } = await import("./license-core.mjs");
  return openLicense(licenseDir());
}

async function postLicense() {
  return { status: 0, body: { error: "The Community Edition has no licence server." } };
}

async function notifyBooksLicense() {
  try {
    const port = readPort();
    if (!port) return;
    const token = fs.readFileSync(hostTokenFile, "utf8").trim();
    await fetch(`http://127.0.0.1:${port}/__desktop/license/reload`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sjmr-host-token": token },
    });
  } catch {
    /* the books re-read the licence within a minute */
  }
}

async function acceptLicense() {
  return { ok: false, error: "The Community Edition needs no licence." };
}

async function booksHost(pathname, options) {
  const port = readPort();
  if (!port) throw new Error("The books are not running.");
  const token = fs.readFileSync(hostTokenFile, "utf8").trim();
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: options && options.method ? options.method : "GET",
    headers: { "content-type": "application/json", "x-sjmr-host-token": token },
    body: options && options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data && data.error) || "Not allowed");
  return data;
}

// Community Edition: no office network commands from a licence server.
async function clearLanRestartFlag() {}

// Community Edition: no licence server, so there is no online licence check, refresh or push stream.
async function checkOfflineLicenceOnline() {
  return { checked: false };
}

async function refreshLicenseIfDue() {
  return { called: false };
}

function syncPushStream() {}
function restartPushStream() {}
function startPushWatch() {}

// Community Edition: the licence screen shows the fixed Free licence; activation, trials and licence files are not used.
const FREE_NO_LICENCE = "The Community Edition needs no licence.";
function registerLicenseIpc() {
  if (isClientLaunch) return;
  ipcMain.handle("sjmr-license-status", async () => {
    const store = await openLicenseStore();
    const { installPwPending } = await import("./superadmin-security-store.mjs");
    return { ...store.licenseState(new Date().toISOString()), installId: store.installId(), licenseId: null, installPwPending: installPwPending(dataRoot) === true };
  });
  for (const channel of ["sjmr-license-activate", "sjmr-activation-ask", "sjmr-activation-status", "sjmr-license-trial", "sjmr-license-release", "sjmr-license-import-file"]) {
    ipcMain.handle(channel, async () => ({ ok: false, error: FREE_NO_LICENCE }));
  }
  ipcMain.handle("sjmr-license-refresh", async () => {
    const store = await openLicenseStore();
    return { ok: true, state: store.licenseState(new Date().toISOString()), online: false };
  });
}

async function booksMissingChoice() {
  let prot;
  try {
    prot = await import("./books-protection.mjs");
  } catch {
    return false;
  }
  const notice = prot.readMissingNotice(dataRoot);
  if (!notice) return false;
  if (notice.kind === "damaged") {
    // Fix 218: the books exist but cannot be opened (a crash damaged them). One click restores the newest good safety copy.
    const labels = notice.copyFile ? ["Repair now (restore the latest safety copy)", "Close"] : ["Close"];
    const asked = await dialog.showMessageBox({
      type: "warning",
      title: "SJMR Accounting",
      message: "Your books could not be opened",
      detail: notice.message,
      buttons: labels,
      defaultId: 0,
      cancelId: labels.length - 1,
      noLink: true,
    });
    if (labels[asked.response] !== labels[0] || !notice.copyFile) return false;
    return prot.writeGuardAction(dataRoot, "repair", notice.copyFile);
  }
  const buttons = notice.copyFile
    ? ["Restore latest safety copy", "Start new empty books", "Close"]
    : ["Start new empty books", "Close"];
  const shown = await dialog.showMessageBox({
    type: "warning",
    title: "SJMR Accounting",
    message: "Your books are missing",
    detail: notice.message,
    buttons,
    defaultId: buttons.length - 1,
    cancelId: buttons.length - 1,
    noLink: true,
  });
  const label = buttons[shown.response];
  if (label === "Restore latest safety copy") {
    return prot.writeGuardAction(dataRoot, "restore", notice.copyFile);
  }
  if (label === "Start new empty books") {
    const sure = await dialog.showMessageBox({
      type: "warning",
      title: "SJMR Accounting",
      message: "Start new empty books?",
      detail: "The old invoices will NOT be in the new books. Only do this if you removed the books on purpose.",
      buttons: ["Start new empty books", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (sure.response !== 0) return false;
    return prot.writeGuardAction(dataRoot, "empty");
  }
  return false;
}

/**
 * Fix 166: the program-file check (every file hashed, same rule as before) starts as soon as the window system is ready and runs while the
 * cloud bridge and other start-up work happen. startServer waits for its answer before the books process is started, and uses it once.
 */
let programFilesEarly = null;
/** The books service this window started, and how it ended (null while it still runs). */
let booksChild = null;
let booksChildExit = null;
/** Open item 53: what the window says while it waits for the books, and why it stopped waiting (set by waitBooksPort). */
let booksWaitNote = "";
let booksWaitFinal = "";
/** Last state of the database service seen while waiting: running, start_pending, stopped, ... ("" = not read). */
let booksWaitState = "";
function checkProgramFiles() {
  return verifyServerFiles({
    appRoot,
    manifestPath: path.join(__dirname, "server-manifest.json"),
    isPackaged: app.isPackaged === true,
  });
}
function beginProgramFileCheck() {
  const started = Date.now();
  programFilesEarly = { started, result: checkProgramFiles().catch(() => ({ ok: false, path: "server-manifest.json" })) };
}

function booksNodeOptions(existing) {
  const kept = String(existing || "").split(/\s+/).filter((part) => part && !part.startsWith("--max-old-space-size"));
  kept.push("--max-old-space-size=4096");
  return kept.join(" ");
}

async function startServer(bridge) {
  const stamp = new Date().toISOString();
  if (isClientLaunch || installRole.role !== "server") {
    appendStartupLog(`[${stamp}] client installation refused to start the books.`);
    return false;
  }
  if (!fs.existsSync(nodeExe) || !fs.existsSync(runJs)) {
    appendStartupLog(`[${stamp}] books service was not started because node.exe or run.mjs is missing.`);
    return false;
  }
  if (serverAlive() && readPort()) return false;
  if (await instanceLockHeld()) return false;
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "" };
  try {
    let token = "";
    try {
      token = fs.readFileSync(hostTokenFile, "utf8").trim();
    } catch {
      token = "";
    }
    if (!token) {
      token = crypto.randomBytes(24).toString("hex");
      fs.writeFileSync(hostTokenFile, token, { mode: 0o600 });
    }
    env.SJMR_HOST_OPEN_TOKEN = token;
    env.SJMR_VPN_PROXY_SECRET = vpnProxySecret;
    env.SJMR_VPN_CONFIG = path.join(app.getPath("userData"), "vpn", "vpn-dev.json");
  } catch {
    /* the books process writes its own token when this copy fails */
  }
  env.SJMR_LICENSE_DIR = path.join(app.getPath("userData"), "licensing");
  // Customer site 2026-11-08: the books process died at about 2 GB (exit 134, JavaScript heap out of memory)
  // while opening the company and while making a safety copy. This raises only that process. The window is unchanged.
  env.NODE_OPTIONS = booksNodeOptions(env.NODE_OPTIONS);
  if (bridge && bridge.port && bridge.token) {
    env.SJMR_CLOUD_BRIDGE_PORT = String(bridge.port);
    env.SJMR_CLOUD_BRIDGE_TOKEN = bridge.token;
  }
  const checkStarted = Date.now();
  let programFiles;
  const early = programFilesEarly;
  programFilesEarly = null; // used once: a second start (after the books-missing choice) checks again
  try {
    programFiles = early ? await early.result : await checkProgramFiles();
  } catch {
    programFiles = { ok: false, path: "server-manifest.json" };
  }
  appendStartupLog(`[${stamp}] server file check ${Date.now() - (early ? early.started : checkStarted)}ms${early ? " (started early)" : ""}`);
  if (!programFiles.ok) {
    appendStartupLog(`program files changed: ${programFiles.path || "server-manifest.json"}`);
    dialog.showErrorBox("SJMR Accounting", "Program files were changed. Reinstall SJMR Accounting.");
    return "blocked";
  }
  appendStartupLog(`[${stamp}] starting books service heap=4096`);
  let logFd;
  try {
    logFd = fs.openSync(startupLogPath, "a");
  } catch {
    logFd = null;
  }
  // Passed as a node argument. NODE_OPTIONS does not work: Electron removes it before this process starts,
  // so a machine setting never reaches the books process (customer log, heap still capped at about 2 GB).
  const child = spawn(nodeExe, ["--max-old-space-size=4096", runJs], {
    cwd: appRoot,
    detached: true,
    stdio: logFd == null ? "ignore" : ["ignore", logFd, logFd],
    windowsHide: true,
    env,
  });
  if (logFd != null) {
    try {
      fs.closeSync(logFd);
    } catch {
      /* the books service keeps its own copy of this log */
    }
  }
  booksChild = child;
  booksChildExit = null;
  child.once("exit", (code, signal) => {
    booksChildExit = { code, signal };
    appendStartupLog(`[${new Date().toISOString()}] books service exited code=${code} signal=${signal || ""}`);
  });
  child.once("error", (err) => {
    booksChildExit = { code: -1, signal: "" };
    appendStartupLog(`[${new Date().toISOString()}] books service could not start: ${err && err.message ? err.message : String(err)}`);
  });
  child.unref();
  return true;
}

function startCloudBridge() {
  return new Promise((resolve) => {
    const token = crypto.randomBytes(24).toString("hex");
    const server = http.createServer((req, res) => {
      const remote = String(req.socket.remoteAddress || "");
      if (remote !== "127.0.0.1" && remote !== "::ffff:127.0.0.1" && remote !== "::1") {
        res.statusCode = 403;
        res.end("{}");
        return;
      }
      const chunks = [];
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > 20000) req.destroy();
        else chunks.push(chunk);
      });
      req.on("end", async () => {
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        } catch {
          body = {};
        }
        if (body.token !== token) {
          res.statusCode = 403;
          res.end("{}");
          return;
        }
        const action = String(req.url || "").replace(/^\//, "");
        res.setHeader("content-type", "application/json; charset=utf-8");
        if (action === "seal") {
          try {
            const payload = await secureText.seal(String(body.text || ""));
            res.end(JSON.stringify({ ok: true, payload }));
          } catch {
            res.end(JSON.stringify({ ok: false }));
          }
          return;
        }
        if (action === "open") {
          try {
            const text = await secureText.open(body.payload);
            res.end(JSON.stringify({ ok: true, text }));
          } catch {
            res.end(JSON.stringify({ ok: false }));
          }
          return;
        }
        if (action === "browse") {
          const url = String(body.url || "");
          if (!/^https:\/\/accounts\.google\.com\//.test(url)) {
            res.statusCode = 400;
            res.end(JSON.stringify({ ok: false }));
            return;
          }
          shell.openExternal(url).then(
            () => res.end(JSON.stringify({ ok: true })),
            () => res.end(JSON.stringify({ ok: false })),
          );
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ ok: false }));
      });
    });
    server.on("error", () => resolve(null));
    server.listen(0, "127.0.0.1", () => {
      const info = { port: server.address().port, token };
      try {
        const books = path.join(dataRoot, "books");
        fs.mkdirSync(books, { recursive: true });
        fs.writeFileSync(path.join(books, ".cloud-bridge"), JSON.stringify({ port: info.port, token }));
      } catch {
        /* the books process can still use the environment values */
      }
      resolve(info);
    });
  });
}

/** First start after an update can be slow (antivirus scans the new files, PGlite compiles, the books are prepared).
 * Wait the normal time, then keep waiting while the books service this window started is still running. */
const BOOKS_START_GRACE_MS = 25000;
/** State of the PostgreSQL service (Windows only; any other case reads as "absent" so the old wait time stays). Never throws. */
function readPgServiceState(mod) {
  if (process.platform !== "win32") return Promise.resolve("absent");
  return new Promise((resolve) => {
    try {
      execFile("sc.exe", ["query", mod.SERVICE_NAME], { windowsHide: true, timeout: 5000 }, (err, stdout, stderr) => {
        resolve(mod.parseScQuery(`${stdout || ""}\n${stderr || ""}\n${err && err.code ? String(err.code) : ""}`));
      });
    } catch {
      resolve("unknown");
    }
  });
}
/** Open item 53: the "Restart database service" button of the start-up message. Windows asks for administrator permission (UAC);
 * the elevated command only stops and starts the fixed service SJMR-PostgreSQL (native-cluster-cli.mjs restart-service).
 * Returns { ok: true } or { ok: false, message } in plain words. Never throws. */
async function restartDatabaseService() {
  if (process.platform !== "win32") return { ok: false, message: "The database service can only be restarted on Windows." };
  try {
    const { elevatedNodeCommand } = await import("./elevate.mjs");
    const command = elevatedNodeCommand(appRoot, "restart-service", { root: dataRoot, install: appRoot });
    return await new Promise((resolve) => {
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { windowsHide: true, timeout: 300000 }, (err) => {
        if (!err) { resolve({ ok: true }); return; }
        appendStartupLog(`[${new Date().toISOString()}] database service restart ended with code ${err.code}`);
        resolve({
          ok: false,
          message: err.code === 20
            ? "The database service could not be restarted. Restart the PC, then open SJMR Accounting again."
            : "Windows permission was not given, or the restart did not finish. Press Restart database service and answer Yes when Windows asks.",
        });
      });
    });
  } catch (err) {
    return { ok: false, message: `The database service could not be restarted (${String((err && err.message) || err).slice(0, 120)}).` };
  }
}

/** Open item 53: the PostgreSQL service starts late after a boot (delayed automatic start), so the books may need minutes.
 * Wait the normal time, then keep waiting while the books service this window started is still running: up to 5 minutes while the
 * database service is starting (or Windows has not started it yet), about 2 minutes when there is no such service. */
async function waitBooksPort(spawned) {
  booksWaitNote = "";
  booksWaitFinal = "";
  booksWaitState = "";
  let port = await waitPort(BOOKS_START_GRACE_MS);
  if (port || !spawned) return port;
  const started = Date.now() - BOOKS_START_GRACE_MS;
  const rules = await import("./native-service-state.mjs");
  while (!port && booksChild && booksChildExit === null) {
    const waitedMs = Date.now() - started;
    const state = await readPgServiceState(rules);
    booksWaitState = state;
    const decision = rules.waitDecision({ state, uptimeSec: os.uptime(), waitedMs });
    booksWaitNote = decision.note;
    if (!decision.keepWaiting) {
      booksWaitFinal = decision.finalMessage || "";
      break;
    }
    appendStartupLog(`[${new Date().toISOString()}] books service still starting (${Math.round(waitedMs / 1000)}s, database service ${state})`);
    port = await waitPort(10000);
  }
  booksWaitNote = "";
  return port;
}

function waitPort(ms) {
  const deadline = Date.now() + ms;
  return new Promise((resolve) => {
    const tick = () => {
      const p = readPort();
      if (p) {
        resolve(p);
        return;
      }
      if (Date.now() >= deadline) {
        resolve("");
        return;
      }
      setTimeout(tick, 200);
    };
    tick();
  });
}

function postShutdown(port) {
  const headers = {};
  try {
    const token = fs.readFileSync(hostTokenFile, "utf8").trim();
    if (token) headers["x-sjmr-host-token"] = token;
  } catch {
    /* an older books folder has no token file yet */
  }
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: Number(port),
        path: "/__desktop/shutdown",
        method: "POST",
        timeout: 8000,
        headers,
      },
      (res) => {
        res.resume();
        res.on("end", resolve);
      },
    );
    req.on("error", resolve);
    req.on("timeout", () => {
      req.destroy();
      resolve();
    });
    req.end();
  });
}

function waitPidExit(pid, ms) {
  const deadline = Date.now() + ms;
  return new Promise((resolve) => {
    const tick = () => {
      if (!pidAlive(pid)) {
        resolve(true);
        return;
      }
      if (Date.now() >= deadline) {
        resolve(false);
        return;
      }
      setTimeout(tick, 200);
    };
    tick();
  });
}

async function stopBooksServer() {
  // Fix 848: a books process that never became ready is ended too (before, it stayed and blocked the next start)
  const pid = booksChild && booksChildExit === null ? booksChild.pid : readPid();
  const port = readPort();
  if (port) await postShutdown(port);
  if (pid) {
    const gone = await waitPidExit(pid, 12000);
    if (!gone && pidAlive(pid)) {
      try {
        process.kill(Number(pid));
      } catch {
        /* ignore */
      }
      await waitPidExit(pid, 2000);
    }
  }
}

function quitAfterBooksSaved({ keepRunning = true } = {}) {
  if (stopping) return;
  stopping = true;
  const done = vpnManager ? vpnManager.vpnShutdown({ keepRunning }) : Promise.resolve();
  const filesDone = filesRuntime ? filesRuntime.close() : Promise.resolve();
  void Promise.race([Promise.all([done, filesDone]), new Promise((resolve) => setTimeout(resolve, 5000))]).finally(() => {
    void stopBooksServer().finally(() => {
      app.quit();
    });
  });
}

// Community edition: the office LAN works (books on the main PC, up to 5 client PCs or phones). There is no built-in VPN, shared
// folder or Windows network setup, so the VPN manager is a stub that is always off and those calls are refused. For access from
// outside the office, install the Tailscale app yourself on the main PC and on each client PC or phone.
const FREE_NETWORK_OFF = "The built-in VPN is part of the paid edition. For access from outside the office, install the Tailscale app on the main PC and on each client PC or phone, then use the main PC's Tailscale address.";
function freeVpnStub() {
  const settings = { vpnEnabled: false, booksEnabled: false, autoConnect: false };
  const known = {
    getSettings: () => ({ ...settings }),
    getStatus: () => ({ state: "off", ip: "", reason: FREE_NETWORK_OFF }),
    onStatus: () => () => undefined,
    vpnShutdown: async () => undefined,
    maybeAutoConnect: async () => undefined,
  };
  return new Proxy(known, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "then") return undefined;
      return async () => ({ ok: false, error: FREE_NETWORK_OFF });
    },
  });
}

async function ensureVpn() {
  if (!vpnManager) vpnManager = freeVpnStub();
  return vpnManager;
}

async function syncFilesServer() {
  return null;
}

async function connectSavedClientVpn() {
  return { ok: false, error: FREE_NETWORK_OFF };
}


async function assertDeveloper(event, pin) {
  const url = event.sender.getURL();
  const vpnClient = isClientLaunch || isVpnForwarderUrl(url, VPN_LOCAL_PORT);
  if (!allowsServerPrivilege({ role: installRole.role, vpnClient })) {
    throw new Error("Developer settings are only on the main PC.");
  }
  if (!mainWindow || event.sender.id !== mainWindow.webContents.id) {
    throw new Error("Not allowed.");
  }
  const port = readPort();
  const token = fs.readFileSync(hostTokenFile, "utf8").trim();
  const response = await fetch(`http://127.0.0.1:${port}/__desktop/hisec-check`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-sjmr-host-token": token },
    body: JSON.stringify({ hiSecPin: String(pin || "") }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Wrong Hi-Sec PIN");
}

async function assertSuperAdminDeveloper(event) {
  const url = event.sender.getURL();
  const vpnClient = isClientLaunch || isVpnForwarderUrl(url, VPN_LOCAL_PORT);
  if (!allowsServerPrivilege({ role: installRole.role, vpnClient })) {
    throw new Error("Developer settings are only on the main PC.");
  }
  if (!mainWindow || event.sender.id !== mainWindow.webContents.id) {
    throw new Error("Not allowed.");
  }
  const { vpnDevActorAllowed } = await import("./lane-permissions.mjs");
  const stored = await readSenderSessions(event);
  const port = readPort();
  const token = fs.readFileSync(hostTokenFile, "utf8").trim();
  const actorRes = await fetch(`http://127.0.0.1:${port}/__desktop/actor`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-sjmr-host-token": token,
      "x-sjmr-superadmin-session": stored.super,
    },
    body: "{}",
  });
  const actorBody = await actorRes.json().catch(() => ({}));
  if (!actorRes.ok || !vpnDevActorAllowed(actorBody.role)) throw new Error("Not allowed.");
}

async function readSenderSessions(event) {
  if (!event?.sender || event.sender.isDestroyed()) return { net: "", super: "" };
  try {
    const raw = await event.sender.executeJavaScript(
      `(() => {
        const read = (store, key) => { try { return store.getItem(key) || ""; } catch (e) { return ""; } };
        return {
          net: read(sessionStorage, "sjmr.net-session") || read(localStorage, "sjmr.net-session"),
          super: read(sessionStorage, "sjmr.superadmin-session"),
        };
      })()`,
      true,
    );
    return { net: String((raw && raw.net) || ""), super: String((raw && raw.super) || "") };
  } catch {
    return { net: "", super: "" };
  }
}

async function actorFrom(sessionId, pin, event) {
  let role = "";
  let pinOk = false;
  let pinError = "";
  let reachable = false;
  let clientVpn = { view: false, edit: false };
  const stored = await readSenderSessions(event);
  const net = String(sessionId || stored.net || "");
  try {
    const port = readPort();
    const token = fs.readFileSync(hostTokenFile, "utf8").trim();
    const response = await fetch(`http://127.0.0.1:${port}/__desktop/actor`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-sjmr-host-token": token,
        "x-sjmr-net-session": net,
        "x-sjmr-superadmin-session": stored.super,
      },
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok) {
      reachable = true;
      role = String(body.role || "");
      const flags = body.clientVpn && typeof body.clientVpn === "object" ? body.clientVpn : {};
      clientVpn = { view: flags.view === true, edit: flags.edit === true };
    }
  } catch {
    role = "";
    reachable = false;
  }
  if (pin && event) {
    try {
      await assertDeveloper(event, pin);
      pinOk = true;
    } catch (err) {
      pinOk = false;
      pinError = err instanceof Error ? err.message : "Not allowed";
    }
  }
  return { role, pinOk, pinError, clientVpn, reachable };
}

function registerVpnIpc() {
  const channels = ["sjmr-vpn-connect-saved", "sjmr-vpn-status", "sjmr-vpn-settings", "sjmr-vpn-save-settings", "sjmr-vpn-dev-config", "sjmr-vpn-save-dev", "sjmr-vpn-test", "sjmr-vpn-clear", "sjmr-vpn-invite", "sjmr-vpn-revoke", "sjmr-vpn-join", "sjmr-vpn-set-enabled", "sjmr-open-files", "sjmr-files-admin", "sjmr-files-share", "sjmr-files-account", "sjmr-files-delete-share", "sjmr-files-delete-account", "sjmr-files-pick-folder", "sjmr-files-audit", "sjmr-smb-status", "sjmr-smb-apply", "sjmr-smb-disable", "sjmr-smb-confirm", "sjmr-smb-cancel", "sjmr-smb-user-save", "sjmr-smb-user-delete", "sjmr-smb-open-folder", "sjmr-smb-open-unc", "sjmr-vpn-add-device", "sjmr-vpn-subnet-routes", "sjmr-vpn-forwarder", "sjmr-winlan", "sjmr-winnet", "sjmr-vpn-check-device", "sjmr-vpn-lock-status", "sjmr-vpn-lock-sign", "sjmr-vpn-lock-add", "sjmr-vpn-lock-autosign", "sjmr-vpn-printer", "sjmr-vpn-local-on", "sjmr-vpn-local-off", "sjmr-vpn-local-settings"];
  for (const channel of channels) {
    ipcMain.handle(channel, async () => (channel === "sjmr-vpn-status" ? { state: "off", ip: "", reason: FREE_NETWORK_OFF } : { ok: false, error: FREE_NETWORK_OFF }));
  }
}


function setupMenu(extra) {
  const fileItems = [
    {
      label: "Shared files",
      click: () => {
        const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
        if (!win) return;
        void win.webContents.executeJavaScript("window.sjmrOffice&&window.sjmrOffice.vpn&&window.sjmrOffice.vpn.openFiles()").catch(() => undefined);
      },
    },
  ];
  if (extra) fileItems.push(...extra);
  fileItems.push({ type: "separator" });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "File",
        submenu: [
          ...fileItems,
          { role: "reload" },
          { type: "separator" },
          { role: "close" },
          {
            label: "Quit",
            accelerator: "CmdOrCtrl+Q",
            click: () => {
              const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
              if (!win) {
                if (!isClientLaunch) quitAfterBooksSaved();
                return;
              }
              askMainClose(win);
            },
          },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]),
  );
}

function paintSplash() {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const p = Math.max(0, Math.min(100, Math.round(Number(splashState.percent) || 0)));
  const label = String(splashState.label || "");
  splashWindow.webContents.executeJavaScript(
    `window.sjmrSplash && window.sjmrSplash(${p}, ${JSON.stringify(label)})`,
  ).catch(() => {});
}

function showSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.show();
    splashWindow.focus();
    return;
  }
  splashWindow = new BrowserWindow({
    width: 480,
    height: 168,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    closable: false,
    frame: false,
    center: true,
    show: true,
    alwaysOnTop: true,
    title: "SJMR Accounting",
    backgroundColor: "#10233f",
    icon: fs.existsSync(iconIco) ? iconIco : undefined,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  splashWindow.setMenuBarVisibility(false);
  splashWindow.webContents.on("did-finish-load", paintSplash);
  void splashWindow.loadFile(path.join(__dirname, "splash.html"));
}

function setSplash(percent, label) {
  splashState = { percent, label: label || splashState.label };
  paintSplash();
}

/** Hide the splash but keep the window: with no window left Electron ends the app before an asynchronous message box can show. */
function hideSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.hide();
}

function closeSplash() {
  const win = splashWindow;
  splashWindow = null;
  if (win && !win.isDestroyed()) win.destroy();
}

function focusRunningWindow() {
  const mainReady = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible();
  const win = mainReady ? mainWindow : splashWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function startMaximizedPath() {
  return path.join(app.getPath("userData"), "window-startup.json");
}

function readStartMaximized() {
  try {
    return JSON.parse(fs.readFileSync(startMaximizedPath(), "utf8"))?.startMaximized !== false;
  } catch {
    return true;
  }
}

ipcMain.handle("sjmr-start-maximized", (event, enabled) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const appWindow = win && (win === mainWindow || [...docWindows.values()].includes(win));
  const sender = event.senderFrame;
  if (!appWindow || !sender || sender !== event.sender.mainFrame || !mainAppOrigin) {
    throw new Error("This setting is available in SJMR Settings.");
  }
  const url = new URL(sender.url);
  if (url.origin !== mainAppOrigin || !/^\/settings\/?$/.test(url.pathname)) {
    throw new Error("This setting is available in SJMR Settings.");
  }
  if (enabled === undefined) return readStartMaximized();
  if (typeof enabled !== "boolean") throw new Error("Choose On or Off.");
  const file = startMaximizedPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".tmp", JSON.stringify({ startMaximized: enabled }));
  fs.renameSync(file + ".tmp", file);
  return enabled;
});

function ensureWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    title: isClientLaunch ? "SJMR Accounting — Office PC" : "SJMR Accounting",
    icon: fs.existsSync(iconIco) ? iconIco : undefined,
    backgroundColor: "#f6f1e7",
    autoHideMenuBar: true,
    show: false,
    webPreferences: appWebPreferences("main"),
  });
  setupMenu(
    isClientLaunch
      ? [{ label: "Change server address", click: () => showClientSetup() }]
      : null,
  );
  mainWindow.once("ready-to-show", () => {
    setSplash(100, "Ready");
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (readStartMaximized()) mainWindow.maximize();
      mainWindow.show();
      mainWindow.focus();
    }
    closeSplash();
  });
  attachWebGuards(mainWindow, "main");
  mainWindow.on("restore", restoreMinimizedWithMain);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  return mainWindow;
}

function showClientSetup(message) {
  const win = ensureWindow();
  const note = String(message || "");
  const file = path.join(__dirname, "client-setup.html");
  if (note === "off") {
    void win.loadFile(file, { query: { off: "1" } });
    return;
  }
  if (note) {
    win.webContents.once("did-finish-load", () => {
      const script = `(() => { const el = document.getElementById("err"); if (el) el.textContent = ${JSON.stringify(note)}; })()`;
      void win.webContents.executeJavaScript(script).catch(() => {});
    });
  }
  void win.loadFile(file);
}

function officeUrl(raw) {
  const next = String(raw || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+$/i.test(next)) return "";
  try {
    const parsed = new URL(next);
    if (parsed.username || parsed.password) return "";
    if (parsed.pathname !== "/" && parsed.pathname !== "") return "";
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (!parsed.hostname) return "";
    const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return "";
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
  } catch {
    return "";
  }
}

async function probeSjmrServer(raw) {
  const url = officeUrl(raw);
  if (!url) {
    return { ok: false, url: "", error: "Enter the server address and port, for example http://127.0.0.1:18765." };
  }
  const body = await getJson(`${url}/sjmr-desktop.json`, 4000);
  const alt = body;
  if (!alt || alt.installed !== true || !/sjmr/i.test(String(alt.name || "SJMR Accounting"))) {
    return { ok: false, url, error: "That address did not answer as SJMR Accounting. Check the IP and the port. This PC will not start its own books." };
  }
  return { ok: true, url, error: "" };
}

async function openClientServer(url, opts = {}) {
  const probe = await probeSjmrServer(url);
  if (!probe.ok) {
    showClientSetup(probe.error);
    return;
  }
  const win = ensureWindow();
  // Fix 321: keep the sign-in across a restart; clear it only for a newly chosen or changed main PC.
  const userDir = app.getPath("userData");
  if (shouldClearClientStorage(readLastClientUrl(userDir), probe.url, opts.fresh === true)) {
    try {
      await win.webContents.session.clearStorageData({
        storages: ["cookies", "localstorage", "sessionstorage"],
      });
    } catch {
      /* ignore */
    }
  }
  writeLastClientUrl(userDir, probe.url);
  mainAppOrigin = new URL(probe.url).origin;
  void win.loadURL(`${probe.url}/login`);
}

ipcMain.handle("sjmr-office-setup", async () => {
  showClientSetup();
  return { ok: true };
});
ipcMain.handle("sjmr-office-test", async (_e, url) => probeSjmrServer(url));
ipcMain.handle("sjmr-host-pdf-token", async (event) => {
  const vpnClient = isClientLaunch || isVpnForwarderUrl(event.sender.getURL(), VPN_LOCAL_PORT);
  if (!allowsServerPrivilege({ role: installRole.role, vpnClient })) return "";
  try {
    return fs.readFileSync(hostTokenFile, "utf8").trim();
  } catch {
    return "";
  }
});
// ---- Fix 307: run this PC as a client and back (the books folder is never touched) ----
function installedRole() {
  return parseRoleManifest(readRoleFile(appRoot)).role || "server";
}

async function modeStatusNow() {
  const cm = await import("./client-mode.mjs");
  const serverFiles = fs.existsSync(runJs) && fs.existsSync(nodeExe);
  let switchOn = false;
  if (!isClientLaunch) {
    try { switchOn = cm.readClientModeSwitchOn(dataRoot); } catch { switchOn = false; }
  }
  return cm.modeStatus({
    isClient: isClientLaunch,
    role: installedRole(),
    switchOn,
    serverFiles,
    modeFile: cm.readModeFile(serverUserData),
  });
}

/** An administrator with the Hi-Sec PIN, or the Developer. Anyone else is refused. */
async function assertModeActor(event, pin) {
  try {
    await assertSuperAdminDeveloper(event);
    return "SuperAdmin";
  } catch {
    const actor = await actorFrom("", pin, event);
    if (actor.role === "ADMIN" && actor.pinOk) return "Administrator";
    if (actor.role === "ADMIN") throw new Error(actor.pinError || "Enter the Hi-Sec PIN.");
    throw new Error("Only an administrator can switch this PC to client mode.");
  }
}

function relaunchAndQuit() {
  try { app.relaunch(); } catch { /* the person opens SJMR Accounting again */ }
  quitAfterBooksSaved({ keepRunning: false });
}

ipcMain.handle("sjmr-mode-status", async () => modeStatusNow());

ipcMain.handle("sjmr-mode-switch-set", async (event, on) => {
  await assertSuperAdminDeveloper(event);
  const cm = await import("./client-mode.mjs");
  cm.writeClientModeSwitch(dataRoot, on === true, "Developer");
  return modeStatusNow();
});

ipcMain.handle("sjmr-mode-switch", async (event, input) => {
  const body = input && typeof input === "object" ? input : {};
  const cm = await import("./client-mode.mjs");
  const status = await modeStatusNow();
  if (body.to === "server") {
    if (!status.canSwitchToServer) return { ok: false, error: status.reason || "This PC cannot become the main PC." };
    const asked = await dialog.showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
      type: "question",
      buttons: ["Make this PC the main PC", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: "SJMR Accounting",
      message: "Run this PC as the main PC again?",
      detail: "This PC's own books are opened as they were when you switched to client mode. Entries made on the other main PC are not in them. Other PCs that now use the other main PC keep using it.",
    });
    if (asked.response !== 0) return { ok: false, error: "Cancelled. Nothing was changed." };
    if (!cm.removeModeFile(serverUserData)) return { ok: false, error: "Could not change the mode. Nothing was changed." };
    setTimeout(relaunchAndQuit, 300);
    return { ok: true, restarting: true };
  }
  // to client: administrator + PIN, switch on, a different PC that answers, then a safety copy
  const address = officeUrl(body.url);
  const own = cm.ownHostNames();
  let probe = null;
  if (address && !cm.pointsToThisPc(address, own)) probe = await probeSjmrServer(address);
  const refusal = cm.switchRefusal({ status, address, probe, ownNames: own });
  if (refusal) return { ok: false, error: refusal };
  try {
    await assertModeActor(event, typeof body.hiSecPin === "string" ? body.hiSecPin : "");
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Not allowed." };
  }
  try {
    const copy = await booksHost("/__desktop/protection", { method: "POST", body: { action: "copy-now" } });
    if (!copy || !copy.copy || copy.copy.ok !== true) {
      const why = copy && copy.copy && copy.copy.busy ? "The books are busy (a save, backup or move is running). Try again in a minute." : (copy && copy.copy && copy.copy.error) || (copy && copy.error) || "The safety copy was not made.";
      return { ok: false, error: `${why} Nothing was changed.` };
    }
  } catch (err) {
    return { ok: false, error: `${err instanceof Error ? err.message : "The safety copy was not made."} Nothing was changed.` };
  }
  try {
    const officeData = path.join(app.getPath("appData"), "SJMRAccountingOffice");
    fs.mkdirSync(officeData, { recursive: true });
    fs.writeFileSync(path.join(officeData, "office-client.json"), JSON.stringify({ mode: "client", url: probe.url }, null, 2));
    cm.writeModeFile(serverUserData, { url: probe.url, by: "administrator" });
  } catch {
    cm.removeModeFile(serverUserData);
    return { ok: false, error: "Could not save the client settings. Nothing was changed." };
  }
  setTimeout(relaunchAndQuit, 300);
  return { ok: true, restarting: true };
});

ipcMain.handle("sjmr-office-save", async (_e, url) => {
  const probe = await probeSjmrServer(url);
  if (!probe.ok) throw new Error(probe.error || "That address is not SJMR Accounting.");
  writeClientCfg({ mode: "client", url: probe.url });
  await openClientServer(probe.url, { fresh: true });
  return { ok: true };
});

/**
 * Electron 36 removed `isDefault` from the printer list, so Windows is asked for its default printer.
 * Same call that print-pages.ps1 uses when no printer is named. Empty text = could not find out.
 */
function systemDefaultPrinter() {
  if (process.platform !== "win32") return Promise.resolve("");
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    let timer = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    let child;
    try {
      child = spawn(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Printing.PrinterSettings).PrinterName"],
        { windowsHide: true },
      );
    } catch {
      finish("");
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      finish("");
    }, 10000);
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
    });
    child.on("error", () => finish(""));
    child.on("close", () => finish(String(out).split(/\r?\n/)[0].trim()));
  });
}

ipcMain.handle("sjmr-list-printers", async (e) => {
  try {
    const list = await e.sender.getPrintersAsync();
    const printers = (list || []).map((p) => ({
      name: String(p.name || p.displayName || "").trim(),
    })).filter((p) => p.name);
    const standard = await systemDefaultPrinter();
    return { ok: true, printers: printers.map((p) => ({ ...p, isDefault: Boolean(standard) && p.name === standard })) };
  } catch {
    return { ok: false, printers: [] };
  }
});

function chequePrintScript() {
  const file = path.join(appRoot, "print-cheque.ps1");
  return fs.existsSync(file) ? file : "";
}

function runChequeGdiPrint(opts) {
  const script = chequePrintScript();
  if (!script) return Promise.resolve({ ok: false, error: "Cheque printer helper is missing" });
  if (process.platform !== "win32") {
    return Promise.resolve({ ok: false, error: "Direct cheque print runs on the Windows books PC. Use Save PDF." });
  }
  const printerName = String(opts.printerName || "").trim();
  const widthMm = Number(opts.widthMm);
  const heightMm = Number(opts.heightMm);
  const imagePath = String(opts.imagePath || "");
  const paperSource = String(opts.paperSource || "").trim();
  return new Promise((resolve) => {
    const child = spawn(
      "powershell",
      [
        "-NoProfile",
        "-STA",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
        "-PrinterName",
        printerName,
        "-WidthMm",
        String(widthMm),
        "-HeightMm",
        String(heightMm),
        "-ImagePath",
        imagePath,
        "-PaperSource",
        paperSource,
      ],
      { windowsHide: true },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => {
      out += c.toString();
    });
    child.stderr.on("data", (c) => {
      err += c.toString();
    });
    const t = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      resolve({ ok: false, error: "Printer did not respond" });
    }, 60000);
    child.on("exit", (code) => {
      clearTimeout(t);
      if (code === 0) resolve({ ok: true, printer: printerName, widthMm, heightMm, detail: out.trim() });
      else resolve({ ok: false, error: (err || out || "Print failed").trim().slice(0, 400) });
    });
    child.on("error", (e) => {
      clearTimeout(t);
      resolve({ ok: false, error: e instanceof Error ? e.message : "Could not start Windows print" });
    });
  });
}

ipcMain.handle("sjmr-print-cheque", async (e, opts) => {
  const w = Number(opts && opts.widthMm);
  const h = Number(opts && opts.heightMm);
  if (!(w >= 40) || !(h >= 30)) return { ok: false, error: "Cheque paper size is missing" };
  const html = String((opts && opts.html) || "");
  if (!html.trim()) return { ok: false, error: "Cheque leaf had no print content. Print cancelled." };
  const paperSource = String((opts && opts.paperSource) || "").trim();
  // Do not use Chromium print preview: picking a physical printer remaps the
  // job to A4. Capture the cheque leaf and send a custom Windows paper size
  // (RawKind 256) at 100%. width/height are the feed-adjusted job
  // (portrait = short × long, e.g. 100 × 267 mm).

  const tmp = path.join(os.tmpdir(), `sjmr-cheque-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  const png = tmp.replace(/\.html$/i, ".png");
  fs.writeFileSync(tmp, html, "utf8");
  const scale = 300 / 96;
  const cssW = Math.max(40, Math.round((w / 25.4) * 96));
  const cssH = Math.max(30, Math.round((h / 25.4) * 96));
  const pxW = Math.max(640, Math.round(cssW * scale));
  const pxH = Math.max(280, Math.round(cssH * scale));
  const printWin = new BrowserWindow({
    show: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: "#ffffff",
    width: pxW,
    height: pxH,
    useContentSize: true,
    x: -Math.max(2000, pxW + 80),
    y: 0,
    webPreferences: {
      // The cheque page is only text and styles. It runs in Chromium's sandbox, in its own
      // in-memory session, and may not load anything except its own temp file.
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      partition: `sjmr-cheque-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    },
  });
  try {
    const sameFile = (a, b) => {
      try {
        return decodeURIComponent(String(a)).toLowerCase() === decodeURIComponent(String(b)).toLowerCase();
      } catch {
        return false;
      }
    };
    const allowedUrl = require("url").pathToFileURL(tmp).href;
    printWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    printWin.webContents.on("will-navigate", (ev) => ev.preventDefault());
    printWin.webContents.session.webRequest.onBeforeRequest((details, done) => {
      const u = String(details.url || "");
      done({ cancel: !(sameFile(u, allowedUrl) || /^data:/i.test(u)) });
    });
    await printWin.loadFile(tmp);
    try {
      await printWin.webContents.executeJavaScript(`document.documentElement.style.zoom = "${scale}"`);
    } catch {
      /* zoom is best-effort for 300 dpi capture */
    }
    try {
      printWin.setOpacity(0);
      printWin.showInactive();
    } catch {
      /* show is best-effort so Chromium paints before capture */
    }
    try {
      printWin.setContentSize(pxW, pxH);
    } catch {
      /* ignore */
    }
    let ink = "";
    try {
      ink = await printWin.webContents.executeJavaScript(`
        new Promise((resolve) => {
          const read = () => {
            const el = document.querySelector(".cheque-leaf");
            resolve(el ? String(el.innerText || "").replace(/\\s+/g, " ").trim() : "");
          };
          const waitFonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
          waitFonts.then(() => requestAnimationFrame(() => requestAnimationFrame(read))).catch(read);
        })
      `);
    } catch {
      ink = "";
    }
    if (!String(ink || "").trim()) {
      return { ok: false, error: "Cheque leaf had no print content. Print cancelled." };
    }
    let printerName = String((opts && opts.printerName) || "").trim();
    if (!printerName) {
      try {
        const printers = await printWin.webContents.getPrintersAsync();
        const names = (printers || []).map((p) => String(p.name || p.displayName || "").trim()).filter(Boolean);
        const standard = await systemDefaultPrinter();
        // Never guess: a cheque goes to the Windows default printer, or to the only printer there is.
        printerName = names.includes(standard) ? standard : names.length === 1 ? names[0] : "";
      } catch {
        printerName = "";
      }
    }
    if (!printerName) return { ok: false, error: "No printer is chosen and Windows has no default printer. Choose a printer and print again." };
    const image = await printWin.webContents.capturePage({ x: 0, y: 0, width: pxW, height: pxH });
    const buf = image.toPNG();
    if (!buf || buf.length < 800) return { ok: false, error: "Cheque leaf had no print content. Print cancelled." };
    fs.writeFileSync(png, buf);
    return await runChequeGdiPrint({ printerName, widthMm: w, heightMm: h, imagePath: png, paperSource });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not open the cheque for print" };
  } finally {
    try {
      if (!printWin.isDestroyed()) printWin.destroy();
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(png);
    } catch {
      /* ignore */
    }
  }
});

ipcMain.handle("sjmr-open-window", async (event, payload) => {
  const appPath = safeAppPath(payload && payload.path);
  const key = safeWindowKey(payload && payload.key);
  if (!appPath || !key) throw new Error("This transaction is not available.");
  let sender;
  try {
    sender = new URL(event.sender.getURL());
  } catch {
    throw new Error("This transaction is not available.");
  }
  const loopback = sender.hostname === "127.0.0.1" || sender.hostname === "localhost";
  if (sender.protocol !== "http:" && sender.protocol !== "https:") {
    throw new Error("This transaction is not available.");
  }
  if (!loopback && !isClientLaunch) {
    throw new Error("This transaction is not available in the current company.");
  }
  const url = `${sender.origin}${appPath}`;
  // Strip ASCII controls so a window title cannot smuggle a newline or null.
  // eslint-disable-next-line no-control-regex
  const title = String((payload && payload.title) || "SJMR Accounting").replace(/[\u0000-\u001f]/g, "").slice(0, 120);
  let win = docWindows.get(key);
  if (win && !win.isDestroyed()) {
    const current = win.webContents.getURL();
    if (current !== url) void win.loadURL(url);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return { ok: true, reused: true };
  }
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    title: title || "SJMR Accounting",
    icon: fs.existsSync(iconIco) ? iconIco : undefined,
    backgroundColor: "#f6f1e7",
    autoHideMenuBar: true,
    show: false,
    webPreferences: appWebPreferences("child"),
  });
  docWindows.set(key, win);
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) {
      win.show();
      win.focus();
    }
  });
  attachWebGuards(win, "child");
  win.on("closed", () => {
    if (docWindows.get(key) === win) docWindows.delete(key);
  });
  void win.loadURL(url);
  return { ok: true };
});

function createWindow(port) {
  ensureWindow();
  mainAppOrigin = new URL(`http://127.0.0.1:${port}`).origin;
  void mainWindow.loadURL(`${mainAppOrigin}/`);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    focusRunningWindow();
  });
  app.whenReady().then(async () => {
    showSplash();
    if (dataFolderError && !isClientLaunch) {
      closeSplash();
      dialog.showErrorBox(
        "SJMR Accounting",
        "Your data folder is not available:\n" + (dataFolderError.dataDir || "") + "\n\nConnect that drive or restore the folder, then open SJMR Accounting again. Books were not opened.",
      );
      app.quit();
      return;
    }
    if (installRole.role == null) {
      closeSplash();
      dialog.showErrorBox(
        "SJMR Accounting",
        installRole.error || "This installation could not be identified. Books were not started.",
      );
      app.quit();
      return;
    }
    powerMonitor.on("resume", restartPushStream);
    // Fix 295: a client PC that was asleep (or changed Wi-Fi) checks its VPN a few seconds after waking and connects the saved VPN again when it is not connected.
    let clientResumeTimer = null;
    powerMonitor.on("resume", () => {
      if (!isClientLaunch) return;
      const cfg = readClientCfg();
      if (!cfg || cfg.mode !== "vpn") return;
      if (clientResumeTimer) clearTimeout(clientResumeTimer);
      clientResumeTimer = setTimeout(async () => {
        clientResumeTimer = null;
        try {
          const vpn = await ensureVpn();
          if (vpn.getStatus().state === "connected") return;
          await connectSavedClientVpn();
        } catch { /* the next resume or the VPN screen tries again */ }
      }, 8000);
    });
    if (isClientLaunch) {
      setSplash(40, "Opening the office window");
      registerVpnIpc();
      const cfg = readClientCfg();
      if (cfg && cfg.mode === "vpn") {
        const vpn = await ensureVpn();
        const { clientVpnStartup } = await import("./lane-permissions.mjs");
        const mode = clientVpnStartup(vpn.getSettings());
        if (mode === "disabled") { showClientSetup("VPN: Off — ask your administrator"); return; }
        if (mode === "manual") { showClientSetup("Auto-connect is off. Choose Connect saved VPN to connect for this session."); return; }
        const result = await connectSavedClientVpn();
        if (!result.ok) showClientSetup(result.error);
        return;
      }
      if (cfg && cfg.url) await openClientServer(cfg.url);
      else showClientSetup();
      return;
    }
    let spawned = false;
    setSplash(18, "Checking this PC");
    beginProgramFileCheck();
    const bridge = await startCloudBridge();
    setSplash(36, "Starting the books");
    let logOffsetAtStart = 0;
    try { logOffsetAtStart = fs.statSync(startupLogPath).size; } catch { /* no log yet */ }
    if (!(readPort() && serverAlive())) {
      spawned = await startServer(bridge);
    }
    if (spawned === "blocked") {
      closeSplash();
      app.quit();
      return;
    }
    const openedAt = Date.now();
    // Fix 244: the bar follows what the books server reports in books-startup.log (this start only), not only the clock.
    const splashProgress = await import("./splash-progress.mjs");
    const creep = setInterval(() => {
      let text = "";
      try {
        const fd = fs.openSync(startupLogPath, "r");
        try {
          const size = fs.fstatSync(fd).size;
          const from = Math.min(Math.max(0, logOffsetAtStart), size);
          const len = Math.min(size - from, 262144);
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, size - len);
          text = buf.toString("utf8");
        } finally { fs.closeSync(fd); }
      } catch { /* no log yet: the clock alone moves the bar */ }
      const stage = splashProgress.splashStage({
        elapsedMs: Date.now() - openedAt,
        progress: splashProgress.parseStartupProgress(text),
        prev: Number(splashState.percent) || 0,
      });
      setSplash(stage.percent, booksWaitNote || stage.label);
    }, 400);
    let port = await waitBooksPort(spawned === true);
    if (!port) port = await probeExistingPort();
    if (!port && spawned && (await booksMissingChoice())) {
      setSplash(40, "Preparing the books");
      spawned = await startServer(bridge);
      port = await waitBooksPort(spawned === true);
    }
    clearInterval(creep);
    // Open item 53: when the books did not open and the database service exists, the message offers "Restart database service".
    let restartTries = 0;
    while (!port) {
      hideSplash(); // hidden, not destroyed: with no window left the app ends (window-all-closed) before the message box below could show
      const startText = startupLogSince(spawned ? logOffsetAtStart : 0);
      const tail = splashProgress.usefulLogTail(startText);
      const failure = spawned ? splashProgress.parseStartFailure(startText) : null; // Fix 848: the real reason, said first
      const head = (failure && failure.code !== "NATIVE_UNAVAILABLE" ? `Your books could not be opened.\n\n${failure.message}\n\nYour books were not changed or deleted. Send this message to the developer.` : "") || booksWaitFinal || "The books could not start. If SJMR Accounting is already open, use that window. Otherwise run SJMR-Accounting-Setup.exe again.";
      const detail = tail ? `Details were saved in books-startup.log:\n${tail}` : "Details were saved in books-startup.log in the program folder.";
      if (!booksWaitState && process.platform === "win32") {
        try { booksWaitState = await readPgServiceState(await import("./native-service-state.mjs")); } catch { /* the plain message stays */ }
      }
      const serviceProblem = !failure || failure.code === "NATIVE_UNAVAILABLE";
      const canRestart = process.platform === "win32" && serviceProblem && restartTries < 3 && booksWaitState !== "" && booksWaitState !== "absent" && booksWaitState !== "unknown";
      if (!canRestart && restartTries >= 3) {
        closeSplash();
        dialog.showErrorBox("SJMR Accounting", `${head}\n\n${detail}`);
        break;
      }
      const answer = await dialog.showMessageBox({
        type: "error",
        title: "SJMR Accounting",
        message: head,
        detail: `${booksWaitState && booksWaitState !== "absent" ? `Database service: ${booksWaitState.replace(/_/g, " ")}.\n\n` : ""}${detail}`,
        // Fix 848: "Try again" also ends a stuck books process of an earlier start
        buttons: [canRestart ? "Restart database service" : "Try again", "Close"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (answer.response !== 0) break;
      restartTries += 1;
      showSplash();
      setSplash(30, canRestart ? "Restarting the database service (Windows asks for permission)" : "Closing the stuck part");
      const restarted = canRestart ? await restartDatabaseService() : { ok: true };
      // the lock is held = the process named in server.pid is a books process, never another program with a reused number
      if (spawned || (await instanceLockHeld())) await stopBooksServer();
      try { logOffsetAtStart = fs.statSync(startupLogPath).size; } catch { /* no log */ }
      if (!restarted.ok) {
        booksWaitFinal = restarted.message;
        continue;
      }
      setSplash(40, "Starting the books");
      spawned = await startServer(bridge);
      if (spawned === "blocked") break;
      const again = setInterval(() => setSplash(Number(splashState.percent) || 40, booksWaitNote || "Starting the books"), 500);
      try { port = await waitBooksPort(spawned === true); } finally { clearInterval(again); }
    }
    clearInterval(creep);
    if (!port) {
      closeSplash();
      if (spawned) await stopBooksServer();
      app.quit();
      return;
    }
    createWindow(port);
    setSplash(94, "Opening the window");
    registerVpnIpc();
    registerLicenseIpc();
    void clearLanRestartFlag();
    void refreshLicenseIfDue({ onOpen: true }).catch(() => undefined);
    const licenseRefreshTimer = setInterval(() => {
      void refreshLicenseIfDue().catch(() => undefined);
    }, 15 * 60 * 1000);
    if (typeof licenseRefreshTimer.unref === "function") licenseRefreshTimer.unref();
    try { startPushWatch.wasOnline = electronNet.isOnline(); } catch { startPushWatch.wasOnline = true; }
    startPushWatch();
  });
  app.on("window-all-closed", () => {
    if (isClientLaunch) {
      const done = vpnManager ? vpnManager.vpnShutdown() : Promise.resolve();
      void Promise.race([done, new Promise((resolve) => setTimeout(resolve, 5000))]).finally(() => app.quit());
      return;
    }
    quitAfterBooksSaved();
  });
  app.on("before-quit", (e) => {
    if (stopping || quitApproved) return;
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    if (!win) {
      if (isClientLaunch) return;
      quitApproved = true;
      quitAfterBooksSaved();
      return;
    }
    e.preventDefault();
    askMainClose(win);
  });
}
