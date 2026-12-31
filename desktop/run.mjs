import { cohDesktopFeatureOn } from "./coh-access.mjs";
import { cohKeepCopies, cohWriteIntoOpen, normalizeCohLayout, normalizeCohOptions } from "./coh-layout.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyGuardAction, protectionApi, startProtectionLoops, handleBooksRequest, initBooks, lanInfo, pushNetLog, closeBooks, booksBusy, networkSessionLive, hiSecPinMatches, readLanSettings, ensureLanTimeZone, detectedTimeZone, booksQuery, handleBooksSyncRoute, startWafeqSupplierReceipt, currentBooksCompanyId, userQuietMs } from "./books-server.mjs";
import { handleRemoteRequest } from "./remote-access-manager.mjs";
import { handleTailscaleRequest } from "./tailscale-access.mjs";
import { hostMayConfigure } from "./remote-access-validation.mjs";
import { readRoleFile, resolveInstallRole } from "./install-role.cjs";
import { handleBrandingHttp } from "./branding-store.mjs";
import { superAdminSessionProof } from "./superadmin-security-store.mjs";
import { acquireInstanceLock, AlreadyRunningError, findExistingBooksPort, startPorts } from "./instance-lock.mjs";
import { createCloudBackup } from "./cloud-backup.mjs";
import { createFeedbackSender } from "./feedback-send.mjs";
import { createPintlintChecker } from "./pintlint-check.mjs";
import { appendErrorLog, errorLogAttachment, readErrorLogTail, rotateErrorLog } from "./error-log.mjs";
import { openLicense } from "./license-core.mjs";
import { clientAddress, requestIsLoopback, viaVpnProxy } from "./vpn-proxy.mjs";
import { buildAuthorizer, handleBackupRoute, handleCloudRoute, handleFolderCheckRoute, handleFeedbackRoute, handlePintlintRoute, handleUpdateRoute, handleProtectionRoute, hostRefusal, rejectIfUnsafe, staffRowFromBooks, thisPcNames } from "./server-gate.mjs";
import { createRemotePrint, guardDesktopRequest, printActorName, whatsAppActionAllowed, whatsAppUserSwitchAllowed, whatsAppPdfAllowed, messageCenterAllowed, cohAppendPathAllowed, testPrintLine, htmlToPagePngs, htmlFileToPdf, warmPdfBrowser, preparePdfLibrary, slowPdfLine, PRINT_BROWSER_ARGS, cleanPrintError, DEVICE_SCALE } from "./print-office.mjs";
import { lanBindAddress } from "./lan-bind.mjs";
import { decidePdfDelivery, defaultOpenCommand, downloadsDirFromReg, downloadsFolder, downloadsOpenCommand, openFolderCommand, uniqueDownloadFile, hostTokenMatches, pdfSaveFolder, safePdfFileName, safePdfModule, shutdownAllowed } from "./pdf-delivery.mjs";
import { resolveWhatsAppInvoiceAttachment, saveWhatsAppInvoiceAttachment } from "./pdf-delivery.mjs";
import { createUpdater, readBuildInfo, updateIdentity } from "./update-client.mjs";
import dataRootModule from "./data-root.cjs";
import { readUpdatePopupOn } from "./net-cmd.mjs";
import { writeMissingNotice } from "./books-protection.mjs";
import { enableCompression, gzippedStatic, sendGzippedStatic } from "./http-compress.mjs";
import { handleSpeedRoute } from "./speed-test.mjs";
import { handleInstallCountRoute, startInstallCount } from "./install-count.mjs";
import { handleFreeRegisterRoute } from "./free-register.mjs";

// A failure in one request (for example a database tool exiting early) must never stop the books service: log it to books-startup.log.
// The same failures also go to sjmr-errors.log in the data folder (sent with feedback). The folder is known a few lines below.
let errorLogRoot = "";
const recordError = (source, err, extra = "") => appendErrorLog(errorLogRoot, source, err?.message || String(err), `${extra}${err?.stack || ""}`);
process.on("uncaughtException", (err) => { console.error(`[${new Date().toISOString()}] uncaught exception:`, err?.stack || err); recordError("uncaught exception", err); });
process.on("unhandledRejection", (err) => { console.error(`[${new Date().toISOString()}] unhandled rejection:`, err?.stack || err); recordError("unhandled rejection", err); });


const root = path.dirname(fileURLToPath(import.meta.url));
/** Books, backups, PDFs, security and logs. Same as root unless setup chose another data folder. */
let dataRoot = root;
try {
  dataRoot = dataRootModule.resolveDataRoot(root);
} catch (err) {
  if (err && err.code === "SJMR_DATA_FOLDER") {
    console.error("Your data folder is not available:\n" + (err.dataDir || "") + "\n\nConnect that drive or restore the folder, then open SJMR Accounting again. Books were not opened.");
    process.exit(3);
  }
  throw err;
}
errorLogRoot = dataRoot;
// Window errors that the program already keeps for the developer (masters.logDeveloperError) are written to the file too.
globalThis.__sjmrErrorLog = (source, message, detail) => appendErrorLog(errorLogRoot, source, message, detail);
const remotePrint = createRemotePrint(dataRoot);
process.env.SJMR_ROOT = root;
const installDecision = resolveInstallRole({ manifestText: readRoleFile(root), argv: process.argv });
const installRoleName = installDecision.role === "client" ? "client" : installDecision.role === "server" ? "server" : "unknown";
const remoteStateDir = path.join(os.homedir(), "SJMR-Accounting-Remote");
function ensureHostOpenToken() {
  const fromEnv = String(process.env.SJMR_HOST_OPEN_TOKEN || "").trim();
  const file = path.join(root, "host-open.token");
  if (fromEnv) {
    try {
      const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "";
      if (current !== fromEnv) fs.writeFileSync(file, fromEnv, { mode: 0o600 });
    } catch {
      /* the environment value still authorises this process */
    }
    return fromEnv;
  }
  try {
    const current = fs.readFileSync(file, "utf8").trim();
    if (current) return current;
  } catch {
    /* first start writes a token */
  }
  const created = crypto.randomBytes(24).toString("hex");
  try {
    fs.writeFileSync(file, created, { mode: 0o600 });
  } catch {
    /* shutdown from outside this process stays refused */
  }
  return created;
}
const hostOpenToken = ensureHostOpenToken();
process.env.SJMR_HOST_OPEN_TOKEN = hostOpenToken;
function requestHostTrusted(req) {
  const presented = req.headers["x-sjmr-host-token"];
  const value = Array.isArray(presented) ? presented[0] : presented;
  return hostTokenMatches(hostOpenToken, value);
}
/** This PC's signed licence identity, for Google Drive sign-in through the licence server. Trial and unsigned files give none. */
function cloudLicenceIdentity() {
  const dir = String(process.env.SJMR_LICENSE_DIR || "").trim();
  if (!dir) return null;
  const keysFile = String(process.env.SJMR_LICENSE_KEYS_FILE || "").trim();
  const store = openLicense(dir, keysFile ? { keysFile } : {});
  const token = store.read()?.token;
  const payload = token?.payload;
  if (!payload || payload.licenseId == null || payload.licenseId === "" || !payload.installId) return null;
  if (!store.verify(token)) return null;
  return { installId: String(payload.installId), licenseId: String(payload.licenseId) };
}
/** Update-only identity: a trial does not gain Google Drive or other paid-seat permissions. */
function programUpdateIdentity() {
  const dir = String(process.env.SJMR_LICENSE_DIR || "").trim();
  if (!dir) return null;
  const keysFile = String(process.env.SJMR_LICENSE_KEYS_FILE || "").trim();
  return updateIdentity(openLicense(dir, keysFile ? { keysFile } : {}));
}
/** True unless the signed licence has a module list (written by a Worker that knows the module) that leaves Google Drive backup out. */
function cloudLicenceAllows() {
  try {
    const dir = String(process.env.SJMR_LICENSE_DIR || "").trim();
    if (!dir) return true;
    const keysFile = String(process.env.SJMR_LICENSE_KEYS_FILE || "").trim();
    const store = openLicense(dir, keysFile ? { keysFile } : {});
    const token = store.read()?.token;
    if (store.moduleOff().includes("cloudBackup")) return false; // switched off from the licence admin
    const modules = token?.payload?.modules;
    if (!token || !Array.isArray(modules) || !store.verify(token)) return true;
    if (!modules.includes("licenceV2")) return true; // issued before this module existed
    return modules.includes("cloudBackup");
  } catch {
    return true;
  }
}
const cloud = createCloudBackup(dataRoot, root, {
  api: process.env.SJMR_LICENSE_API || "",
  licence: cloudLicenceIdentity,
});
const sendFeedback = createFeedbackSender({
  api: process.env.SJMR_LICENSE_API || "",
  licence: cloudLicenceIdentity,
  errorLog: (context) => errorLogAttachment({ dataRoot, context }),
  // Sent: the file is renamed (sjmr-errors-sent-<time>.log) and a new one starts.
  onErrorLogSent: (att) => rotateErrorLog(dataRoot, { sizeAtRead: att.sizeAtRead }),
});
const pintlintChecker = createPintlintChecker({
  api: process.env.SJMR_LICENSE_API || "",
  licence: cloudLicenceIdentity,
});
const updater = createUpdater({
  api: process.env.SJMR_LICENSE_API || "",
  licence: programUpdateIdentity,
  dir: path.join(dataRoot, "updates"),
  current: () => readBuildInfo(root),
});
const staticDir = path.join(root, "static");
function readLanConfig() {
  return readLanSettings();
}
function lanEnabled() {
  return readLanConfig().enabled === true;
}
function magicPrintHosts() {
  const names = [os.hostname()];
  try {
    const file = String(process.env.SJMR_VPN_CONFIG || "");
    if (!file) return names;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const tailnet = String(raw.tailnet || "").trim().replace(/^https?:\/\//, "").split("/")[0];
    if (tailnet && tailnet !== "-") names.push(`${os.hostname()}.${tailnet}.ts.net`);
  } catch {
    /* no configured name */
  }
  return names;
}

function clientIp(req) {
  return clientAddress(req, process.env.SJMR_VPN_PROXY_SECRET || "");
}
function isLoopback(req) {
  return requestIsLoopback(req, process.env.SJMR_VPN_PROXY_SECRET || "");
}
function presentedSession(req) {
  const header = req.headers["x-sjmr-net-session"];
  return String(Array.isArray(header) ? header[0] : header || "");
}
function hostActor(req) {
  const header = req.headers["x-sjmr-superadmin-session"];
  const proofId = Array.isArray(header) ? header[0] : header || "";
  const proof = proofId ? superAdminSessionProof(dataRoot, proofId, { ip: clientIp(req) }) : { ok: false, expired: false };
  if (proof.ok && (isLoopback(req) || proof.remote === true)) return { sessionLive: true, sessionRole: "SUPERADMIN", sessionExpired: false };
  const net = networkSessionLive(presentedSession(req));
  if (net?.role) return { sessionLive: true, sessionRole: net.role, sessionExpired: false };
  return { sessionLive: false, sessionRole: "", sessionExpired: Boolean(proof.expired) };
}
const authorize = buildAuthorizer({
  isLoopback,
  hostTrusted: requestHostTrusted,
  proof: (req, id) => superAdminSessionProof(dataRoot, id, { ip: clientIp(req) }),
  sessionLive: (req) => networkSessionLive(presentedSession(req)),
  staffRow: (username) => staffRowFromBooks(booksQuery, username),
});
async function savedBackupFolder() {
  try {
    const rows = await booksQuery("select backup_folder from settings where id = 'company' limit 1", []);
    return rows && rows[0] ? String(rows[0].backup_folder || "") : "";
  } catch {
    return "";
  }
}
const BIND = lanBindAddress(lanEnabled());
const HOST = "127.0.0.1";
const BASE_PORT = Number(process.env.SJMR_PORT || 18765);
const readyFile = path.join(root, "server.ready");
const pidFile = path.join(root, "server.pid");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".data": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".csv": "text/csv; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".map": "application/json",
  ".zip": "application/zip",
};

