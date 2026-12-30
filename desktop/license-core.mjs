// SJMR Accounting Community Edition: there is no licence activation, licence server or signed licence file.
// Every install gets the same fixed Free licence: posting is always allowed, up to 5 office client PCs or phones on the LAN,
// up to 5 companies, and the Free modules below.
// The export names match the paid edition so the callers stay the same; the network and signing parts do nothing here.
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Modules of the Community Edition. Office LAN (network) is included; VPN (Tailscale integration), WhatsApp, Google Drive cloud backup and COH Excel are paid-edition only.
 *  Both databases are included: the built-in one, and PostgreSQL from the package that Free setup carries (built from the official
 *  PostgreSQL download with a pinned SHA-256, see desktop/native-binaries.mjs). */
export const FREE_MODULES = Object.freeze([
  "licenceV2", "licenceV3", "licenceV4", "licenceV5", "licenceV6", "licenceV7", "licenceV8", "licenceV9",
  "invoices", "deliveryNotes", "proformas", "quotations", "receipts", "creditNotes", "debitNotes", "customers", "vendors",
  "vendorPayments", "purchases", "purchaseOrders", "inventory", "accounts", "journals", "jobs", "pdc", "chequePrint", "reports",
  "employees", "timesheets", "advances", "payroll", "employeePayments", "settings", "invoiceDesign", "database", "backup", "logs",
  "users", "pos", "barcode", "yearEnd", "gstReturns", "inventoryAdjustments", "companies", "taxSettings", "manufacturingApprove",
  "manufacturingPost", "manufacturingUnbuild", "einvoiceSend", "einvoiceUnlock", "bulkEdit", "pettyCash",
  "countryAE", "countryIN", "countryGEN", "einvoiceAE", "einvoiceIN", "einvAigentrix", "einvAzdan", "einvAzdanDev",
  "adminJournalEdit", "postgresEngine", "manufacturing", "supplierEinvoices", "businessHealth", "expenseEntry",
  "companyDelete", "pgMove", "network",
]);

/** Office client PCs and phones signed in at the same time (the main PC does not count). */
export const FREE_MAX_CLIENTS = 5;
/** Companies on one main PC. */
export const FREE_MAX_COMPANIES = 5;

/** The fixed Free licence state (same shape as a paid licence state). */
export function freeLicenseState() {
  return {
    state: "active",
    free: true,
    canPost: true,
    maxClients: FREE_MAX_CLIENTS,
    maxCompanies: FREE_MAX_COMPANIES,
    modules: [...FREE_MODULES],
    expiresAt: null,
    trialEndsAt: null,
    nextCheckAt: null,
    offlineUntil: null,
  };
}

function emptyDoc() {
  return { token: null, lastSeen: null, revoked: false, failures: 0, retryAt: null, netRev: 0 };
}

export function canonicalPayload(payload) {
  return JSON.stringify(payload ?? null);
}

export function readInstallId(dir) {
  if (!dir) return "";
  const file = path.join(dir, "install.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof parsed.installId === "string") return parsed.installId;
  } catch {
    /* missing or unreadable: create once below */
  }
  if (fs.existsSync(file)) return "";
  const installId = crypto.randomUUID();
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(file, JSON.stringify({ installId }) + "\n", { flag: "wx", mode: 0o600 });
    return installId;
  } catch (err) {
    if (err && err.code === "EEXIST") return readInstallId(dir);
    throw err;
  }
}

function readMachineGuid() {
  if (process.platform !== "win32") return "";
  try {
    const out = execFileSync("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], { encoding: "utf8", windowsHide: true });
    const match = String(out).match(/MachineGuid\s+REG_SZ\s+(\S+)/);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

/** 64 hex, or "" when this is not Windows or the MachineGuid cannot be read. */
export function machineHash(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== "win32") return "";
  const guid = String((options.readMachineGuid || readMachineGuid)() || "").trim();
  if (!guid) return "";
  return crypto.createHash("sha256").update(`sjmr-free:${guid}`).digest("hex");
}

// No signed licences in the Community Edition: nothing verifies, nothing is fetched, nothing is pushed.
export function loadKeys() { return { keys: [] }; }
export function verifyToken() { return null; }
export function explainTokenProblem() { return "The Community Edition does not use licence files."; }
export function savedDevRev() { return 0; }
export function applyDevSec() { return false; }
export function netCmdOk() { return false; }
export function preferNewerNet(incoming) { return incoming; }
export function openSealedLicenceFile() { return null; }
export function isSealedLicenceFile() { return false; }
export function readLicenceFile() { return { ok: false, error: "The Community Edition does not use licence files." }; }
export function isOfflineLicence() { return false; }
export function onlineCheckWanted() { return false; }
export function offlineCheckBody() { return {}; }
export function applyOfflineCheck(doc) { return { doc, changed: false }; }
export function verifyOfflineUnlock() { return false; }
export function pendingNetAck() { return null; }
export function licenseRefreshBody() { return {}; }
export function pushTopic() { return ""; }
export function pushAllowed() { return false; }
export function pushWaitMs() { return 0; }
export function pushVerdict() { return { action: "ignore" }; }
export function considerPush() { return { action: "ignore" }; }
export function pushShouldConnect() { return false; }
export function notePush(doc) { return doc; }
export function nextCheckAt() { return null; }
export function evaluateLicense() { return freeLicenseState(); }
export function refreshDecision() { return { refresh: false }; }
export function retryDelayMs() { return 0; }
export function interpretStatus() { return { kind: "ignore" }; }
export function applyRemote(doc) { return { doc, revoked: false }; }
export async function startupRefresh(doc) { return { doc, state: freeLicenseState(), changed: false }; }
export function readModuleOff() { return []; }
export function readModuleOn() { return []; }
export function writeModuleOff() { return []; }
export function writeModuleOn() { return []; }

export function openLicense(dir) {
  return {
    dir,
    keys: { keys: [] },
    installId() { return readInstallId(dir); },
    machineHash() { return machineHash(); },
    verify() { return null; },
    read() { return emptyDoc(); },
    write() {},
    saveToken() {},
    clearToken() {},
    moduleOff() { return []; },
    setModuleOff() { return []; },
    moduleOn() { return []; },
    setModuleOn() { return []; },
    offlineUnlock() { return null; },
    offlineUnlocked() { return false; },
    saveOfflineUnlock() {},
    licenseState() { return freeLicenseState(); },
    licenseStateBase() { return freeLicenseState(); },
    refreshDecision() { return { refresh: false }; },
  };
}