globalThis.__SJMR_MAIN_PC__ = true; // Fix 925: the page code must not start its empty preview database here (src/lib/db.ts)
const handlerMod = await import(pathToFileURL(path.join(root, "functions", "__server.func", "index.mjs")).href);
const handler = handlerMod.default || handlerMod;

function underRoot(dir, urlPath) {
  const decoded = decodeURIComponent((urlPath || "/").split("?")[0]);
  const full = path.normalize(path.join(dir, decoded));
  const rel = path.relative(dir, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return full;
}

function tryStatic(urlPath) {
  const filePath = underRoot(staticDir, urlPath);
  if (!filePath) return null;
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) return filePath;
  return null;
}

function findBrowser() {
  const names = [
    path.join(process.env.PROGRAMFILES || "", "Microsoft/Edge/Application/msedge.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "", "Microsoft/Edge/Application/msedge.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Microsoft/Edge/Application/msedge.exe"),
    path.join(process.env.PROGRAMFILES || "", "Google/Chrome/Application/chrome.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "", "Google/Chrome/Application/chrome.exe"),
  ];
  for (const p of names) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

async function launchChequeBrowser() {
  const { chromium } = await import("playwright");
  const launchOpts = { headless: true, args: [...PRINT_BROWSER_ARGS] };
  if (process.platform === "win32") launchOpts.channel = "msedge";
  try {
    return await chromium.launch(launchOpts);
  } catch {
    if (launchOpts.channel) {
      try {
        return await chromium.launch({ ...launchOpts, channel: "chrome" });
      } catch {
        return await chromium.launch({ headless: true, args: [...PRINT_BROWSER_ARGS] });
      }
    }
    return await chromium.launch(launchOpts);
  }
}

async function htmlToPdfPlaywright(htmlPath, destPdf, pageMm, routeOpts) {
  return htmlFileToPdf(htmlPath, destPdf, { ...(routeOpts || {}), pageMm });
}

function htmlToPdfEdge(htmlPath, destPdf) {
  const browser = findBrowser();
  if (!browser) return Promise.resolve(false);
  return new Promise((resolve) => {
    import("node:child_process")
      .then(({ spawn }) => {
        const child = spawn(
          browser,
          [
            "--headless=new",
            "--disable-gpu",
            ...PRINT_BROWSER_ARGS,
            "--no-first-run",
            "--no-pdf-header-footer",
            "--print-to-pdf-no-header",
            "--virtual-time-budget=8000",
            `--print-to-pdf=${destPdf}`,
            pathToFileURL(htmlPath).href,
          ],
          { windowsHide: true, stdio: "ignore" },
        );
        const t = setTimeout(() => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
          resolve(fs.existsSync(destPdf) && fs.statSync(destPdf).size > 1500);
        }, 25000);
        child.on("exit", () => {
          clearTimeout(t);
          resolve(fs.existsSync(destPdf) && fs.statSync(destPdf).size > 1500);
        });
        child.on("error", () => {
          clearTimeout(t);
          resolve(false);
        });
      })
      .catch(() => resolve(false));
  });
}

async function htmlToPdf(htmlPath, destPdf, pageMm, routeOpts) {
  if (await htmlToPdfPlaywright(htmlPath, destPdf, pageMm, routeOpts)) return true;
  // never use Edge CLI for cheque custom size — it often emits A4
  if (pageMm) return false;
  return htmlToPdfEdge(htmlPath, destPdf);
}

function writeTempHtml(html, htmlPath) {
  fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
  fs.writeFileSync(htmlPath, String(html || ""), "utf8");
  return htmlPath;
}

function escapePrintHtml(value) {
  return String(value || "")
    .replace(/&/g, "\u0026amp;")
    .replace(/</g, "\u0026lt;")
    .replace(/>/g, "\u0026gt;");
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- print-office.test.mjs loads this function from the source text
function injectPrintFooter(html, line) {
  const safe = escapePrintHtml(line);
  if (!safe) return String(html || "");
  const source = String(html || "");
  if (!/invoice-a4/i.test(source)) return source;
  const block = `<div class="sjmr-remote-footer" style="position:absolute;left:0;right:0;bottom:4mm;text-align:center;font-size:9px;">${safe}</div>`;
  return source.replace(/(<[^>]*class="[^"]*invoice-a4[^"]*"[^>]*>)/gi, `$1${block}`);
}

function requireNetUser(req, res) {
  const header = req.headers["x-sjmr-superadmin-session"];
  const proofId = Array.isArray(header) ? header[0] : header || "";
  const proof = proofId ? superAdminSessionProof(dataRoot, proofId, { ip: clientIp(req) }) : { ok: false, expired: false };
  const proofOk = proof.ok && (isLoopback(req) || proof.remote === true);
  const live = networkSessionLive(presentedSession(req));
  const gate = guardDesktopRequest(new URL(req.url || "/", "http://127.0.0.1").pathname, {
    loopback: isLoopback(req),
    live,
    superAdmin: proofOk,
  });
  if (gate.skip) return { skip: true };
  if (!gate.ok) {
    res.statusCode = gate.status || 401;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify({ ok: false, error: gate.error || "Sign in first." }));
    return null;
  }
  return gate;
}

function printVia(req) {
  if (isLoopback(req)) return "This PC";
  const ip = clientIp(req);
  const parts = String(ip).split(".").map((n) => Number(n));
  if ((parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) || viaVpnProxy(req, process.env.SJMR_VPN_PROXY_SECRET || "")) return "Tailscale";
  return "LAN";
}

function pcClock(timeZone) {
  const zone = timeZone || detectedTimeZone();
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date());
  const pick = (type) => parts.find((part) => part.type === type)?.value || "";
  const hour = pick("hour") === "24" ? "00" : pick("hour");
  return `${pick("year")}-${pick("month")}-${pick("day")} ${hour}:${pick("minute")}:${pick("second")}`;
}

async function listOfficePrinters() {
  const names = await listChequePrinters();
  if (process.platform !== "win32") return names.map((row) => ({ name: row.name, duplex: false, trays: [] }));
  const { spawn } = await import("node:child_process");
  const rich = await new Promise((resolve) => {
    const child = spawn("powershell", ["-NoProfile", "-STA", "-Command", "Add-Type -AssemblyName System.Drawing; [System.Drawing.Printing.PrinterSettings]::InstalledPrinters | ForEach-Object { $s = New-Object System.Drawing.Printing.PrinterSettings; $s.PrinterName = $_; $trays = @(); foreach ($src in $s.PaperSources) { $trays += [string]$src.SourceName }; [PSCustomObject]@{ name = $_; duplex = [bool]$s.CanDuplex; trays = $trays } } | ConvertTo-Json -Compress"], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (c) => { out += c.toString(); });
    const t = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve(null); }, 15000);
    child.on("exit", () => {
      clearTimeout(t);
      try {
        const parsed = JSON.parse(out.trim() || "[]");
        const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        resolve(list.map((row) => ({ name: String(row.name || "").trim(), duplex: Boolean(row.duplex), trays: Array.isArray(row.trays) ? row.trays.map(String) : [] })).filter((row) => row.name));
      } catch {
        resolve(null);
      }
    });
    child.on("error", () => { clearTimeout(t); resolve(null); });
  });
  if (rich && rich.length) return rich;
  return names.map((row) => ({ name: row.name, duplex: false, trays: [] }));
}

async function printPageImages(files, printer) {
  const script = path.join(root, "print-pages.ps1");
  if (!fs.existsSync(script)) return { ok: false, error: "The print helper is missing." };
  if (process.platform !== "win32") return { ok: false, error: "Remote print runs on the Windows main PC." };
  const listPath = `${files[0]}.list`;
  fs.writeFileSync(listPath, files.join("\n"), "utf8");
  const { spawn } = await import("node:child_process");
  const color = printer.color === "bw" ? "Black & white" : "Colour";
  const duplex = printer.duplex === "long" ? "Long" : printer.duplex === "short" ? "Short" : "None";
  return await new Promise((resolve) => {
    const child = spawn("powershell", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", script, "-PrinterName", printer.name, "-ImageList", listPath, "-Copies", String(printer.copies || 1), "-Paper", printer.paper || "A4", "-Color", color, "-Duplex", duplex, "-Tray", printer.tray || "Auto", "-Dpi", String(Math.round(DEVICE_SCALE * 96)), "-Scale", printer.scale === "fit" ? "fit" : "actual", "-Zoom", String(printer.zoom ?? 104), "-OffsetX", String(printer.offsetX ?? 0), "-OffsetY", String(printer.offsetY ?? 0)], { windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += c.toString(); });
    child.stderr.on("data", (c) => { err += c.toString(); });
    const t = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve({ ok: false, error: "Printer did not respond" }); }, 60000);
    child.on("exit", (code) => {
      clearTimeout(t);
      try { fs.unlinkSync(listPath); } catch { /* ignore */ }
      if (code === 0) {
        const text = String(out || "");
        const paper = String(printer.paper || "A4");
        resolve({
          ok: true,
          error: "",
          note: text.includes("paper-default") ? `Printer has no ${paper} size, printed on its default paper.` : "",
        });
      }
      else resolve({ ok: false, error: (err || out || "Print failed").trim().slice(0, 400) });
    });
    child.on("error", (e) => {
      clearTimeout(t);
      resolve({ ok: false, error: String(e && e.message || "Could not start Windows print").slice(0, 400) });
    });
  });
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

async function readLimitedBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 6 * 1024 * 1024) return { error: "The document is too large to print." };
    chunks.push(chunk);
  }
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") };
  } catch {
    return { error: "The print request could not be read." };
  }
}

function pdfMediaBoxMm(buf) {
  const text = Buffer.isBuffer(buf) ? buf.toString("latin1") : String(buf || "");
  const m = /\/MediaBox\s*\[\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\]/.exec(text);
  if (!m) return null;
  const wPt = Number(m[3]) - Number(m[1]);
  const hPt = Number(m[4]) - Number(m[2]);
  if (!(wPt > 0) || !(hPt > 0)) return null;
  return { w: (wPt * 25.4) / 72, h: (hPt * 25.4) / 72 };
}

function pdfMatchesChequeSize(dest, pageMm) {
  if (!pageMm || !(pageMm.w > 0) || !(pageMm.h > 0)) return true;
  try {
    const box = pdfMediaBoxMm(fs.readFileSync(dest));
    if (!box) return false;
    const a4 = (Math.abs(box.w - 210) < 2 && Math.abs(box.h - 297) < 2) || (Math.abs(box.w - 297) < 2 && Math.abs(box.h - 210) < 2);
    const wantA4 = Math.abs(pageMm.w - 210) < 2 && Math.abs(pageMm.h - 297) < 2;
    if (a4 && !wantA4) return false;
    return Math.abs(box.w - pageMm.w) < 1.5 && Math.abs(box.h - pageMm.h) < 1.5;
  } catch {
    return false;
  }
}

function chequePrintScript() {
  const p = path.join(root, "print-cheque.ps1");
  return fs.existsSync(p) ? p : "";
}

async function listChequePrinters() {
  if (process.platform !== "win32") return [];
  const { spawn } = await import("node:child_process");
  return await new Promise((resolve) => {
    const child = spawn(
      "powershell",
      [
        "-NoProfile",
        "-STA",
        "-Command",
        "Add-Type -AssemblyName System.Drawing; $d=(New-Object System.Drawing.Printing.PrinterSettings).PrinterName; [System.Drawing.Printing.PrinterSettings]::InstalledPrinters | ForEach-Object { [PSCustomObject]@{name=$_; isDefault=($_ -eq $d)} } | ConvertTo-Json -Compress",
      ],
      { windowsHide: true },
    );
    let out = "";
    child.stdout.on("data", (c) => {
      out += c.toString();
    });
    const t = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      resolve([]);
    }, 15000);
    child.on("exit", () => {
      clearTimeout(t);
      try {
        const parsed = JSON.parse(out.trim() || "[]");
        const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        resolve(
          list
            .map((p) => ({ name: String(p.name || "").trim(), isDefault: Boolean(p.isDefault) }))
            .filter((p) => p.name),
        );
      } catch {
        resolve([]);
      }
    });
    child.on("error", () => {
      clearTimeout(t);
      resolve([]);
    });
  });
}

async function printChequePng(pngPath, opts) {
  const script = chequePrintScript();
  if (!script) return { ok: false, error: "Cheque printer helper is missing" };
  if (process.platform !== "win32") {
    return { ok: false, error: "Direct cheque print runs on the main Windows PC. Use Save PDF." };
  }
  const { spawn } = await import("node:child_process");
  const printerName = String(opts.printerName || "").trim();
  const widthMm = Number(opts.widthMm);
  const heightMm = Number(opts.heightMm);
  const paperSource = String(opts.paperSource || "").trim();
  return await new Promise((resolve) => {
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
        pngPath,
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
      if (code === 0) {
        resolve({ ok: true, printer: printerName, widthMm, heightMm, detail: out.trim() });
      } else {
        resolve({ ok: false, error: (err || out || "Print failed").trim().slice(0, 400) });
      }
    });
    child.on("error", (e) => {
      clearTimeout(t);
      resolve({ ok: false, error: e && e.message ? String(e.message) : "Could not start Windows print" });
    });
  });
}

async function htmlToChequePng(htmlPath, destPng, pageMm) {
  const w = Number(pageMm && pageMm.w);
  const h = Number(pageMm && pageMm.h);
  if (!(w >= 40) || !(h >= 30)) return false;
  let browser;
  try {
    browser = await launchChequeBrowser();
    const cssW = Math.max(40, Math.round((w / 25.4) * 96));
    const cssH = Math.max(30, Math.round((h / 25.4) * 96));
    const context = await browser.newContext({
      viewport: { width: cssW, height: cssH },
      deviceScaleFactor: 300 / 96,
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "networkidle", timeout: 20000 });
    const ink = await page.evaluate(() => {
      const el = document.querySelector(".cheque-leaf");
      return el ? String(el.innerText || "").replace(/\s+/g, " ").trim() : "";
    });
    if (!ink) {
      await browser.close();
      return false;
    }
    await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()));
    await page.screenshot({
      path: destPng,
      type: "png",
      clip: { x: 0, y: 0, width: cssW, height: cssH },
      omitBackground: false,
    });
    await browser.close();
    return fs.existsSync(destPng) && fs.statSync(destPng).size > 800;
  } catch {
    try {
      if (browser) await browser.close();
    } catch {
      /* ignore */
    }
    return false;
  }
}

/**
 * Starts the verified setup file. On Windows the handoff carries the confirmation already given in SJMR.
 * Normal shows the setup wizard. Automatic setup shows progress and restarts SJMR.
 */
async function openSetupFile(file, mode = "normal") {
  const { spawn } = await import("node:child_process");
  if (process.platform === "win32") {
    const script = path.join(root, "update-run.ps1");
    if (fs.existsSync(script)) {
      let spawned = false;
      try {
        const app = fs.existsSync(path.join(root, "app-window", "sjmracc.exe")) ? path.join(root, "app-window", "sjmracc.exe") : path.join(root, "app-window", "electron.exe");
        const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
        const updates = path.join(dataRoot, "updates");
        const resultFile = path.join(updates, mode === "silent" ? "last-install.json" : "setup-launch.json");
        const launchName = mode === "silent" ? "silent-install" : "setup-launch";
        const startedFile = path.join(updates, launchName + ".started");
        const logFile = path.join(updates, launchName + ".log");
        fs.mkdirSync(updates, { recursive: true });
        fs.rmSync(resultFile, { force: true });
        fs.rmSync(startedFile, { force: true });
        // Windows PowerShell cannot load PowerShell 7 modules inherited through Electron / Node.
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH"));
        const logFd = fs.openSync(logFile, "w");
        let child;
        try {
          child = spawn(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script, "-Setup", file, "-InstallDir", root, "-App", app, "-ResultFile", resultFile, "-StartedFile", startedFile, ...(mode === "normal" ? ["-Normal"] : [])], { detached: false, stdio: ["ignore", logFd, logFd], windowsHide: true, env });
        } finally {
          fs.closeSync(logFd);
        }
        let exited = null;
        const failure = (code, message) => {
          try {
            if (!fs.existsSync(resultFile)) fs.writeFileSync(resultFile, JSON.stringify({ ok: false, code, message, at: new Date().toISOString() }));
          } catch { /* the launch error is also returned to the window */ }
          return message;
        };
        child.once("exit", (code) => {
          exited = code ?? 1;
          if (code !== 0) failure(exited, `The PowerShell update helper exited with code ${exited}. See ${logFile}.`);
          else if (!fs.existsSync(startedFile)) failure(1, `The PowerShell update helper did not confirm installer handoff (exit code 0). See ${logFile}.`);
        });
        await new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("spawn", resolve);
        });
        spawned = true;
        // Keep the non-detached helper referenced until it exits. An early marker alone
        // lets a short-lived launcher exit and terminate PowerShell before ShellExecute finishes.
        // Allow time for the Windows elevation prompt; the helper never waits for installation.
        for (let tries = 0; tries < 1200 && exited === null; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (exited !== null) {
          child.unref();
          try {
            const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
            if (result.ok === true && fs.existsSync(startedFile)) return "";
            if (result.message) return String(result.message);
          } catch { /* use the launch reason below */ }
          if (exited === 0 && fs.existsSync(startedFile)) return "";
          return failure(exited || 1, `The silent PowerShell helper did not confirm installer handoff (exit code ${exited}). See ${logFile}.`);
        }
        try { child.kill(); } catch { /* the helper may already have exited */ }
        child.unref();
        return failure(1, `Windows did not finish handing the update to the installer within two minutes. See ${logFile}.`);
      } catch (err) {
        if (spawned) return `The update could not start: ${err instanceof Error ? err.message : "unknown error"}.`;
        /* fall back to the normal way below */
      }
    }
  }
  const cmd = defaultOpenCommand(file, process.platform);
  if (!cmd) return "The setup file could not be opened.";
  try {
    const child = spawn(cmd.command, cmd.args, { detached: true, stdio: "ignore" });
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", resolve);
    });
    child.unref();
    return "";
  } catch {
    return "The setup file could not be opened.";
  }
}

async function openPdfWithDefaultViewer(dest) {
  const { spawn } = await import("node:child_process");
  const plat = process.platform;
  const cmd = defaultOpenCommand(dest, plat);
  if (!cmd) return "Could not open the PDF in the default viewer";
  const child = spawn(cmd.command, cmd.args, { detached: true, stdio: "ignore" });
  return await new Promise((resolve) => {
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      resolve(err);
    };
    child.once("error", (e) => finish(e && e.message ? String(e.message) : "Could not open PDF"));
    child.once("exit", (code) => {
      if (code && code !== 0) finish("Could not open the PDF in the default viewer");
      else finish(null);
    });
    child.unref();
    setTimeout(() => finish(null), 2000);
  });
}

// Community Edition: WhatsApp is part of the paid edition, so every WhatsApp request gets this answer.
async function whatsAppRoute(_req, _body, _netUser) {
  return { status: 200, body: { ...whatsAppUnavailable(), hint: "WhatsApp is part of the paid edition." } };
}

globalThis.__sjmrWhatsApp = async (req, action, body) => {
  const asRequest = { headers: req.headers, socket: req.socket, url: "/__desktop/whatsapp", method: "POST" };
  const quiet = { statusCode: 0, setHeader() {}, end() {} };
  const netUser = requireNetUser(asRequest, quiet);
  if (!netUser) return { ok: false, error: "Sign in first." };
  const done = await whatsAppRoute(asRequest, { ...(body || {}), action }, netUser);
  return done.body;
};

function whatsAppUnavailable() {
  return {
    ok: false,
    service: false,
    status: "not_connected",
    number: "",
    qr: "",
    error: "",
    hint: "WhatsApp connection is only available when running SJMR Accounting on the main PC.",
  };
}

/** Sent with every answer: no other site can show SJMR in a frame, a file is never read as another type, addresses stay private. */
function securityHeaders(res) {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "same-origin");
  res.setHeader("x-frame-options", "SAMEORIGIN");
  res.setHeader("content-security-policy", "frame-ancestors 'self'; base-uri 'self'");
}

function listen(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      securityHeaders(res);
      enableCompression(req, res); // Fix 283: gzip for clients that accept it (VPN)
      try {
        const method = (req.method || "GET").toUpperCase();
        const url = new URL(req.url || "/", `http://${HOST}:${port}`);
        const badHost = hostRefusal(req, { viaProxy: viaVpnProxy(req, process.env.SJMR_VPN_PROXY_SECRET || ""), ...thisPcNames() });
        if (badHost) {
          res.statusCode = badHost.status;
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(badHost.error);
          return;
        }
        if (rejectIfUnsafe(req, res, {
          listenPort: port,
          pathname: url.pathname,
          hostTrusted: isLoopback(req) && requestHostTrusted(req),
          sessionLive: Boolean(networkSessionLive(presentedSession(req))),
          viaProxy: viaVpnProxy(req, process.env.SJMR_VPN_PROXY_SECRET || ""),
        })) return;
        const netUser = requireNetUser(req, res);
        if (!netUser) return;
        if (url.pathname.startsWith("/__desktop/sync/") && await handleBooksSyncRoute(req, res, url, method, { callerIp: clientAddress(req, process.env.SJMR_VPN_PROXY_SECRET || "") })) return; // Fix 386: pull a company from another PC
        if (await handleSpeedRoute(req, res, url, method, { booksQuery, callerIp: clientAddress(req, process.env.SJMR_VPN_PROXY_SECRET || "") })) return; // Fix 302 / 303: network speed test

        if (url.pathname === "/__desktop/branding" || url.pathname === "/__desktop/branding-session") {
          const chunks = [];
          if (method !== "GET" && method !== "HEAD") {
            for await (const chunk of req) chunks.push(chunk);
          }
          let body = {};
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          } catch {
            body = {};
          }
          const result = await handleBrandingHttp({
            root,
            dataRoot,
            method,
            pathname: url.pathname,
            body,
            loopback: isLoopback(req),
            strictLoopback: true,
          });
          res.statusCode = result.status;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify(result.body));
          return;
        }

        if (url.pathname === "/__desktop/superadmin-security" || url.pathname === "/__desktop/dev-remote") {
          res.statusCode = 404;
          res.end();
          return;
        }
        if (url.pathname === "/__desktop/shutdown" && method === "POST") {
          if (!shutdownAllowed({ loopback: isLoopback(req), hostTrusted: requestHostTrusted(req) })) {
            res.statusCode = 403;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.setHeader("cache-control", "no-store");
            res.end(JSON.stringify({ ok: false, error: "Closing the books is only allowed from this PC’s server window." }));
            return;
          }
          res.statusCode = 200;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify({ ok: true }));
          void gracefulExit();
          return;
        }

        if (url.pathname === "/__desktop/whatsapp" && method === "POST") {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          let body = {};
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          } catch {
            body = {};
          }
          const done = await whatsAppRoute(req, body, netUser);
          res.statusCode = done.status;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify(done.body));
          return;
        }

        if (await handleBooksRequest(req, res, url, port)) return;

        if (url.pathname === "/__desktop/remote-print" && method === "GET") {
          const installed = await listOfficePrinters();
          const user = netUser.skip ? { username: "", role: "" } : netUser;
          const privileged = user.role === "ADMIN" || user.role === "SUPERADMIN";
          const payload = {
            ok: true,
            canEdit: remotePrint.canEdit({ loopback: isLoopback(req), role: user.role }),
            client: remotePrint.clientView(user),
          };
          if (privileged) {
            payload.settings = remotePrint.read();
            payload.installed = installed;
            payload.history = remotePrint.history();
          }
          sendJson(res, 200, payload);
          return;
        }

        if (url.pathname === "/__desktop/remote-print" && method === "POST") {
          const loaded = await readLimitedBody(req);
          if (loaded.error) { sendJson(res, 400, { ok: false, error: loaded.error }); return; }
          const user = netUser.skip ? { username: "", role: "" } : netUser;
          const installed = await listOfficePrinters();
          const saved = remotePrint.save(loaded.body, installed, { loopback: isLoopback(req), role: user.role });
          if (!saved.ok) { sendJson(res, saved.status || 400, { ok: false, error: saved.error }); return; }
          pushNetLog({ ip: clientIp(req), user: printActorName(user), action: "remote-print", message: "Remote print settings changed" });
          sendJson(res, 200, { ok: true, settings: saved.settings, client: remotePrint.clientView(user) });
          return;
        }

        if (url.pathname === "/__desktop/print-office" && method === "POST") {
          const loaded = await readLimitedBody(req);
          if (loaded.error) { sendJson(res, 400, { ok: false, error: loaded.error }); return; }
          const user = netUser.skip ? { username: "", role: "" } : netUser;
          const zone = readLanSettings().timeZone || detectedTimeZone();
          const body = loaded.body || {};
          if (body.test === true) {
            const preview = remotePrint.read();
            const asked = String(body.printer || "").trim() || preview.defaultPrinter;
            const named = preview.printers.find((row) => row.name === asked);
            const line = testPrintLine(named?.displayName || asked || "printer", os.hostname(), pcClock(zone));
            const safe = escapePrintHtml(line);
            body.html = `<!DOCTYPE html><html><body><div class="invoice-a4"><p>${safe}</p></div></body></html>`;
            body.kind = "invoice";
          }
          const plan = remotePrint.decide(user, body, { timeZone: zone });
          if (!plan.ok) { sendJson(res, plan.status || 400, { ok: false, error: plan.error }); return; }
          const footer = plan.settings.footer ? `Printed remotely by ${printActorName(user, "user")} · ${pcClock(zone)}` : "";
          const rendered = await htmlToPagePngs(body.test ? body.html : body.html, {
            footer,
            maxPages: plan.settings.maxPages,
            superAdmin: String(user.role || "").toUpperCase() === "SUPERADMIN",
            booksPort: port,
            hostHeader: String(req.headers.host || ""),
            magicDns: magicPrintHosts(),
          });
          const pages = rendered.files.length;
          const sized = String(user.role || "").toUpperCase() === "SUPERADMIN" || pages <= plan.settings.maxPages
            ? { ok: true }
            : { ok: false, status: 400, error: "This document has too many pages." };
          let printed = { ok: false, error: rendered.error || "Could not print" };
          if (rendered.ok && sized.ok) {
            printed = await printPageImages(rendered.files, { ...plan.printer, copies: plan.copies });
          } else if (!sized.ok) {
            printed = { ok: false, error: sized.error };
          }
          try { fs.rmSync(rendered.dir, { recursive: true, force: true }); } catch { /* ignore */ }
          const display = plan.printer.displayName || plan.printer.name;
          const paperNote = printed.ok && printed.note ? String(printed.note) : "";
          const printError = printed.ok ? "" : cleanPrintError(printed.error || "Could not print", rendered.ok ? "printer" : "");
          remotePrint.appendLog({
            user: printActorName(user),
            via: printVia(req),
            kind: body.test ? "test" : plan.kind,
            docNo: plan.docNo,
            printer: display,
            pages,
            copies: plan.copies,
            ok: Boolean(printed.ok),
            error: printError,
            note: paperNote,
          });
          pushNetLog({
            ip: clientIp(req),
            action: "print-office",
            user: printActorName(user),
            via: printVia(req),
            kind: body.test ? "test" : plan.kind,
            docNo: plan.docNo,
            printer: plan.printer.name,
            pages,
            copies: plan.copies,
            ok: Boolean(printed.ok),
          });
          sendJson(res, printed.ok ? 200 : (sized.ok ? 500 : 400), {
            ok: Boolean(printed.ok),
            error: printed.ok ? "" : (printError || "Could not print"),
            ...(paperNote ? { note: paperNote } : {}),
            printer: display,
            pages,
            copies: plan.copies,
          });
          return;
        }

        if (url.pathname === "/__desktop/pdf-warm" && method === "POST") {
          // Fix 167: the window is about to ask for a PDF; start the PDF browser now so it is ready when the page has been captured.
          void warmPdfBrowser({ soon: url.searchParams.get("soon") === "1", quietMs: userQuietMs });
          res.statusCode = 200;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if ((url.pathname === "/__desktop/save-pdf" || url.pathname === "/__desktop/save-invoice") && method === "POST") {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          const moduleName = safePdfModule(body.module);
          // Fix 781: a phone / office PC is not a trusted request, so it gets no file path: for every document kind a private copy is kept
          // here and its reference (wa-invoice:...) is handed back, so "Resend internal copy" and "Send Me" work from a client.
          const attachmentCompany = body.whatsappInvoice === true && (body.module === "Invoice" || !requestHostTrusted(req)) ? currentBooksCompanyId() : "";
          // Fix 93: the folder is the one chosen in Settings, read here from the books. A folder sent in the request is ignored.
          let configured = "";
          let companyName = "";
          try {
            // Fix 167: the company's own folder inside PDF_SJMR is named by its short name (Settings), else by its name
            const rows = await booksQuery("select * from settings where id = 'company' limit 1", []);
            configured = String(rows[0]?.pdf_root_folder || rows[0]?.invoice_pdf_folder || "").trim();
            companyName = String(rows[0]?.company_short_name || "").trim() || String(rows[0]?.company_name || "").trim();
          } catch {
            configured = "";
          }
          const target = pdfSaveFolder({ dataRoot, configured, moduleName, companyName });
          if (!target.ok) {
            res.statusCode = 400;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: target.error }));
            return;
          }
          const folder = target.folder;
          try {
            fs.mkdirSync(folder, { recursive: true });
          } catch {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "PDF folder is not available. Using the program folder instead was not possible." }));
            return;
          }
          const pdfName = safePdfFileName(body.filename);
          const dest = path.join(folder, pdfName);
          const pageWidthMm = Number(body.pageWidthMm);
          const pageHeightMm = Number(body.pageHeightMm);
          const pageMm =
            Number.isFinite(pageWidthMm) && pageWidthMm > 0 && Number.isFinite(pageHeightMm) && pageHeightMm > 0
              ? { w: pageWidthMm, h: pageHeightMm }
              : null;
          const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          const tempPdf = path.join(os.tmpdir(), `sjmr-${stamp}.pdf`);
          const htmlPath = path.join(os.tmpdir(), `sjmr-${stamp}.print.html`);
          let html = String(body.html || "");
          if (pageMm) {
            html = html.replace(/@page[^{]*\{[^}]*\}/g, "");
            if (!html.includes("</head>")) {
              html = `<!DOCTYPE html><html><head></head><body>${html}</body></html>`;
            }
            html = html.replace(
              /<\/head>/i,
              `<style>@page{size:${pageMm.w}mm ${pageMm.h}mm;margin:0}html,body{margin:0;width:${pageMm.w}mm;height:${pageMm.h}mm;visibility:visible!important}html,body,body*,.cheque-leaf,.cheque-leaf*{visibility:visible!important;color:#0c1f2e!important}@media print{html,body,body*,.cheque-leaf,.cheque-leaf*{visibility:visible!important}}</style></head>`,
            );
          } else {
            if (!html.includes("invoice-print-source") && html.includes("invoice-a4")) {
              html = html.replace(/<body([^>]*)>/i, `<body$1><div class="print-stage invoice-print-source">`).replace(/<\/body>/i, `</div></body>`);
            }
            if (!/visibility:\s*visible\s*!important/.test(html)) {
              html = html.replace(
                /<\/head>/i,
                `<style>@media print{html,body,body*,.print-stage,.invoice-print-source,.invoice-a4,.invoice-a4*{visibility:visible!important}.invoice-print-source,.print-stage{display:block!important;position:static!important}}</style></head>`,
              );
            }
          }
          writeTempHtml(html, htmlPath);
          const times = {};
          const pdfFrom = Date.now();
          const made = await htmlToPdf(htmlPath, tempPdf, pageMm, {
            times,
            booksPort: port,
            hostHeader: String(req.headers.host || ""),
            magicDns: magicPrintHosts(),
          });
          const slow = slowPdfLine(moduleName, body.windowMs, Date.now() - pdfFrom, times);
          if (slow) console.log(slow);
          try {
            fs.unlinkSync(htmlPath);
          } catch {
            /* ignore */
          }
          if (!made) {
            try { fs.unlinkSync(tempPdf); } catch { /* no partial file */ }
            res.statusCode = 501;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Could not create PDF" }));
            return;
          }
          if (pageMm && !pdfMatchesChequeSize(tempPdf, pageMm)) {
            const box = pdfMediaBoxMm(fs.readFileSync(tempPdf));
            try { fs.unlinkSync(tempPdf); } catch { /* ignore */ }
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(
              JSON.stringify({
                ok: false,
                error: `Cheque PDF page was ${box ? `${box.w.toFixed(1)} × ${box.h.toFixed(1)} mm` : "not the cheque size"}. The file was not saved. Cheque printing will not use A4.`,
              }),
            );
            return;
          }
          const pdfBytes = fs.readFileSync(tempPdf);
          let archived = dest;
          let archiveWarning = "";
          try {
            fs.copyFileSync(tempPdf, dest);
            try { fs.unlinkSync(tempPdf); } catch { /* copy is the archive */ }
          } catch (err) {
            const code = err && err.code;
            const versioned = path.join(folder, pdfName.replace(/\.pdf$/i, `.${stamp}.pdf`));
            try {
              fs.copyFileSync(tempPdf, versioned);
              archived = versioned;
              try { fs.unlinkSync(tempPdf); } catch { /* versioned copy is the archive */ }
              archiveWarning = code === "EBUSY" || code === "EPERM" || code === "EACCES"
                ? "The previous PDF is open on the server. A new copy was saved beside it."
                : "The PDF was created but could not replace the saved copy.";
            } catch {
              archived = tempPdf;
              archiveWarning = "The PDF was created but could not replace the saved copy.";
            }
          }
          const cfg = readLanConfig();
          const decision = decidePdfDelivery({
            openRequested: body.open === true,
            openPdfOnServer: cfg.openPdfOnServer === true,
            hostTrusted: requestHostTrusted(req),
          });
          let openErr = "";
          if (decision.openOnServer) {
            const err = await openPdfWithDefaultViewer(archived);
            if (err) openErr = "PDF was saved but could not be opened in the default viewer.";
          }
          pushNetLog({ ip: clientIp(req), action: "pdf", file: pdfName, module: moduleName });
          const payload = {
            ok: true,
            filename: path.basename(archived),
            opened: decision.openOnServer && !openErr,
            pdfBase64: pdfBytes.toString("base64"),
          };
          const note = openErr || archiveWarning;
          if (note) payload.error = note;
          if (decision.includePath) payload.path = archived;
          if (attachmentCompany && attachmentCompany === currentBooksCompanyId()) {
            try {
              payload.whatsappPdfRef = saveWhatsAppInvoiceAttachment(dataRoot, attachmentCompany, pdfBytes);
            } catch (err) {
              recordError("WhatsApp invoice attachment", err);
            }
          }
          res.statusCode = 200;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "private, no-store");
          res.end(JSON.stringify(payload));
          return;
        }

        if (url.pathname === "/__desktop/printers" && method === "GET") {
          const printers = await listChequePrinters();
          res.statusCode = 200;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify({ ok: true, printers }));
          return;
        }

        if (url.pathname === "/__desktop/print-cheque" && method === "POST") {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          const widthMm = Number(body.widthMm);
          const heightMm = Number(body.heightMm);
          const html = String(body.html || "");
          const printerName = String(body.printerName || "").trim();
          const paperSource = String(body.paperSource || "").trim();
          if (!(widthMm >= 40) || !(heightMm >= 30) || !html.trim()) {
            res.statusCode = 400;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Cheque paper size is missing" }));
            return;
          }
          if (process.platform !== "win32") {
            res.statusCode = 501;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Direct cheque print runs on the main Windows PC. Use Save PDF." }));
            return;
          }
          const tmpDir = path.join(os.tmpdir(), "sjmr-cheque-print");
          fs.mkdirSync(tmpDir, { recursive: true });
          const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
          const htmlPath = path.join(tmpDir, `cheque-${stamp}.html`);
          const pngPath = path.join(tmpDir, `cheque-${stamp}.png`);
          let htmlOut = html;
          htmlOut = htmlOut.replace(/@page[^{]*\{[^}]*\}/g, "");
          if (!htmlOut.includes("</head>")) {
            htmlOut = `<!DOCTYPE html><html><head></head><body>${htmlOut}</body></html>`;
          }
          htmlOut = htmlOut.replace(
            /<\/head>/i,
            `<style>@page{size:${widthMm}mm ${heightMm}mm;margin:0}html,body{margin:0;width:${widthMm}mm;height:${heightMm}mm;visibility:visible!important}html,body,body*,.cheque-leaf,.cheque-leaf*{visibility:visible!important;color:#0c1f2e!important}</style></head>`,
          );
          fs.writeFileSync(htmlPath, htmlOut, "utf8");
          const made = await htmlToChequePng(htmlPath, pngPath, { w: widthMm, h: heightMm });
          try {
            fs.unlinkSync(htmlPath);
          } catch {
            /* ignore */
          }
          if (!made) {
            try {
              fs.unlinkSync(pngPath);
            } catch {
              /* ignore */
            }
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Cheque leaf had no print content. Print cancelled." }));
            return;
          }
          const printed = await printChequePng(pngPath, { printerName, widthMm, heightMm, paperSource });
          try {
            fs.unlinkSync(pngPath);
          } catch {
            /* ignore */
          }
          pushNetLog({ ip: clientIp(req), action: "print-cheque", printer: printerName || printed.printer, module: "Cheque" });
          res.statusCode = printed.ok ? 200 : 500;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({
            ok: printed.ok,
            error: printed.error,
            printer: printed.printer || printerName,
            widthMm,
            heightMm,
          }));
          return;
        }

        if (url.pathname === "/__desktop/pick-folder" && method === "POST") {
          if (!isLoopback(req)) {
            res.statusCode = 403;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "The Browse window opens only on the main PC. Type the path instead." }));
            return;
          }
          try {
            const { spawn } = await import("node:child_process");
            const ps = spawn(
              "powershell",
              [
                "-NoProfile",
                "-STA",
                "-Command",
                `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'PDF_SJMR parent folder'; if ($f.ShowDialog() -eq 'OK') { $f.SelectedPath }`,
              ],
              { windowsHide: false },
            );
            let out = "";
            for await (const c of ps.stdout) out += c.toString();
            await new Promise((r) => ps.on("close", r));
            const selected = out.trim();
            res.statusCode = 200;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: Boolean(selected), path: selected || "" }));
          } catch (err) {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
          return;
        }

        if (url.pathname === "/__desktop/pick-file" && method === "POST") {
          if (!isLoopback(req)) {
            res.statusCode = 403;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "The Browse window opens only on the main PC. Type the path instead." }));
            return;
          }
          try {
            const { spawn } = await import("node:child_process");
            const ps = spawn(
              "powershell",
              [
                "-NoProfile",
                "-STA",
                "-Command",
                `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.OpenFileDialog; $f.Filter = 'Excel (*.xlsx)|*.xlsx|All files (*.*)|*.*'; $f.Title = 'COH Excel file'; if ($f.ShowDialog() -eq 'OK') { $f.FileName }`,
              ],
              { windowsHide: false },
            );
            let out = "";
            for await (const c of ps.stdout) out += c.toString();
            await new Promise((r) => ps.on("close", r));
            const selected = out.trim();
            res.statusCode = 200;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: Boolean(selected), path: selected || "" }));
          } catch (err) {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
          return;
        }

        if (["/__desktop/default-backup-folder", "/__desktop/save-backup-file", "/__desktop/backup-folder-copy"].includes(url.pathname)) {
          await handleBackupRoute(req, res, {
            companyId: currentBooksCompanyId,
            method,
            pathname: url.pathname,
            dataRoot,
            savedFolder: savedBackupFolder,
            authorize,
          });
          return;
        }

        if (url.pathname === "/__desktop/check-folder") {
          await handleFolderCheckRoute(req, res, { method, dataRoot, authorize });
          return;
        }

        if (url.pathname === "/__desktop/protection") {
          const handled = await handleProtectionRoute(req, res, { method, pathname: url.pathname, protection, authorize });
          if (handled === false) {
            res.statusCode = 405;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Not allowed" }));
          }
          return;
        }

        if (url.pathname === "/__desktop/install-count") {
          // Community Edition: the anonymous install count switch (status for a signed-in user, on or off for an administrator).
          const handled = await handleInstallCountRoute(req, res, { method, authorize, root, dataRoot });
          if (handled === false) {
            res.statusCode = 405;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Not allowed" }));
          }
          return;
        }

        if (url.pathname === "/__desktop/free-register") {
          // Community Edition: the optional registration (administrator only; nothing is sent before Register is pressed).
          const handled = await handleFreeRegisterRoute(req, res, { method, authorize, dataRoot, version: readBuildInfo(root).version });
          if (handled === false) {
            res.statusCode = 405;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Not allowed" }));
          }
          return;
        }

        if (url.pathname === "/__desktop/update") {
          const handled = await handleUpdateRoute(req, res, {
            method,
            updater,
            authorize,
            hostTrusted: (r) => requestHostTrusted(r) && isLoopback(r),
            busy: () => booksBusy(),
            safetyCopy: () => protection.copyNow(),
            openSetup: (file, mode) => openSetupFile(file, mode),
            popupOn: (defaultOn) => readUpdatePopupOn(dataRoot, defaultOn),
          });
          if (handled === false) {
            res.statusCode = 405;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Not allowed" }));
          }
          return;
        }

        if (url.pathname === "/__desktop/pint-ae-105") {
          // Community Edition: the local PINT AE 1.0.5 check needs saxon-js, which is not open source.
          res.statusCode = 200;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: "The PINT AE 1.0.5 check on this PC is not in the Community Edition." }));
          return;
        }
        if (url.pathname === "/__desktop/pintlint") {
          const handled = await handlePintlintRoute(req, res, {
            method, pintlint: pintlintChecker, authorize,
          });
          if (handled === false) {
            res.statusCode = 405;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Not allowed" }));
          }
          return;
        }

        if (url.pathname === "/__desktop/feedback") {
          const handled = await handleFeedbackRoute(req, res, { method, feedback: sendFeedback, authorize, errorLogPreview: async () => readErrorLogTail(dataRoot) });
          if (handled === false) {
            res.statusCode = 405;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Not allowed" }));
          }
          return;
        }

        if (url.pathname === "/__desktop/cloud" || url.pathname === "/__desktop/cloud-file") {
          const handled = await handleCloudRoute(req, res, {
            method,
            pathname: url.pathname,
            cloud,
            dataRoot,
            savedFolder: savedBackupFolder,
            authorize,
            licenceAllows: cloudLicenceAllows,
          });
          if (handled === false) {
            res.statusCode = 405;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Not allowed" }));
          }
          return;
        }

        if (url.pathname === "/__desktop/coh-append" && method === "POST") {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          let body = {};
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          } catch {
            body = {};
          }
          let savedCoh = "";
          let cohEnabled = true;
          try {
            const rows = await booksQuery("select coh_xlsx_path,coh_enabled from settings where id = 'company' limit 1", []);
            savedCoh = rows && rows[0] ? String(rows[0].coh_xlsx_path || "") : "";
            cohEnabled = rows?.[0]?.coh_enabled !== false;
          } catch {
            savedCoh = "";
          }
          if (!cohDesktopFeatureOn(cohEnabled,{developer:hostActor(req).sessionRole === "SUPERADMIN",loopback:isLoopback(req),hostTrusted:requestHostTrusted(req)})) {
            res.statusCode=403;res.setHeader("content-type","application/json; charset=utf-8");res.end(JSON.stringify({ok:false,error:"COH Excel is part of the paid edition."}));return;
          }
          // Fix 666: the company's own column layout comes from its books, never from the request.
          let cohLayout = null;
          try {
            const layoutRows = await booksQuery("select to_jsonb(s) ->> 'coh_layout' as layout, to_jsonb(s) ->> 'coh_options' as options from settings s where id = 'company' limit 1", []);
            const checked = normalizeCohLayout(layoutRows?.[0]?.layout || "");
            cohLayout = checked.ok ? checked.layout : null;
            // Fix 667: how many recovery copies to keep also comes from the company's books, never from the request.
            const optionCheck = normalizeCohOptions(layoutRows?.[0]?.options || "");
            body.keepCopies = cohKeepCopies(optionCheck.ok ? optionCheck.options : null);
            // Fix 669: also the company's choice to write into a workbook that is open in Excel.
            body.writeIntoOpen = cohWriteIntoOpen(optionCheck.ok ? optionCheck.options : null);
          } catch {
            cohLayout = null;
            body.keepCopies = 10;
            body.writeIntoOpen = false;
          }
          body.layout = cohLayout;
          if (!cohAppendPathAllowed(body.filePath, savedCoh)) {
            res.statusCode = 403;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Not allowed. Only the COH Excel file saved in Settings can be updated." }));
            return;
          }
          try {
            // Community Edition: COH Excel is part of the paid edition.
            const done = /** @type {{rows?: number, sheet?: string, table?: string, intoOpenExcel?: boolean}} */ (await Promise.reject(new Error("COH Excel is part of the paid edition.")));
            res.statusCode = 200;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: true, rows: done?.rows ?? 0, sheet: done?.sheet ?? "", table: done?.table ?? "", intoOpenExcel: done?.intoOpenExcel === true }));
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            res.statusCode = /open/i.test(msg) ? 423 : 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: msg }));
          }
          return;
        }

        if (url.pathname === "/__desktop/remote" && (method === "GET" || method === "POST")) {
          const chunks = [];
          let size = 0;
          if (method === "POST") {
            for await (const chunk of req) {
              size += chunk.length;
              if (size > 16384) break;
              chunks.push(chunk);
            }
          }
          if (size > 16384) {
            res.statusCode = 413;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.setHeader("cache-control", "no-store");
            res.end(JSON.stringify({ ok: false, error: "That request was too large. Nothing was changed.", keyRetained: false }));
            return;
          }
          let body = {};
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          } catch {
            body = {};
          }
          const actor = hostActor(req);
          if (body.action === "remove") {
            const pin = await hiSecPinMatches(body.hiSecPin);
            if (!pin.ok) {
              res.statusCode = 403;
              res.setHeader("content-type", "application/json; charset=utf-8");
              res.setHeader("cache-control", "no-store");
              res.end(JSON.stringify({ ok: false, error: pin.error, keyRetained: false, enabled: false }));
              return;
            }
          }
          const result = await handleRemoteRequest({
            method,
            body,
            loopback: isLoopback(req),
            hostTrusted: requestHostTrusted(req),
            installRole: installRoleName,
            sessionLive: actor.sessionLive,
            sessionRole: actor.sessionRole,
            sessionExpired: actor.sessionExpired,
            platform: process.platform,
            stateDir: remoteStateDir,
            port,
            lan: lanInfo(port),
          });
          body.apiKey = "";
          res.statusCode = result.status;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify(result.body));
          return;
        }

        if (url.pathname === "/__desktop/hisec-check" && method === "POST") {
          if (!requestHostTrusted(req)) {
            res.statusCode = 403;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "Not allowed" }));
            return;
          }
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          let body = {};
          try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { body = {}; }
          const pin = await hiSecPinMatches(body.hiSecPin);
          res.statusCode = pin.ok ? 200 : 403;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify(pin));
          return;
        }

        if (url.pathname === "/__desktop/tailscale" && (method === "GET" || method === "POST")) {
          const chunks = [];
          if (method === "POST") {
            for await (const chunk of req) chunks.push(chunk);
          }
          let body = {};
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          } catch {
            body = {};
          }
          const actor = hostActor(req);
          const gate = hostMayConfigure({
            loopback: isLoopback(req),
            hostTrusted: requestHostTrusted(req),
            installRole: installRoleName,
            sessionLive: actor.sessionLive,
            sessionRole: actor.sessionRole,
            sessionExpired: actor.sessionExpired,
          });
          const result = await handleTailscaleRequest({
            method,
            body,
            allowed: gate.ok,
            stateDir: remoteStateDir,
          });
          res.statusCode = result.status;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify(result.body));
          return;
        }

        const filePath = method === "GET" || method === "HEAD" ? tryStatic(url.pathname) : null;
        if (filePath) {
          res.statusCode = 200;
          res.setHeader("content-type", MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream");
          const staticType = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
          const staticCache = url.pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
          res.setHeader("cache-control", staticCache);
          if (method === "HEAD") {
            res.end();
            return;
          }
          const zipped = gzippedStatic(req, filePath, path.extname(filePath));
          if (zipped) {
            sendGzippedStatic(res, zipped.packed, staticType, staticCache);
            return;
          }
          fs.createReadStream(filePath).pipe(res);
          return;
        }

        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (value == null) continue;
          headers.set(key, Array.isArray(value) ? value.join(", ") : String(value));
        }
        if (!headers.has("host")) headers.set("host", `${HOST}:${port}`);

        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const bodyBuf = Buffer.concat(chunks);
        const request = new Request(url.href, {
          method,
          headers,
          body: method === "GET" || method === "HEAD" ? undefined : bodyBuf,
        });
        const response = await handler.fetch(request, {});
        res.statusCode = response.status;
        response.headers.forEach((value, key) => {
          if (key === "transfer-encoding") return;
          res.setHeader(key, value);
        });
        const out = Buffer.from(await response.arrayBuffer());
        res.end(out);
      } catch (err) {
        if (res.headersSent || res.writableEnded) return;
        res.statusCode = 500;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        console.error("[sjmr] request failed:", err instanceof Error ? err.stack || err.message : String(err));
        recordError(`request ${String(req.method || "")} ${String(req.url || "").split("?")[0].slice(0, 120)}`, err);
        res.end("Something went wrong on the server. Please try again.");
      }
    });
    // Fix 283: the default keep-alive of Node is 5 s, so a browser or the VPN forwarder that kept a connection a little longer met a closed
    // socket (a failed request on a slow link). 65 s is longer than the forwarder's 30 s idle time, so the host never closes first.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 70_000;
    server.on("error", reject);
    server.listen(port, BIND, () => resolve(server));
  });
}

let instanceLock = null;
try {
  const existing = await findExistingBooksPort(BASE_PORT, 12);
  if (existing) {
    console.log("SJMR Accounting is already running on this PC.");
    process.exit(0);
  }
  instanceLock = await acquireInstanceLock();
} catch (err) {
  if (err instanceof AlreadyRunningError || (err && err.code === "ALREADY_RUNNING")) {
    console.log("SJMR Accounting is already running on this PC.");
    process.exit(0);
  }
  throw err;
}
// Fix 848: known from the first moment, so a start that hangs can be ended by the window (before, only after the books were ready).
try { fs.writeFileSync(pidFile, String(process.pid), "utf8"); } catch { /* written again when the books are ready */ }

/**
 * Fix 848: a start that failed ENDS this process, with the reason in the log. Before, the error was only logged and the process stayed
 * alive without a port: the window waited 5 minutes at 75%, and the next start could not begin because the lock was still held.
 */
async function startFailed(err) {
  const text = String(err?.message || err).replace(/\s+/g, " ").slice(0, 500);
  console.error(`[${new Date().toISOString()}] start failed:`, err?.stack || err);
  recordError("start failed", err);
  console.error(`[startup] failed code=${String(err?.code || "-").replace(/[^\w-]/g, "")} message=${text}`);
  await Promise.race([closeBooks().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 5000))]);
  try { fs.unlinkSync(pidFile); } catch { /* not there */ }
  process.exit(5);
}

try {
  await applyGuardAction(dataRoot);
  await initBooks(dataRoot);
} catch (err) {
  if (err && (err.code === "BOOKS_MISSING" || err.code === "BOOKS_DAMAGED") && err.problem) {
    // Books that were open here before are gone. Say so, write the notice the window reads, and stop: no new empty books.
    writeMissingNotice(dataRoot, err.problem);
    console.error(err.message);
    process.exit(4);
  }
  await startFailed(err);
}
let protection;
let port = BASE_PORT;
let server;
try {
  protection = protectionApi(dataRoot);
  startProtectionLoops(dataRoot);
  setTimeout(() => void preparePdfLibrary(userQuietMs), 60_000).unref();
  ensureLanTimeZone();
  // Fix 848: Windows may RESERVE a block of ports (Hyper-V, WSL, Docker): EACCES, not "in use". Then the next ones, then ports far away.
  for (const candidate of startPorts(BASE_PORT)) {
    try {
      server = await listen(candidate);
      port = candidate;
      break;
    } catch (err) {
      if (!err || (err.code !== "EADDRINUSE" && err.code !== "EACCES")) throw err;
      console.log(`[startup] port ${candidate} cannot be used (${err.code}), trying the next one`);
    }
  }
  if (!server) throw Object.assign(new Error("No local port is free for SJMR Accounting. Restart the PC and open SJMR again."), { code: "NO_PORT" });
} catch (err) {
  await startFailed(err);
}
if (port !== BASE_PORT) console.log(`[startup] SJMR uses port ${port} instead of ${BASE_PORT}. Other PCs and phones need the new address until port ${BASE_PORT} is free again.`);
const wafeqSupplierReceipt = startWafeqSupplierReceipt(dataRoot, readBuildInfo(root).version);

function cleanup() {
  try {
    fs.unlinkSync(readyFile);
  } catch {
    /* ignore */
  }
  try {
    fs.unlinkSync(pidFile);
  } catch {
    /* ignore */
  }
}

let exiting = false;
async function gracefulExit() {
  if (exiting) return;
  exiting = true;
  try {
    if (server) {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 2000);
        server.close(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  } catch {
    /* ignore */
  }
  try {
    wafeqSupplierReceipt?.close();
    await closeBooks();
  } catch {
    /* ignore */
  }
  try {
    if (instanceLock && typeof instanceLock.release === "function") {
      await instanceLock.release();
    }
  } catch {
    /* ignore */
  }
  instanceLock = null;
  cleanup();
  process.exit(0);
}


const lan = lanInfo(port);
fs.writeFileSync(pidFile, String(process.pid), "utf8");
fs.writeFileSync(readyFile, String(port), "utf8");
// Community Edition: anonymous install count (off unless the person turned it on; see install-count.mjs for exactly what is sent).
startInstallCount({ root, dataRoot, version: readBuildInfo(root).version });
process.on("exit", cleanup);
process.on("SIGINT", () => {
  void gracefulExit();
});
process.on("SIGTERM", () => {
  void gracefulExit();
});
process.on("SIGHUP", () => {
  void gracefulExit();
});
console.log(`SJMR Accounting ready at http://${HOST}:${port}/`);
// Fix 168: look for a program update 3 minutes after start and then every 12 hours (a quiet question to the licence server; nothing is downloaded or installed by itself)
for (const t of [setTimeout(() => void updater.check().catch(() => undefined), 3 * 60_000), setInterval(() => void updater.check().catch(() => undefined), 12 * 60 * 60_000)]) if (typeof t.unref === "function") t.unref();
// Community Edition: the WhatsApp helper is never started.
if (lan.urls.length) {
  console.log(`LAN other PCs: ${lan.urls.join("  ")}`);
}
