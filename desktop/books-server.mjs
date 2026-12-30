import { renameLegacyBackupTables } from "./legacy-names.mjs";
import { assertYearEndBackup } from "./year-end-validate.mjs";
import { adminMayDeleteCompanies, countryAllowed, COUNTRY_NOT_LICENSED, moduleAllowed, permissionAllowed, pgMoveAllowed, postgresAllowed } from "./licence-modules.mjs";
import { createParkStore, normalizeRemember, rememberUpdate, staffFingerprint } from "./sign-in-memory.mjs";
import { readSafetyCopy, writeSafetyCopyFile } from "./safety-copy-file.mjs";
import { clearSnapshot, gzipFile, snapshotFile } from "./books-snapshot.mjs";
import { NO_REQUEST_ROW } from "./save-requests.mjs";
import { persistYearEndBackup } from "./year-end-backup.mjs";
import { ensureFeatureTables } from "./feature-schema.mjs";
import { clearPrepareProblem, healSchema, healStatements, notePrepareProblem, readPrepareProblems, refreshStatistics, withPrepareProblems } from "./schema-heal.mjs";
import { findListedCopy, swapInCopy, recoverCopySwap } from "./db-repair-restore.mjs";
import { bodyLimitFor, sendJson } from "./server-gate.mjs";
import { hostTokenMatches, defaultOpenCommand } from "./pdf-delivery.mjs";
import { spawn as spawnDetached } from "node:child_process";
import { clientAddress, requestIsLoopback as vpnRequestIsLoopback, viaVpnProxy } from "./vpn-proxy.mjs";
import { booksSqlAllowed, importBooksAllowed } from "./remote-access-validation.mjs";
import { FAIL_LIMIT, attemptLocked, noteAttempt } from "./attempt-lock.mjs";
import { superAdminSessionProof, licenceHiSecPath } from "./superadmin-security-store.mjs";
import { freeLicenseState, openLicense, readInstallId } from "./license-core.mjs";
import { createBooksSync, handleSyncRoute } from "./books-sync.mjs";
import { nextAutoSignout, nextLan, readHisecSelfOn, readUpdatePopupOn, readVpnConfigSelfOn, uiResult } from "./net-cmd.mjs";
import { readClientModeSwitchOn } from "./client-mode.mjs";
import { readOwnerNet, writeOwnerNet } from "./owner-net.mjs";
import { logSqlWrite, sqlWriteKind, staffSqlGuard } from "./sql-guard.mjs";
import { createChequeEngine } from "./cheque-engine.mjs";
import { roPictureStore, roPictureFolder } from "./ro-pictures.mjs";
import { createFnHost } from "./server-fns-host.mjs";
import { createBillScanner, readBillScanningOn } from "./bill-scanning.mjs";
import { createEInvoiceProvider, PROVIDER_MODULE } from "./einvoice-provider.mjs";
import { startWafeqWebhook } from "./wafeq-inbound-webhook.mjs";
import { createGstEinvoice } from "./gst-einvoice.mjs";
import {
  BooksMissingError,
  booksMissingProblem,
  clearMissingNotice,
  copyDue,
  dropBooksMarker,
  forgetBooksMarker,
  listSafetyCopies,
  noteCopyResult,
  pruneSafetyCopies,
  readMissingNotice,
  readProtection,
  recordBooksMarker,
  restorableCopy,
  safetyCopyName,
  safetyFolder,
  takeGuardAction,
  writeProtection,
} from "./books-protection.mjs";
import { applyLock, currentWindowsUser, removeLock } from "./books-lock.mjs";
import { provisionTestNativeCompany, noteTestNativeOpen } from "./native-test-mode.mjs";
import { makeNativeSafetyCopy, checkNativeCompany, repairNativeCompany, listNativeCopies } from "./native-backup.mjs";
import { BooksDamagedError, checkCompanies, copyTime, damagedProblem, looksTransient, healBooksFolder, repairDamagedBooks } from "./books-rescue.mjs";
import { CHECKPOINT_TIMING, baselineFilesAsync, baselineMarker, clearBaselineAttempts, clearBaselineMarker, noteBaselineAttempt, preparingAnswer, diskStopError, diskStopped, diskStopReason, diskUncertainError, sqlChangesBooks, testRunSkipsFlush, writeBaselineMarker } from "./books-flush.mjs";
import { createEngine, enginePaths } from "./books-engine-interface.mjs";
import { companyRoomDecision, effectiveCompanyLimit } from "./engine-limits.mjs";
import { createPgPackage, pgPackageRequest } from "./pg-package.mjs";
import { runPcCheck } from "./pc-check.mjs";
import { openPlan, readDescriptor, writeDescriptor, logMigrationEvent, compareVersions, nativeConnection, companyDirFor, recoverUnfinishedMove, assertDatabaseUnshared } from "./storage-descriptor.mjs";
import { deleteCompanyData, listDeletedCompanies, purgeDeletedCompany } from "./company-delete.mjs";
import { copiesSummary, folderSize, readClusterInfo, serviceInfo, NATIVE_DEFAULT_PORT } from "./db-dev-status.mjs";
import { engineForNewCompany, nativeEnabled } from "./install-engine.mjs";
import { requestNativeCompanyDb } from "./native-company-db.mjs";
import { requestNativeMaintenance } from "./native-maintenance.mjs";
import { cliLogMark, readNativeProgress } from "./native-cli-log.mjs";
import { checkNativeReady } from "./native-preflight.mjs";
import { planNativeUpdate } from "./native-updater-plan.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { waitForNativeOpen } from "./native-wait.mjs";
import { COMPANY_SWITCH_KEY, applyCompanySwitchItems, applyPendingSwitches, companySwitchState } from "./vat-line-switch.mjs";

// Fix 165: the program build id (from static/sjmr-desktop.json) lets the book-preparing steps run once per build, and a
// "[startup]" line in the program log says how long each start-up step took.
try {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of [["static", "sjmr-desktop.json"], ["sjmr-desktop.json"]]) {
    const file = path.join(here, ...rel);
    if (!fs.existsSync(file)) continue;
    const commit = String(JSON.parse(fs.readFileSync(file, "utf8")).commit || "").trim();
    if (commit) globalThis.__SJMR_BUILD__ = commit;
    break;
  }
} catch {
  /* no build id: the books are prepared at every start, as before */
}
export function startupLog(step, startedAt) {
  try {
    console.log(`[startup] ${step} ${Date.now() - startedAt}ms`);
  } catch {
    /* log only */
  }
}
let lastWriteAt = 0;
let lastUserAt = 0;
/**
 * Fix 955: questions a window asks by itself, on a timer. Before, they counted as work: an open window asked something at least every 15
 * seconds, so the books were never "quiet for 20 seconds" and every safety copy was forced into the middle of the work.
 */
const TIMER_ACTIONS = new Set([
  ...NO_REQUEST_ROW,
  "masters.getMe", "books-sync.syncPending", "dashboard-tasks.listDashboardReminders", "dashboard-tasks.getDashboardVatQuarters", "einvoice-inbox.listInbox",
]);
function noteUserAction(name = "") {
  if (!TIMER_ACTIONS.has(name)) lastUserAt = Date.now();
}
/** How long nobody has clicked, typed or saved anything, on this PC or another one. */
export function userQuietMs(now = Date.now()) {
  return now - lastUserAt;
}
/** The windows report typing and clicking at most every 30 seconds, so a shorter silence says nothing. */
export const USER_QUIET_MS = 45_000;
/** True while a save, backup, restore or company switch holds the books (Fix 168: an update is not started then). */
export function booksBusy() {
  return Boolean(switching || txSession || pgInTx || pumping || queue.length);
}

/** A statement that stores or removes rows. A read, a begin and a commit do not count as another PC posting. */
export function sqlWritesRows(text) {
  const s = String(text || "").trim().replace(/^\(+/, "");
  return /^(insert|update|delete|merge|truncate|create|alter|drop|copy|grant|revoke)\b/i.test(s);
}

/** What the main PC's timed backup asks before it starts. Busy means a save is in progress right now. */
export function booksQuiet() {
  return { busy: booksBusy(), lastWriteAt };
}

const TABLES = [
  "expense_entry_groups", "expense_entry_preferences",
  "year_end_config", "year_end_guard",
  "dashboard_preferences",
  "user_preferences",
  "dashboard_reminders",
  "dashboard_reminder_events",
  "dashboard_alert_receipts",
  "dashboard_vat_submissions",
  "staff_users",
  "settings",
  "accounts",
  "customers",
  "suppliers",
  "items",
  "item_units",
  "employees",
  "company_holidays",
  "places_of_supply",
  "tax_rates",
  "tax_groups",
  "inventory_categories",
  "inventory_units",
  "cheque_templates",
  "cheque_writer_settings",
  "keyboard_shortcuts",
  "whatsapp_settings",
  "barcode_label_presets",
  "tally_maps",
  "cwv_maps",
  "audit_logs",
  "developer_actions",
  "bulk_edit_runs",
  "price_lists",
  "price_list_items",
  "repeat_invoices",
  "repeat_invoice_runs",
  "payment_reminders",
  "employee_leaves",
  "staff_provisions",
  "employee_settlements",
  "employee_settlement_recoveries",
  "bank_recons",
  "bank_lines",
  "bank_ticks",
  "bank_rules",
  "petty_cash_people",
  "petty_cash_entries",
  "petty_cash_posts",
  "petty_cash_controls",
  "coh_send_log",
  "document_creators",
  "gst_doc_extra",
  "einvoice_inbox",
  "cloud_backup_log",
  "purchases",
  "purchase_orders",
  "quotations",
  "proformas",
  "invoices",
  "receipts",
  "vendor_payments",
  "debit_notes",
  "purchase_items",
  "purchase_order_items",
  "quotation_items",
  "proforma_items",
  "credit_notes",
  "credit_note_items",
  "invoice_items",
  "delivery_notes",
  "delivery_note_items",
  "vouchers",
  "expense_entry_requests",
  "save_requests",
  "tax_return_settlements",
  "tax_return_payments",
  "tax_return_adjustments",
  "party_balance_fixes",
  "party_import_batches",
  "voucher_lines",
  "stock_movements",
  "stock_layers",
  "stock_alloc",
  "stock_shortages",
  "stock_shortage_settles",
  "inventory_adjustments",
  "inventory_adjustment_lines",
  "manufacturing_boms", "manufacturing_bom_lines", "manufacturing_operations", "manufacturing_operation_lines",
  "stock_value_events",
  "vendor_payment_allocations",
  "receipt_allocations",
  "payroll_runs",
  "employee_timesheets",
  "employee_advances",
  "employee_payments",
  "payroll_run_lines",
  "advance_recoveries",
  "tally_imports",
  "tally_import_vouchers",
  "cwv_imports",
  "cwv_import_rows",
  "quickbooks_imported_docs",
  "cwv_line_units",
  "asset_dep_conversions",
  "whatsapp_messages",
  "pos_sale_requests",
  "barcode_print_log",
  "jobs",
  "job_retired_nos",
  "job_variations",
  "job_hours",
  "job_billing",
  "job_billing_archive",
  "document_tax",
  "year_end_legacy", "year_end_runs", "year_end_periods",
];
const DELETE_ORDER = [...TABLES].reverse();
const TABLE_OK = new Set(TABLES);

let pg = null;
// Fix 223: set while the safety baseline flushes the books files in small steps.
let preparing = { active: false, done: 0, total: 0, abort: false };
// Set while migrations and feature columns run at open. Those ALTER TABLE settings statements take an exclusive lock.
// A status read of settings waits behind all of them (about 20 s after a restored company). Do not issue that read until they finish.
let schemaBusy = false;
let engineOptions = null;
let engineInThread = false;
let rootDir = "";
let txSession = null;
let txUntil = 0;
let txHeldSince = 0;
// Every session whose transaction the 30 second limit cancelled, with the time. Its late statements are refused until it
// sends a rollback or a new begin (Fix 99: remembering one session let an earlier one slip through and write outside its save).
const cancelledTx = new Map();
const CANCELLED_TX_KEEP_MS = 10 * 60 * 1000;
let pgInTx = false;
let checkpointTimer = null;
let idleCheckpoint = null;
let licenseTimer = null;
const queue = [];
const perfRows = [];
let settingsNameAt = 0;
/** Fix 182: the folder of the books that are open now ("" while none is open). */
let openBooksDir = "";
// Phase 5 (Plan v3 4.2, 8.3, 10): what the open company is stored in, read from its storage descriptor at open.
let openEngine = "pglite";
// The user cap of the actions asks which engine the open books use (engine-limits.ts in the app code).
globalThis.__sjmrEngine = () => openEngine;
// Size of the open standard-database books on disk for the "large books" advice on the dashboard (cached 15 minutes; PostgreSQL is not measured).
let booksBytesCache = { at: 0, dir: "", bytes: 0 };
globalThis.__sjmrBooksBytes = async () => {
  if (openEngine === "native" || !openBooksDir) return 0;
  const now = Date.now();
  if (booksBytesCache.dir === openBooksDir && now - booksBytesCache.at < 15 * 60 * 1000) return booksBytesCache.bytes;
  const bytes = folderSize(openBooksDir, 50000).bytes;
  booksBytesCache = { at: now, dir: openBooksDir, bytes };
  return bytes;
};
let openDescriptor = null;
let openCompanyDir = "";
let openNativeConn = null;
let migrationFreeze = null;
let settingsNameValue = "";
let pumping = false;
let closing = false;
let switching = false;
const COMPANY_SWITCH_SQL = "The company is changing. Nothing was saved.";
const TX_LOCK_MS = 30_000;

/** Savepoint rollback must not look like the end of the transaction. */
export function classifySql(text) {
  const s = String(text || "").trim();
  if (/^rollback\s+to\b/i.test(s)) return "savepoint-rollback";
  if (/^release\s+savepoint\b/i.test(s)) return "savepoint-release";
  if (/^(begin|start\s+transaction)\b/i.test(s)) return "begin";
  if (/^(commit|rollback)\b/i.test(s)) return "end";
  if (s === "__CHECKPOINT__") return "checkpoint";
  return "query";
}

export function viewerSqlAllowed(text) {
  const kind = classifySql(text);
  if (kind === "begin" || kind === "end" || kind === "savepoint-rollback" || kind === "savepoint-release") return true;
  return /^(select|savepoint)\b/i.test(String(text || "").trim().replace(/^\(+/, ""));
}

export const LICENCE_READONLY = "Licence required. The books are read-only. Open About → Licence.";

function noneLicense() {
  return {
    state: "none",
    canPost: false,
    maxClients: 0,
    maxCompanies: 0,
    modules: null,
    expiresAt: null,
    trialEndsAt: null,
    nextCheckAt: null,
    offlineUntil: null,
  };
}

let licenseSnapshot = noneLicense();

export function currentLicense() {
  return licenseSnapshot;
}

/** This PC's signed licence identity (install id + licence id) for the licence server; null for a trial or an unsigned file. */
function licenceIdentityForServer() {
  try {
    const dir = String(process.env.SJMR_LICENSE_DIR || "").trim();
    if (!dir) return null;
    const keysFile = String(process.env.SJMR_LICENSE_KEYS_FILE || "").trim();
    const store = openLicense(dir, keysFile ? { keysFile } : {});
    const token = store.read()?.token;
    const payload = token?.payload;
    if (!payload || payload.licenseId == null || payload.licenseId === "" || !payload.installId || !store.verify(token)) return null;
    return { installId: String(payload.installId), licenseId: String(payload.licenseId) };
  } catch {
    return null;
  }
}

/**
 * Before the PostgreSQL program files are replaced: no save may be running, new saves and company changes are paused (423 "Books are being
 * moved") until the update or its rollback has finished, and the open company gets a fresh safety copy. Returns { ok: true, release } - the
 * caller runs `release` in a finally. Pre-merge review finding 3: the old check looked at "busy" once and let saves start during the Windows
 * permission prompt and the service stop.
 */
export async function beforePgUpdate() {
  if (booksBusy()) return { ok: false, error: "The books are busy. Try again in a minute." };
  if (migrationFreeze) return { ok: false, error: "Another books operation is running. Try again in a minute." };
  let frozen = false;
  if (pg) {
    try { await quiesceForMigration({ timeoutMs: 5000, actor: "postgresql package update", markDescriptor: false }); frozen = true; }
    catch (err) { return { ok: false, error: `The books could not be paused for the update (${String(err && err.message || "error").slice(0, 100)}). Nothing was changed.` }; }
  }
  const release = async () => {
    if (!frozen) return;
    frozen = false;
    // The database service was stopped and started; the first query lets the engine reconnect before saving is allowed again. When it does NOT
    // answer, saving stays paused: reopening writes on a database that cannot be reached is the unsafe choice.
    let healthy = true;
    try { if (pg) await pg.query("select 1"); } catch (err) { healthy = false; console.error("[books] reconnect after the PostgreSQL update:", err instanceof Error ? err.message : err); }
    if (healthy) releaseMigrationFreeze({ actor: "postgresql package update" });
    else if (migrationFreeze) migrationFreeze = { ...migrationFreeze, actor: "postgresql package update: the database did not answer" };
  };
  try {
    const { config } = readProtection(rootDir || dataRoot());
    const kept = await makeSafetyCopy(safetyFolder(rootDir || dataRoot(), config), openCompanyId(), config.copyKeep);
    if (kept && kept.ok === false && !/not open/i.test(String(kept.error || ""))) { await release(); return { ok: false, error: `A safety copy of your books could not be made first (${kept.busy ? "the books are busy" : (kept.error || "no copy")}). Nothing was changed.` }; }
  } catch (err) {
    await release();
    return { ok: false, error: `A safety copy of your books could not be made first (${String(err && err.message || "error").slice(0, 120)}). Nothing was changed.` };
  }
  return { ok: true, release };
}

let pgPackager = null;
/** The PostgreSQL package controller (Database engine card): one per program run, created when first asked for. */
function pgPackage() {
  if (!pgPackager) {
    pgPackager = createPgPackage({
      api: process.env.SJMR_LICENSE_API || "",
      licence: licenceIdentityForServer,
      dir: path.join(dataRoot(), "updates"),
      installDir: path.dirname(process.execPath),
      root: dataRoot(),
    });
  }
  return pgPackager;
}

export function rememberLicense(state) {
  licenseSnapshot = state && typeof state === "object" ? state : noneLicense();
  return licenseSnapshot;
}

// A throw-away child process (the steps of a company move) works on scratch books with its own fixed licence. The licence watch below reads
// the licence folder every minute; in such a child it replaced the fixed licence by "no licence", so a move that took longer than a minute
// was refused with "Licence required. The books are read-only" (a test PC, 2026-11-05, after 4 minutes). A pinned licence is never replaced.
let licensePin = null;
export function pinLicense(state) {
  licensePin = state && typeof state === "object" ? state : null;
  if (licensePin) licenseSnapshot = licensePin;
  return licenseSnapshot;
}

export function readLicenseSnapshot(now) {
  if (licensePin) { licenseSnapshot = licensePin; return licenseSnapshot; }
  // Community Edition: every install has the same fixed Free licence (office LAN for 5 client devices, 5 companies, Free modules, posting allowed).
  licenseSnapshot = freeLicenseState();
  return licenseSnapshot;
}

export function startLicenseWatch() {
  readLicenseSnapshot();
  if (licenseTimer) return;
  const everyMs = Math.max(50, Number(process.env.SJMR_LICENSE_WATCH_MS) || 60_000); // the variable is for tests only
  licenseTimer = setInterval(() => {
    readLicenseSnapshot();
  }, everyMs);
  if (typeof licenseTimer.unref === "function") licenseTimer.unref();
}

export function publicLicenseView(state = currentLicense()) {
  const src = state || noneLicense();
  return {
    state: src.state || "none",
    canPost: src.canPost === true,
    modules: Array.isArray(src.modules) || src.modules === null ? src.modules : null,
    ...(Array.isArray(src.moduleOff) && src.moduleOff.length ? { moduleOff: src.moduleOff } : {}),
    ...(Array.isArray(src.moduleOn) && src.moduleOn.length ? { moduleOn: src.moduleOn } : {}),
    maxClients: Number(src.maxClients) || 0,
    maxCompanies: Number(src.maxCompanies) || 0,
    expiresAt: src.expiresAt || null,
    trialEndsAt: src.trialEndsAt || null,
    nextCheckAt: src.nextCheckAt || null,
    offlineUntil: src.offlineUntil || null,
  };
}

export function licenseSqlAllowed(text) {
  if (viewerSqlAllowed(text)) return true;
  const s = String(text || "").trim().replace(/^\(+/, "");
  if (/^create\b[\s\S]*\bif\s+not\s+exists\b/i.test(s)) return true;
  if (/^alter\s+table\b[\s\S]*\badd\s+column\b[\s\S]*\bif\s+not\s+exists\b/i.test(s)) return true;
  return false;
}

/**
 * The long operations (a move to PostgreSQL, a go back) write books. When the licence does not allow saving (missing, expired, not verified),
 * they are refused BEFORE anything starts: no safety copy, no Windows prompt, no minutes of waiting. `what` says what did not start.
 */
export function licenceMustAllowWrites(what = "Nothing was started", state = currentLicense()) {
  if (state && state.canPost === true) return;
  throw Object.assign(new Error(`${LICENCE_READONLY} ${what}. Nothing was changed.`), { code: "LICENCE_REQUIRED" });
}

export function reviewLicenseSql({ canPost, text }) {
  if (canPost) return { ok: true };
  if (licenseSqlAllowed(text)) return { ok: true };
  return { ok: false, error: LICENCE_READONLY };
}

function loopbackIp(ip) {
  const raw = String(ip || "").replace(/^::ffff:/, "");
  return raw === "127.0.0.1" || raw === "::1";
}

function seatKey(device, address) {
  const id = String(device || "");
  if (id) return id;
  return `ip:${String(address || "")}`;
}

export function normalizeAutoSignout(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const hours = Number(source.hours);
  return {
    enabled: source.enabled === false ? false : true,
    hours: Number.isInteger(hours) && hours >= 1 && hours <= 24 ? hours : 12,
  };
}

export function validTimeZone(name) {
  const zone = String(name || "").trim();
  if (!zone || zone.length > 80) return "";
  try {
    Intl.DateTimeFormat("en-GB", { timeZone: zone }).format(0);
    return zone;
  } catch {
    return "";
  }
}

export function detectedTimeZone() {
  try {
    return validTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) || "Asia/Dubai";
  } catch {
    return "Asia/Dubai";
  }
}

/**
 * Community edition: the office LAN is OFF until an administrator turns it on (Network > LAN). Only that choice counts
 * (lanChosenAt): an older lan.json with enabled: true written at first start does not open the books to the network.
 */
export function lanChoiceOn(saved) {
  return Boolean(saved && saved.enabled === true && typeof saved.lanChosenAt === "string" && saved.lanChosenAt !== "");
}

export function readLanSettings() {
  const root = dataRoot();
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(root, "lan.json"), "utf8"));
    if (saved && typeof saved === "object" && typeof saved.enabled === "boolean") {
      return {
        enabled: lanChoiceOn(saved),
        lanChosenAt: lanChoiceOn(saved) ? saved.lanChosenAt : "",
        openPdfOnServer: Boolean(saved.openPdfOnServer),
        autoSignout: normalizeAutoSignout(saved.autoSignout),
        timeZone: validTimeZone(saved.timeZone),
        oneLoginPerUser: saved.oneLoginPerUser === false ? false : true,
        takeoverIdleMinutes: clampIdleMinutes(saved.takeoverIdleMinutes),
        rememberSignIn: normalizeRemember(saved.rememberSignIn),
      };
    }
  } catch {
    /* no saved choice yet */
  }
  return {
    enabled: false,
    lanChosenAt: "",
    openPdfOnServer: false,
    autoSignout: { enabled: true, hours: 12 },
    timeZone: "",
    oneLoginPerUser: true,
    takeoverIdleMinutes: 10,
    rememberSignIn: normalizeRemember(null),
  };
}

export function writeLanSettings(patch) {
  const next = { ...readLanSettings(), ...(patch || {}) };
  if (patch && typeof patch.enabled === "boolean") next.lanChosenAt = patch.enabled ? new Date().toISOString() : "";
  if (patch && Object.prototype.hasOwnProperty.call(patch, "timeZone")) {
    next.timeZone = validTimeZone(patch.timeZone) || detectedTimeZone();
  }
  const dir = dataRoot();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "lan.json"), JSON.stringify(next, null, 2));
  return next;
}

export function ensureLanTimeZone() {
  const file = path.join(dataRoot(), "lan.json");
  let missing = false;
  try {
    fs.accessSync(file);
  } catch {
    missing = true;
  }
  if (missing) {
    const timeZone = detectedTimeZone();
    writeLanSettings({ timeZone });
    return timeZone;
  }
  const current = readLanSettings().timeZone;
  if (current) return current;
  return writeLanSettings({ timeZone: detectedTimeZone() }).timeZone;
}

export function seatIdleMs(auto) {
  const cfg = normalizeAutoSignout(auto === undefined ? readLanSettings().autoSignout : auto);
  if (!cfg.enabled) return Infinity;
  return cfg.hours * 3600000;
}

export function autoSignoutUpdate(body, current) {
  const base = normalizeAutoSignout(current);
  const hasEnabled = Boolean(body) && Object.prototype.hasOwnProperty.call(body, "autoSignoutEnabled");
  const hasHours = Boolean(body) && Object.prototype.hasOwnProperty.call(body, "autoSignoutHours");
  if (!hasEnabled && !hasHours) return { ok: true, changed: false, autoSignout: base };
  const next = { ...base };
  if (hasEnabled) {
    if (typeof body.autoSignoutEnabled !== "boolean") return { ok: false, error: "Auto sign-out must be on or off." };
    next.enabled = body.autoSignoutEnabled;
  }
  if (hasHours) {
    const hours = body.autoSignoutHours;
    if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > 24) {
      return { ok: false, error: "Auto sign-out hours must be a whole number from 1 to 24." };
    }
    next.hours = hours;
  }
  return { ok: true, changed: true, autoSignout: next };
}

export function clampIdleMinutes(value) {
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 2 || minutes > 120) return 10;
  return minutes;
}

export function oneLoginUpdate(body, current) {
  const base = current && typeof current === "object" ? current : {};
  const hasOn = Boolean(body) && Object.prototype.hasOwnProperty.call(body, "oneLoginPerUser");
  const hasMinutes = Boolean(body) && Object.prototype.hasOwnProperty.call(body, "takeoverIdleMinutes");
  const kept = {
    oneLoginPerUser: base.oneLoginPerUser === false ? false : true,
    takeoverIdleMinutes: clampIdleMinutes(base.takeoverIdleMinutes),
  };
  if (!hasOn && !hasMinutes) return { ok: true, changed: false, ...kept };
  const next = { ...kept };
  if (hasOn) {
    if (typeof body.oneLoginPerUser !== "boolean") return { ok: false, error: "One sign-in per user must be on or off." };
    next.oneLoginPerUser = body.oneLoginPerUser;
  }
  if (hasMinutes) {
    const minutes = body.takeoverIdleMinutes;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 2 || minutes > 120) {
      return { ok: false, error: "Idle after minutes must be a whole number from 2 to 120." };
    }
    next.takeoverIdleMinutes = minutes;
  }
  return { ok: true, changed: true, ...next };
}

export function signInVia(ip, viaProxy) {
  if (viaProxy) return "Tailscale";
  const parts = String(ip || "").replace(/^::ffff:/, "").split(".");
  if (parts.length === 4 && parts[0] === "100") {
    const second = Number(parts[1]);
    if (second >= 64 && second <= 127) return "Tailscale";
  }
  return "LAN";
}

export function clientAppLabel(ua) {
  const text = String(ua || "");
  if (text.includes("Electron")) return "SJMR app";
  const browser = /Edg\//.test(text) ? "Edge"
    : /Chrome\//.test(text) ? "Chrome"
    : /Firefox\//.test(text) ? "Firefox"
    : /Safari\//.test(text) ? "Safari"
    : "Browser";
  const where = /Android/i.test(text) ? "Android"
    : /iPhone|iPad/i.test(text) ? "iPhone"
    : /Windows/i.test(text) ? "Windows"
    : /Mac OS X/i.test(text) ? "Mac"
    : "";
  return where ? `${browser} on ${where}` : browser;
}

function seatIdFor(sessionId) {
  return crypto.createHash("sha256").update(String(sessionId)).digest("hex").slice(0, 16);
}

export function clientLimitDecision({ sessions, deviceId, ip, loopback, maxClients, now = Date.now(), idleMs }) {
  if (loopback) return { ok: true };
  const windowMs = idleMs == null ? seatIdleMs() : idleMs;
  const devices = new Set();
  for (const row of Object.values(sessions || {})) {
    if (!row || row.logoutAt) continue;
    const last = Date.parse(row.lastSeen || row.loginAt || "") || 0;
    if (!last || (Number.isFinite(windowMs) && now - last > windowMs)) continue;
    if (loopbackIp(row.ip)) continue;
    devices.add(seatKey(row.device, row.ip));
  }
  const device = seatKey(deviceId, ip);
  if (devices.has(device)) return { ok: true };
  const max = Number(maxClients) || 0;
  if (devices.size >= max) {
    return { ok: false, error: `Client limit reached: SJMR Accounting Community allows ${max} office PCs or phones at the same time. Sign out another device first.` };
  }
  return { ok: true };
}

export function sensitiveBooksSql(text) {
  const s = String(text || "");
  if (/\bhi_sec_pin\b/i.test(s)) return true;
  if (/\bstaff_users\b/i.test(s) && /\b(insert|update|delete|alter|drop|truncate)\b/i.test(s)) return true;
  if (/\b(update|insert)\b/i.test(s) && /\b(password_hash|permissions)\b/i.test(s)) return true;
  if (/\bupdate\b[\s\S]*\bset\b[\s\S]*\brole\s*=/i.test(s)) return true;
  return false;
}

export function reviewBooksSql({ localTrusted, role, text, params }) {
  const sql = String(text || "");
  const writesStaff = /\bstaff_users\b/i.test(sql) && /\b(insert|update)\b/i.test(sql);
  const blob = writesStaff ? `${sql}\n${params == null ? "" : JSON.stringify(params)}` : "";
  if (writesStaff && /superadmin/i.test(blob)) return { ok: false, error: "Not allowed" };
  if (localTrusted) return { ok: true };
  const roleName = String(role || "").toUpperCase();
  const admin = roleName === "ADMIN" || roleName === "SUPERADMIN";
  if (roleName === "VIEWER" && !viewerSqlAllowed(text)) return { ok: false, error: "Not allowed" };
  if (!admin && /\bselect\b/i.test(String(text || "")) && /\b(password_hash|hi_sec_pin)\b/i.test(String(text || ""))) {
    return { ok: false, error: "Not allowed" };
  }
  if (!admin && sensitiveBooksSql(text)) return { ok: false, error: "Not allowed" };
  const guard = staffSqlGuard({ role: roleName, text });
  if (!guard.ok) return { ok: false, error: guard.error };
  return { ok: true };
}

export function stripSecretColumns(rows) {
  if (!Array.isArray(rows)) return rows;
  const seen = new WeakMap();
  const clean = value => {
    if (!value || typeof value !== "object" || value instanceof Date || ArrayBuffer.isView(value)) return value;
    if (seen.has(value)) return seen.get(value);
    const copy = Array.isArray(value) ? [] : {};
    seen.set(value, copy);
    for (const [key, child] of Object.entries(value)) {
      if (!/^(password_hash|hi_sec_pin)$/i.test(key)) Object.defineProperty(copy, key, { value: clean(child), enumerable: true, writable: true, configurable: true });
    }
    return copy;
  };
  return clean(rows);
}

/** Network sessions that are not Admin or SuperAdmin must not see password hashes or the Hi-Sec PIN. */
export function sqlRowsForCaller(rows, { localTrusted = false, role = "" } = {}) {
  const roleName = String(role || "").toUpperCase();
  const admin = roleName === "ADMIN" || roleName === "SUPERADMIN";
  if (!localTrusted && !admin) return stripSecretColumns(rows);
  return rows;
}

export function acceptTimedOutSql(text) {
  const kind = classifySql(text);
  const raw = String(text || "").trim();
  if (kind === "begin" || (kind === "end" && /^rollback\b/i.test(raw))) return { ok: true };
  return { ok: false, error: "Your save timed out and was cancelled. Please save again." };
}

export function markTxCancelled(session, now = Date.now()) {
  const sid = String(session || "anon");
  for (const [key, at] of cancelledTx) if (now - at > CANCELLED_TX_KEEP_MS) cancelledTx.delete(key);
  cancelledTx.set(sid, now);
}

/** A statement from a session whose save was cancelled: { ok: true } when it may run (a rollback or a new begin), else the refusal. */
export function cancelledTxGate(session, text, now = Date.now()) {
  const sid = String(session || "anon");
  const at = cancelledTx.get(sid);
  if (at === undefined) return { ok: true };
  if (now - at > CANCELLED_TX_KEEP_MS) {
    cancelledTx.delete(sid);
    return { ok: true };
  }
  const gate = acceptTimedOutSql(text);
  if (gate.ok) cancelledTx.delete(sid);
  return gate;
}

export function resetCancelledTx() {
  cancelledTx.clear();
}

// Sign-in pauses are kept per user + source address, per source address, and per user across all sources
// (higher limit), so one stranger cannot pause a real user's sign-in by typing wrong passwords.
const loginLocks = new Map();
const SOURCE_USER_LIMIT = FAIL_LIMIT;
const SOURCE_LIMIT = 25;
const USER_ANY_SOURCE_LIMIT = 40;

export function resetLoginLocks() {
  loginLocks.clear();
}

function loginKeys(username, ip) {
  const user = String(username || "").trim().toLowerCase();
  const src = String(ip || "").trim().toLowerCase();
  return [
    { key: `u|${user}|${src}`, limit: SOURCE_USER_LIMIT },
    { key: `s|${src}`, limit: SOURCE_LIMIT },
    { key: `a|${user}`, limit: USER_ANY_SOURCE_LIMIT },
  ];
}

export function loginLockMessage(username, now = Date.now(), ip = "") {
  for (const { key } of loginKeys(username, ip)) {
    if (attemptLocked(loginLocks.get(key), now)) return "This sign-in is paused. Try again in 10 minutes.";
  }
  return "";
}

export function recordLoginFailure(username, now = Date.now(), ip = "") {
  for (const { key, limit } of loginKeys(username, ip)) {
    loginLocks.set(key, noteAttempt(loginLocks.get(key), now, limit));
  }
  return "Wrong username or password";
}

export function clearLoginLock(username, ip = "") {
  const [own, , any] = loginKeys(username, ip);
  loginLocks.set(own.key, { n: 0, until: 0, started: 0 });
  loginLocks.set(any.key, { n: 0, until: 0, started: 0 });
}

const hisecLocks = new Map();

export function resetHisecLocks() {
  hisecLocks.clear();
}

export function hisecLockMessage(username, now = Date.now()) {
  const user = String(username || "").trim().toLowerCase();
  if (attemptLocked(hisecLocks.get(user), now)) return "This sign-in is paused. Try again in 10 minutes.";
  return "";
}

export function recordHisecFailure(username, now = Date.now()) {
  const user = String(username || "").trim().toLowerCase();
  hisecLocks.set(user, noteAttempt(hisecLocks.get(user), now));
  return "Wrong Hi-Sec PIN";
}

export function clearHisecLock(username) {
  hisecLocks.set(String(username || "").trim().toLowerCase(), { n: 0, until: 0, started: 0 });
}

/** Lock is checked before the PIN result is trusted. A correct PIN during the pause does not clear it. */
export function reviewHisecAttempt(username, pinOk, now = Date.now()) {
  const paused = hisecLockMessage(username, now);
  if (paused) return { ok: false, error: paused };
  if (!pinOk) {
    recordHisecFailure(username, now);
    return { ok: false, error: "Wrong Hi-Sec PIN" };
  }
  clearHisecLock(username);
  return { ok: true, error: "" };
}

function logTx(kind, sid, text) {
  const sample = String(text || "").trim().replace(/\s+/g, " ").slice(0, 140);
  console.log(`[books-tx] ${kind} session=${sid || "-"} ${sample}`);
}

function dirSize(dir) {
  let total = 0;
  const walk = (p) => {
    let ents;
    try {
      ents = fs.readdirSync(p, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      const next = path.join(p, ent.name);
      if (ent.isDirectory()) walk(next);
      else {
        try {
          total += fs.statSync(next).size;
        } catch {
          /* ignore */
        }
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return total;
}

function pgdataLooksUsed(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  return fs.existsSync(path.join(dir, "PG_VERSION")) || dirSize(dir) > 80_000;
}

function adoptLegacyBooksIfEmpty(dataDir) {
  // A Windows test installs the program first. That creates books under AppData. A test company must not open those books.
  if (process.env.NODE_TEST_CONTEXT) return;
  if (pgdataLooksUsed(dataDir)) return;
  const local = process.env.LOCALAPPDATA || "";
  const candidates = [
    path.join(local, "SJMRAccounting", "books", "pgdata"),
  ]
    .map((p) => path.resolve(p))
    .filter((p) => p !== path.resolve(dataDir) && pgdataLooksUsed(p));
  if (!candidates.length) return;
  candidates.sort((a, b) => dirSize(b) - dirSize(a));
  const src = candidates[0];
  if (dirSize(src) < 80_000) return;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.cpSync(src, dataDir, { recursive: true });
}

async function checkpointNow() {
  if (!pg) return;
  try {
    await pg.exec("checkpoint");
  } catch (err) {
    if (diskStopped()) throw err;
  }
}

function scheduleIdleCheckpoint() {
  if (idleCheckpoint) clearTimeout(idleCheckpoint);
  idleCheckpoint = setTimeout(() => {
    idleCheckpoint = null;
    if (closing || !pg) return;
    if (txSession || pgInTx || queue.length || pumping) {
      scheduleIdleCheckpoint();
      return;
    }
    void checkpoint();
  }, CHECKPOINT_TIMING.idleMs);
  if (typeof idleCheckpoint.unref === "function") idleCheckpoint.unref();
}

/** Queue a checkpoint so it never runs at the same time as a save (PGlite is single-threaded). */
async function checkpoint() {
  if (!pg) return;
  if (closing) {
    await checkpointNow();
    return;
  }
  try {
    await runSql("__ckpt__", "__CHECKPOINT__", []);
  } catch {
    /* ignore */
  }
}

export async function closeBooks() {
  if (closing) return;
  closing = true;
  preparing.abort = true;
  if (checkpointTimer) {
    clearInterval(checkpointTimer);
    checkpointTimer = null;
  }
  if (idleCheckpoint) {
    clearTimeout(idleCheckpoint);
    idleCheckpoint = null;
  }
  if (staffTimer) {
    clearTimeout(staffTimer);
    staffTimer = null;
  }
  if (licenseTimer) {
    clearInterval(licenseTimer);
    licenseTimer = null;
  }
  if (txSession || pgInTx) {
    try {
      await pg.exec("rollback");
    } catch {
      /* ignore */
    }
    txSession = null;
    pgInTx = false;
    txUntil = 0;
    txHeldSince = 0;
  }
  try {
    await checkpointNow();
  } catch {
    /* a file flush error is already marked; still close the books */
  }
  if (pg && typeof pg.close === "function") {
    try {
      await pg.close();
    } catch {
      /* ignore */
    }
  }
  pg = null;
  openBooksDir = "";
  openEngine = "pglite";
  openDescriptor = null;
  openCompanyDir = "";
  openNativeConn = null;
  // The installation freeze of a running PostgreSQL install / update belongs to that operation, not to this company: closing books never clears it.
  if (!packageMaintenanceRunning()) migrationFreeze = null;
  settingsNameAt = 0;
  settingsNameValue = "";
  fnHost.resetScope();
}

export function booksAreVirgin(status) {
  if (!status) return false;
  return (
    !status.hasCompany &&
    Number(status.invoices || 0) === 0 &&
    Number(status.customers || 0) === 0 &&
    Number(status.vouchers || 0) === 0 &&
    Number(status.purchases || 0) === 0
  );
}

function lanAddresses(port) {
  const out = [];
  let nets;
  try {
    nets = os.networkInterfaces();
  } catch {
    // Adapter discovery can be unavailable; it must not break books status or sign-in.
    return out;
  }
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (!n || n.internal || n.family !== "IPv4") continue;
      if (String(n.address).startsWith("169.254.")) continue;
      out.push(`http://${n.address}:${port}`);
    }
  }
  return out;
}

async function applyMigrations(instance) {
  await instance.exec(
    "create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const dir = path.join(installRoot(rootDir), "migrations");
  if (!fs.existsSync(dir)) return;
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^\d+.+\.sql$/i.test(f))
    .sort();
  const doneRows = await instance.query("select name from _migrations");
  const done = new Set((doneRows.rows || []).map((r) => String(r.name)));
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    await instance.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query("insert into _migrations (name) values ($1)", [file]);
    });
  }
}

/**
 * Fix 179: the two demo companies bundled with the program (public/demo). A demo company is marked `demo: true` in the company list,
 * does not count against the licence's company limit, and there is at most one per country. The name is checked against the company
 * that was really restored, so the mark cannot be put on an ordinary company by a crafted request for more than these two.
 */
export const DEMO_COMPANIES = { AE: "SJMR Demo UAE LLC", IN: "SJMR Demo India Pvt Ltd", GEN: "SJMR Demo General Ltd" };
/** Fix 363: a country may have more than one demo company (India: Maharashtra and Kerala). The list per country; one of each name at most. */
export const DEMO_EXTRA_NAMES = { IN: ["SJMR Demo Kerala Pvt Ltd"] };
export function demoNamesFor(countryCode) {
  return DEMO_COMPANIES[countryCode] ? [DEMO_COMPANIES[countryCode], ...(DEMO_EXTRA_NAMES[countryCode] || [])] : [];
}

export function isDemoCompanyName(countryCode, name) {
  return demoNamesFor(countryCode).includes(String(name || "").trim());
}

/** Companies that count against the licence: every company except the demos. */
export function countedCompanies(reg) {
  return (reg?.companies || []).filter((row) => row && row.demo !== true).length;
}

export function demoCompanyExists(reg, countryCode, name) {
  return (reg?.companies || []).some((row) => row && row.demo === true && (row.country || DEFAULT_COMPANY_COUNTRY) === countryCode && (!name || String(row.name || "").trim() === String(name).trim()));
}

/** Engine caps (Owner 2026-11-03): the lower of the licence limit and the cap of the engine this PC runs (Standard 5, PostgreSQL 20). */
export function companyLimitDecision(count, maxCompanies, engine = "pglite") {
  return companyRoomDecision(count, maxCompanies, engine);
}

/**
 * Pre-merge review finding 4 (2026-11-04): may this caller create a company on PostgreSQL or move one to it? The licence permission
 * postgresEngine decides, checked on the server for every path (not by hiding buttons); the Developer (SuperAdmin on the trusted main PC)
 * stays exempt. Existing PostgreSQL companies are never touched by this check: they keep working after the permission is removed.
 */
export function nativeEntitled({ role = "", hostTrusted = false, lic = null } = {}) {
  return postgresAllowed(lic || currentLicense()) || (String(role || "").toUpperCase() === "SUPERADMIN" && hostTrusted === true);
}
export const NATIVE_NOT_LICENSED = "This licence does not include PostgreSQL. Ask the developer to add it. Nothing was changed.";

/** The engine new companies are created on: PostgreSQL only when this install has it chosen, its files are present and the licence allows it. */
function enginePlanForLimits() {
  try { return (engineForNewCompany(engineInstallDir(rootDir)) === "native" && postgresAllowed(currentLicense())) || openEngine === "native" ? "native" : "pglite"; } catch { return "pglite"; }
}

export function companyRegistryFile(root) {
  return path.join(root, "books", "companies.json");
}

function parseCompanyRegistry(file) {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!raw || !Array.isArray(raw.companies)) return null;
  return raw;
}

export function readCompanyRegistry(root) {
  const file = companyRegistryFile(root);
  try {
    const parsed = parseCompanyRegistry(file);
    if (parsed) return parsed;
  } catch {
    /* main file missing or truncated */
  }
  try {
    return parseCompanyRegistry(`${file}.bak`);
  } catch {
    return null;
  }
}

export function writeCompanyRegistry(root, reg) {
  const file = companyRegistryFile(root);
  const tmp = `${file}.tmp`;
  const bak = `${file}.bak`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 2));
  if (fs.existsSync(file)) {
    try {
      fs.rmSync(bak, { force: true });
    } catch {
      /* the previous backup can stay */
    }
    fs.renameSync(file, bak);
  }
  fs.renameSync(tmp, file);
}

function resolveCompanyPath(root, stored) {
  const rel = String(stored || "");
  if (!rel) return path.join(root, "books", "pgdata");
  return path.isAbsolute(rel) ? rel : path.join(root, rel);
}

/**
 * Countries a company can be created for. The packed server cannot import the app's TypeScript, so the list is repeated
 * here; company-country.test.ts (in the app's tax folder) fails if it differs from the bundled tax packs.
 */
export const COMPANY_COUNTRIES = [
  { code: "AE", regime: "AE", currency: "AED", currencyDecimals: 2 },
  // Released (Fix 106): the Country step offers it to everyone.
  { code: "IN", regime: "IN", currency: "INR", currencyDecimals: 2 },
  // Fix 639: General (any country): the company chooses its currency and sets up its own tax, or none.
  { code: "GEN", regime: "GEN", currency: "USD", currencyDecimals: 2 },
];
export const DEFAULT_COMPANY_COUNTRY = "AE";
export const COUNTRY_NOT_AVAILABLE = "This country is not available in this version of the program.";

/** A company can only be made for a country the licence includes (the screen hides the others; this is the server's own check). */
export function assertCountryLicensed(code) {
  if (!countryAllowed(currentLicense(), code)) throw new Error(COUNTRY_NOT_LICENSED);
}

/** The country row for a code, or null. Empty means the default country (old callers, old books). */
export function companyCountry(code) {
  const c = String(code ?? "").trim().toUpperCase() || DEFAULT_COMPANY_COUNTRY;
  return COMPANY_COUNTRIES.find((row) => row.code === c) || null;
}

/**
 * Country of a books backup (its header, else its settings row, else the default country) and the rule that a backup
 * only goes into a company of the same country. The same rule as the app's backup-country.ts (a test keeps them equal).
 */
const countryText = (v) => String(v ?? "").trim().toUpperCase();

/** Fix 644: the country a General company chose (general_tax JSON of its settings row); "" when none is saved. */
export function generalJurisdictionOf(row) {
  if (countryText(row?.tax_regime) !== "GEN") return "";
  try {
    const code = countryText(JSON.parse(String(row?.general_tax || "{}"))?.countryCode);
    return /^[A-Z]{2}$/.test(code) ? code : "";
  } catch {
    return "";
  }
}

export function backupCountryOf(file) {
  const headerCode = countryText(file?.country_code);
  const headerRegime = countryText(file?.tax_regime);
  const rows = Array.isArray(file?.tables?.settings) ? file.tables.settings : [];
  const row = rows.find((r) => r?.id === "company") || rows[0];
  const jurisdiction = countryText(file?.jurisdiction) || generalJurisdictionOf(row);
  const withJ = jurisdiction ? { jurisdiction } : {};
  if (headerCode || headerRegime) {
    const regime = headerRegime || headerCode;
    return { code: headerCode || regime, regime, ...withJ };
  }
  const code = countryText(row?.country_code);
  const regime = countryText(row?.tax_regime);
  if (code || regime) return { code: code || regime, regime: regime || code, ...withJ };
  return { code: DEFAULT_COMPANY_COUNTRY, regime: DEFAULT_COMPANY_COUNTRY };
}

export const BACKUP_COUNTRY_REFUSED = "This backup cannot be restored into this company: it belongs to a company in a different country.";

export function assertBackupCountry(file, open) {
  const from = backupCountryOf(file);
  const into = { code: countryText(open?.code) || DEFAULT_COMPANY_COUNTRY, regime: countryText(open?.regime) || DEFAULT_COMPANY_COUNTRY };
  if (from.code !== into.code || from.regime !== into.regime) {
    throw new Error(`${BACKUP_COUNTRY_REFUSED} Backup: ${from.code} (${from.regime}). This company: ${into.code} (${into.regime}).`);
  }
  const a = countryText(from.jurisdiction);
  const b = countryText(open?.jurisdiction);
  if (into.regime === "GEN" && a && b && a !== b) {
    throw new Error(`${BACKUP_COUNTRY_REFUSED} Backup: General (${a}). This company: General (${b}).`);
  }
}

/** "native" (PostgreSQL) or "pglite" (the standard database) for a company of the registry: its storage file decides; anything unclear is "pglite". */
export function companyEngineOf(row) {
  try {
    if (!rootDir || !row?.path) return "pglite";
    return readDescriptor(companyDirFor(resolveCompanyPath(rootDir, row.path)))?.engine === "native" ? "native" : "pglite";
  } catch {
    return "pglite";
  }
}

export function publicCompanyList(reg) {
  return {
    active: reg?.active || "",
    companies: (reg?.companies || []).map((row) => ({
      id: row.id,
      name: row.name,
      country: row.country || DEFAULT_COMPANY_COUNTRY,
      createdAt: row.createdAt || "",
      engine: companyEngineOf(row),
      ...(row.demo === true ? { demo: true } : {}),
    })),
  };
}

async function settingsCompanyName() {
  try {
    const rows = await pg.query("select company_name from settings where id = 'company'");
    return String(rows.rows?.[0]?.company_name || "").trim();
  } catch {
    return "";
  }
}

async function settingsCountryCode() {
  try {
    const rows = await pg.query("select country_code from settings where id = 'company'");
    return String(rows.rows?.[0]?.country_code || "").trim();
  } catch {
    return "";
  }
}

/** Fix 179: marks one company of the list as a bundled demo company (it then does not count against the licence). */
function markRegistryDemo(root, id) {
  const reg = readCompanyRegistry(root);
  const row = reg?.companies?.find((item) => item.id === id);
  if (!row) return;
  row.demo = true;
  writeCompanyRegistry(root, reg);
}

async function registerExistingMain(root) {
  if (readCompanyRegistry(root)) return;
  const name = (await settingsCompanyName()) || "Main";
  // Old books that already hold a country keep it (an India company copied in must not be registered as UAE).
  const country = companyCountry(await settingsCountryCode())?.code || DEFAULT_COMPANY_COUNTRY;
  writeCompanyRegistry(root, {
    active: "main",
    companies: [
      {
        id: "main",
        name,
        path: "books/pgdata",
        country,
        createdAt: new Date().toISOString(),
      },
    ],
  });
}

function clearNetworkSessions() {
  let ids = [];
  try {
    const raw = JSON.parse(fs.readFileSync(sessPath(), "utf8"));
    if (raw && typeof raw === "object") ids = Object.keys(raw);
  } catch {
    ids = [];
  }
  try {
    fs.writeFileSync(sessPath(), "{}");
  } catch {
    /* ignore */
  }
  try {
    fs.writeFileSync(path.join(dataRoot(), "company-switch.json"), JSON.stringify({ ids }));
  } catch {
    /* ignore */
  }
}

export const COMPANY_CHANGED = "The company was changed. Sign in again.";

export function companySwitchMessage(sessionId) {
  const id = String(sessionId || "");
  if (!id) return "";
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataRoot(), "company-switch.json"), "utf8"));
    if (Array.isArray(raw.ids) && raw.ids.includes(id)) return COMPANY_CHANGED;
  } catch {
    /* no switch recorded */
  }
  return "";
}

/** Fix 177: sign-ins of the company that is left, kept in memory only (see sign-in-memory.mjs). */
const parkedSignIns = createParkStore();

/** Fix 177: who else is signed in right now (other PCs, phones, other windows), so the owner is warned before a company switch signs them out. Each person once, with the places (CE Fix 5). */
export function otherSignedIn(exceptSessionId, now = Date.now()) {
  const idleMs = seatIdleMs();
  const people = new Map();
  for (const [id, row] of Object.entries(readSessions())) {
    if (!row || row.logoutAt || id === String(exceptSessionId || "")) continue;
    if (!staffRoleAllowed(String(row.role || "").toUpperCase())) continue;
    const last = Date.parse(row.lastSeen || row.loginAt || "") || 0;
    if (!last || (Number.isFinite(idleMs) && now - last > idleMs)) continue;
    const key = String(row.userId || row.username || id);
    const person = people.get(key) || { name: String(row.name || row.username || "User"), places: new Set() };
    person.places.add(loopbackIp(row.ip) ? "main PC" : row.via === "Tailscale" ? "VPN" : "office network");
    people.set(key, person);
  }
  return [...people.values()].slice(0, 20).map((p) => ({ name: p.name, where: [...p.places].join(", ") }));
}

async function staffRowsNow() {
  return pgRows("select user_id, role, is_active, password_hash from staff_users", []);
}

/** Only the sign-in of the window that asks for the switch is parked. Every other PC and phone is signed out as before. */
async function parkOpenSessions(companyId, sessionId) {
  const cfg = normalizeRemember(readLanSettings().rememberSignIn);
  if (!cfg.enabled || !companyId || !sessionId) return;
  try {
    const rows = await staffRowsNow();
    const idleMs = seatIdleMs();
    const now = Date.now();
    const mine = readSessions()[String(sessionId)];
    parkedSignIns.park(companyId, mine ? { [String(sessionId)]: mine } : {}, rows, now, (row) => {
      if (!staffRoleAllowed(String(row.role || "").toUpperCase())) return false;
      const last = Date.parse(row.lastSeen || row.loginAt || "") || 0;
      return Boolean(last) && !(Number.isFinite(idleMs) && now - last > idleMs);
    });
  } catch {
    /* nothing is remembered: everyone signs in again, as before */
  }
}

/** Puts sign-ins back into the list and takes them out of the "signed out by a company switch" record. */
function bringBack(back) {
  const ids = Object.keys(back);
  if (!ids.length) return 0;
  writeSessions({ ...readSessions(), ...back });
  try {
    const file = path.join(dataRoot(), "company-switch.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(raw.ids)) fs.writeFileSync(file, JSON.stringify({ ids: raw.ids.filter((id) => !ids.includes(id)) }));
  } catch {
    /* no switch record to tidy */
  }
  return ids.length;
}

async function restoreParkedSessions(companyId) {
  const cfg = normalizeRemember(readLanSettings().rememberSignIn);
  if (!cfg.enabled) {
    parkedSignIns.forget(companyId);
    return 0;
  }
  let back;
  try {
    back = parkedSignIns.take(companyId, await staffRowsNow(), cfg.hours, Date.now(), seatIdleMs());
  } catch {
    return 0;
  }
  return bringBack(back);
}

function clearedSessionError(req, fallback) {
  return companySwitchMessage(presentedNetSession(req)) || fallback;
}

async function switchBooks(dataDir) {
  if (packageMaintenanceRunning()) throw Object.assign(new Error(MAINTENANCE_TEXT), { code: "MAINTENANCE_RUNNING" });
  // A restore or repair of THIS company may have been interrupted between its two folder renames (the live folder is then missing). The
  // recovery runs before the books-present check, otherwise that check refuses the company and the recovery in initBooks is never reached.
  recoverCopySwap(path.resolve(dataDir));
  assertBooksPresent(rootDir, dataDir);
  switching = true;
  const pending = queue.splice(0, queue.length);
  for (const job of pending) job.reject(new Error(COMPANY_SWITCH_SQL));
  try {
    const deadline = Date.now() + 5000;
    while (pumping && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await closeBooks();
    resetLoginLocks();
    resetHisecLocks();
    await initBooks(rootDir, dataDir);
    // Fix 915: the sign-ins end once the other books are really open (nothing reaches the books while `switching`); a switch that fails signs nobody out
    clearNetworkSessions();
  } finally {
    switching = false;
    lastWriteAt = 0;
  }
}

async function pgRows(text, params) {
  if (!pg) throw new Error("Books server is not ready");
  const result = await pg.query(text, Array.isArray(params) ? params : []);
  return result.rows || [];
}

async function copyCreatingAdmin(admin) {
  if (!admin || !admin.password_hash || !admin.username) return;
  const username = String(admin.username);
  const found = await pgRows(
    "select id from staff_users where lower(coalesce(username,'')) = lower($1) limit 1",
    [username],
  );
  if (found[0]) {
    await pgRows("update staff_users set name = $1, role = $2, password_hash = $3 where id = $4", [
      String(admin.name || username),
      String(admin.role || "ADMIN"),
      String(admin.password_hash),
      found[0].id,
    ]);
    return;
  }
  await pgRows(
    `insert into staff_users (id, user_id, username, name, email, role, permissions, is_active, password_hash)
     values ($1,$2,$3,$4,$5,$6,$7,true,$8)`,
    [
      String(admin.id || crypto.randomUUID()),
      String(admin.user_id || crypto.randomUUID()),
      username,
      String(admin.name || username),
      admin.email || null,
      String(admin.role || "ADMIN"),
      String(admin.permissions || "{}"),
      String(admin.password_hash),
    ],
  );
}

function pendingFile() {
  return path.join(rootDir, "books", "pending-company.json");
}

function readPending() {
  try {
    const raw = JSON.parse(fs.readFileSync(pendingFile(), "utf8"));
    if (!raw || !raw.id) return null;
    return raw;
  } catch {
    return null;
  }
}

function writePending(row) {
  fs.mkdirSync(path.dirname(pendingFile()), { recursive: true });
  fs.writeFileSync(pendingFile(), JSON.stringify(row, null, 2));
}

function clearPending() {
  try {
    fs.unlinkSync(pendingFile());
  } catch {
    /* already gone */
  }
}

function sweepUnregisteredCompanies(root) {
  const file = companyRegistryFile(root);
  let reg;
  try {
    reg = parseCompanyRegistry(file);
    if (!reg) throw new Error("bad");
  } catch {
    console.log("companies.json unreadable - nothing deleted");
    return;
  }
  const marker = path.join(root, "books", "pending-company.json");
  let pending;
  try {
    pending = JSON.parse(fs.readFileSync(marker, "utf8"));
  } catch {
    return;
  }
  const id = String(pending?.id || "");
  if (!safeCompanyFolderId(id)) return;
  const known = new Set((reg.companies || []).map((item) => String(item.id)));
  if (known.has(id)) return;
  fs.rmSync(path.join(root, "books", "companies", id), { recursive: true, force: true });
  forgetBooksMarker(root, path.join(root, "books", "companies", id, "pgdata"));
  try {
    fs.unlinkSync(marker);
  } catch {
    /* already gone */
  }
}

async function reopenCompany(id) {
  const reg = readCompanyRegistry(rootDir);
  const row = (reg?.companies || []).find((item) => item.id === id);
  if (!row) return;
  // Fix 915: books that opened but could not be prepared are closed first, or their engine would keep running on that folder
  if (pg) await closeBooks();
  await initBooks(rootDir, resolveCompanyPath(rootDir, row.path));
}

/** Fix 915: sign-ins that a change which failed had already ended are given back. */
function giveSessionsBack(before) {
  const map = readSessions();
  bringBack(Object.fromEntries(Object.entries(before).filter(([id, row]) => row && !row.logoutAt && !map[id])));
}

/** One company operation at a time: two overlapping switches could leave the registry naming one company while the other is open. */
let companyOps = Promise.resolve();
// ONE installation maintenance owner. A PostgreSQL install or update (the package kinds of trackNativeOp) holds
// the books of this PC for minutes. While it runs, no company can be opened, created, confirmed, aborted, deleted or restored (they are refused with a
// plain message, nothing changes), and it cannot start while such an operation is running. A move or a go back is itself a company operation: it runs
// inside this queue, so everything else waits behind it.
let companyOpsRunning = 0;
const MAINTENANCE_TEXT = "PostgreSQL is being set up or updated on this PC. Company changes are paused until it has finished. Nothing was changed.";
export const packageMaintenanceRunning = () => Boolean(nativeOpNow && (nativeOpNow.kind === "install-package" || nativeOpNow.kind === "update-package"));
function exclusiveCompanyOp(run) {
  const guarded = async () => {
    if (packageMaintenanceRunning()) throw Object.assign(new Error(MAINTENANCE_TEXT), { code: "MAINTENANCE_RUNNING" });
    companyOpsRunning += 1;
    try { return await run(); } finally { companyOpsRunning -= 1; }
  };
  const result = companyOps.then(guarded, guarded);
  companyOps = result.then(() => undefined, () => undefined);
  return result;
}

/** A company folder id the program wrote itself (a random id). Anything with a slash or .. is never used as a folder name. */
export function safeCompanyFolderId(id) {
  const text = String(id || "");
  return Boolean(text) && !/[\\/]/.test(text) && !text.includes("..");
}

export function openCompany(id, opts = {}) {
  return exclusiveCompanyOp(() => openCompanyNow(id, opts));
}

async function openCompanyNow(id, opts = {}) {
  if (!rootDir) throw new Error("Books server is not ready");
  if (readPending()) throw new Error("A new company is being set up. Finish or cancel it before opening another company.");
  if (!readCompanyRegistry(rootDir)) await registerExistingMain(rootDir);
  const reg = readCompanyRegistry(rootDir);
  const row = (reg?.companies || []).find((item) => item.id === id);
  if (!row) throw new Error("Unknown company");
  const previous = reg.active, signedIn = readSessions();
  if (previous === id && pg && openBooksDir === path.resolve(resolveCompanyPath(rootDir, row.path))) return publicCompanyList(reg);
  // Fix 227: signing out of the company that is being left means its sign-in is NOT remembered (opts.noPark).
  if (previous && previous !== id && !opts.noPark) await parkOpenSessions(previous, opts.sessionId);
  try {
    await switchBooks(resolveCompanyPath(rootDir, row.path));
    const next = readCompanyRegistry(rootDir) || reg;
    next.active = id;
    writeCompanyRegistry(rootDir, next);
    await restoreParkedSessions(id);
    return publicCompanyList(next);
  } catch (err) {
    // The company stays the one it was: its sign-ins are not parked but live (Fix 915: a failed switch signs nobody out).
    parkedSignIns.forget(previous);
    const old = (reg.companies || []).find((item) => item.id === previous);
    // A refused switch (books folder missing) happens before anything is closed, so the open company is still open.
    const stillOpen = Boolean(pg && !closing && old && openBooksDir === path.resolve(resolveCompanyPath(rootDir, old.path)));
    if (previous && previous !== id && !stillOpen) {
      try {
        await reopenCompany(previous);
        giveSessionsBack(signedIn);
      } catch {
        clearNetworkSessions(); // no company is open: every window shows the sign-in page
      }
    }
    if (err instanceof BooksDamagedError) {
      throw new Error("The books of this company could not be opened (a crash may have damaged them). The company that was open before is open again. On the sign-in screen press Switch company, then Check books, to repair it.", { cause: err });
    }
    throw err;
  }
}

export function createCompany(profile, admin, opts = {}) {
  return exclusiveCompanyOp(() => createCompanyNow(profile, admin, opts));
}

async function createCompanyNow(profile, admin, opts = {}) {
  if (!rootDir) throw new Error("Books server is not ready");
  if (!readCompanyRegistry(rootDir)) await registerExistingMain(rootDir);
  if (readPending()) throw new Error("Finish or cancel the company that is already being created.");
  const country = companyCountry(profile?.country);
  if (!country) throw new Error(COUNTRY_NOT_AVAILABLE);
  assertCountryLicensed(country.code);
  const reg = readCompanyRegistry(rootDir);
  const demo = profile?.demo === true;
  if (demo) {
    if (!DEMO_COMPANIES[country.code]) throw new Error("There is no demo company for this country.");
    if (demoCompanyExists(reg, country.code, isDemoCompanyName(country.code, profile?.name) ? profile.name : "")) throw new Error("This demo company already exists.");
  } else {
    const decision = companyLimitDecision(countedCompanies(reg), currentLicense().maxCompanies, enginePlanForLimits());
    if (!decision.ok) throw new Error(decision.error);
  }
  const id = crypto.randomUUID();
  const rel = `books/companies/${id}/pgdata`;
  const folder = path.join(rootDir, "books", "companies", id);
  const previous = reg.active;
  fs.mkdirSync(path.join(folder, "pgdata"), { recursive: true });
  // Owner 2026-10-31 22:24 GST: PostgreSQL install -> the new company gets its own database (Windows administrator prompt).
  // Refused or failed: the folder is removed, nothing is registered, no silent PGlite fallback.
  const nativeInstalled = engineForNewCompany(engineInstallDir(rootDir)) === "native";
  const goNative = nativeInstalled && (opts.developer === true || postgresAllowed(currentLicense()));
  if (goNative) {
    const ready = await nativeReadyCheck(rootDir);
    if (!ready.ok) { fs.rmSync(folder, { recursive: true, force: true }); throw Object.assign(new Error(ready.error), { code: ready.code }); }
    const made = await nativeProvisioner({ installDir: installRoot(rootDir), root: rootDir, companyDir: folder, companyId: id });
    if (!made.ok) {
      fs.rmSync(folder, { recursive: true, force: true });
      throw Object.assign(new Error(made.error), { code: made.code || "CREATE_DB_FAILED" });
    }
  }
  const signedIn = readSessions();
  try {
    await switchBooks(path.join(folder, "pgdata"));
    reinstateSession(opts.keepSession);
    if (profile && profile.fail) throw new Error(String(profile.fail));
    await copyCreatingAdmin(admin);
    writePending({
      id,
      name: String(profile?.name || "Company"),
      path: rel,
      country: country.code,
      previous,
      draft: pendingDraftOf(profile),
      ...(opts.keepSession ? { keepSession: opts.keepSession } : {}),
      ...(demo ? { demo: true } : {}),
      createdAt: new Date().toISOString(),
    });
    return { id, pending: true, ...(nativeInstalled && !goNative ? { engineNote: "PostgreSQL is not included in this licence, so the company was created on the standard database." } : {}) };
  } catch (err) {
    try {
      await closeBooks();
    } catch {
      /* ignore */
    }
    clearPending();
    fs.rmSync(folder, { recursive: true, force: true });
    forgetBooksMarker(rootDir, path.join(folder, "pgdata"));
    try {
      fs.rmdirSync(path.dirname(folder));
    } catch {
      /* another company folder is still there */
    }
    try {
      await reopenCompany(previous);
      giveSessionsBack(signedIn); // Fix 915
    } catch {
      /* the previous company could not be reopened */
    }
    throw err;
  }
}

/**
 * Fix 190: a demo company is created in ONE step inside the books server: the new empty company is made, the bundled demo backup is
 * loaded into it right here (the same loader the first company uses), checked and registered. Nothing goes through the window, so it can
 * never reach the company that is open, and any failure removes the new company and reopens the previous one.
 */
export function createDemoCompany(input, admin) {
  return exclusiveCompanyOp(() => createDemoCompanyNow(input, admin));
}

function backupRowCount(file, table) {
  const rows = file && file.tables ? file.tables[table] : null;
  return Array.isArray(rows) ? rows.length : 0;
}

async function createDemoCompanyNow(input, admin) {
  const country = companyCountry(input?.country);
  if (!country) throw new Error(COUNTRY_NOT_AVAILABLE);
  if (!DEMO_COMPANIES[country.code]) throw new Error("There is no demo company for this country.");
  const file = input?.file;
  if (!file || !file.tables || Array.isArray(file.tables)) throw new Error("The demo company file could not be read. Reinstall the program or try again.");
  // Fix 363: which demo it is comes from the company name inside the file, and only a bundled demo name of this country is accepted
  const demoName = String(file.tables.settings?.[0]?.company_name || "").trim();
  if (!isDemoCompanyName(country.code, demoName)) throw new Error("This is not a demo company file.");
  const created = await createCompanyNow({ name: demoName, country: country.code, demo: true }, admin);
  try {
    const checked = await checkBackupBeforeRestore(file, { demo: true });
    if (checked.supported.code !== country.code) throw new Error(COUNTRY_NOT_AVAILABLE);
    await importBooks(file, checked.country);
    await pgRows("update settings set country_code = $1, tax_regime = $2 where id = 'company' and (coalesce(country_code, '') = '' or coalesce(tax_regime, '') = '')", [checked.country.code, checked.country.regime]);
    await checkpointNow();
    settingsNameAt = 0;
    // the new company must really hold the demo data before it is registered
    for (const table of ["customers", "suppliers", "invoices", "purchases", "vouchers", "staff_users"]) {
      const want = backupRowCount(file, table);
      if (!want) continue;
      const got = Number((await pgRows(`select count(*)::int as n from ${table}`, []))[0]?.n || 0);
      if (got !== want) throw new Error(`The demo company was not loaded completely (${table}: ${got} of ${want}). Nothing was created and your companies were not changed.`);
    }
    await confirmCompanyNow({ name: demoName });
  } catch (err) {
    try {
      await abortCompanyNow();
    } catch {
      /* the previous company is reopened by the abort when it can be */
    }
    throw err;
  }
  return { id: created.id };
}

export function createBackupCompany(input, admin, opts = {}) {
  return exclusiveCompanyOp(async () => {
    licenceMustAllowWrites("Creating the company was not started");
    const country = companyCountry(input?.country);
    if (!country) throw new Error(COUNTRY_NOT_AVAILABLE);
    const created = await createCompanyNow({ name: input.name, country: country.code }, admin, opts);
    try {
      const checked = await checkBackupBeforeRestore(input.file);
      if (checked.supported.code !== country.code) throw new Error(COUNTRY_NOT_AVAILABLE);
      await fnHost.restoreEmptyCompany(input.file, checked.country);
      fnHost.resetScope();
      for (const table of TABLES) {
        if (!Array.isArray(input.file.tables[table])) continue;
        const got = Number((await pgRows(`select count(*)::int as n from ${table}`, []))[0]?.n || 0);
        if (got !== input.file.tables[table].length) throw new Error(`The backup was not restored completely (${table}). Nothing was created and your companies were not changed.`);
      }
      await pgRows("update settings set company_name = $1, country_code = $2, tax_regime = $3 where id = 'company'", [String(input.name).trim(), checked.country.code, checked.country.regime]);
      await checkpointNow();
      settingsNameAt = 0;
      await confirmCompanyNow({ name: input.name });
      return { id: created.id };
    } catch (err) {
      if (readPending()?.id === created.id) await abortCompanyNow();
      throw err;
    }
  });
}

export function confirmCompany(profile) {
  return exclusiveCompanyOp(() => confirmCompanyNow(profile));
}

async function setNewCompanyAdminPassword(profile) {
  licenceMustAllowWrites("The Administrator password was not set");
  if (typeof profile.adminPassword !== "string" || profile.adminPassword.length > 128) throw new Error("The Administrator password must be text, up to 128 characters.");
  const password = profile.adminPassword;
  if (password.trim().length < 8) throw new Error("Choose an administrator password of at least 8 characters.");
  if (typeof profile.hiSecPin !== "string" || !/^[0-9]{4,10}$/.test(profile.hiSecPin) || profile.hiSecPin === "0000") throw new Error("Choose a new Hi-Sec PIN of 4 to 10 digits.");
  const rows = await pgRows("select id from staff_users where lower(coalesce(username,'')) = 'admin' and role = 'ADMIN' limit 1", []);
  if (!rows[0]) throw new Error("The new company's Administrator account is not ready. Retry company setup.");
  const saved = await pgRows(`with secured as (
    update settings set hi_sec_pin = $1 where id = 'company' returning id
  ) update staff_users set password_hash = $2, must_change_password = false
    where id = $3 and exists (select 1 from secured) returning id`, [hashPasswordNode(profile.hiSecPin), hashPasswordNode(password), rows[0].id]);
  if (!saved.length) throw new Error("Company security could not be saved. Retry setup.");
  await checkpointNow();
}

async function confirmCompanyNow(profile) {
  const pending = readPending();
  if (!pending) throw new Error("No company is waiting to be confirmed");
  const reg = readCompanyRegistry(rootDir) || { active: "", companies: [] };
  const pendingCountry = companyCountry(pending.country)?.code || DEFAULT_COMPANY_COUNTRY;
  const demo = pending.demo === true;
  if (demo) {
    // the books that were restored must really be the bundled demo company of this country
    if (!isDemoCompanyName(pendingCountry, await settingsCompanyName())) throw new Error("This is not the demo company file.");
    if (demoCompanyExists({ companies: (reg.companies || []).filter((item) => item.id !== pending.id) }, pendingCountry, await settingsCompanyName())) {
      throw new Error("This demo company already exists.");
    }
  } else {
    const others = { companies: (reg.companies || []).filter((item) => item.id !== pending.id) };
    const decision = companyLimitDecision(countedCompanies(others), currentLicense().maxCompanies, enginePlanForLimits());
    if (!decision.ok) throw new Error(decision.error);
  }
  if (Object.prototype.hasOwnProperty.call(profile || {}, "adminPassword")) {
    if (demo) throw new Error("Demo companies keep their supplied sign-in passwords.");
    const expectedDir = path.dirname(path.resolve(resolveCompanyPath(rootDir, pending.path)));
    if (!openCompanyDir || path.resolve(openCompanyDir) !== expectedDir) throw new Error("Open the new company before finishing setup.");
    await setNewCompanyAdminPassword(profile);
  }
  reg.companies = (reg.companies || []).filter((item) => item.id !== pending.id);
  reg.companies.push({
    id: pending.id,
    name: String(profile?.name || pending.name || "Company"),
    path: pending.path,
    country: pendingCountry,
    ...(demo ? { demo: true } : {}),
    createdAt: pending.createdAt || new Date().toISOString(),
  });
  reg.active = pending.id;
  writeCompanyRegistry(rootDir, reg);
  clearPending();
  // the sign-in kept for the window while the company was made belongs to the old company: it ends here, the window signs in again
  if (pending.keepSession) dropSession(pending.keepSession.id);
  return { id: pending.id };
}

export function abortCompany() {
  return exclusiveCompanyOp(() => abortCompanyNow());
}

async function abortCompanyNow() {
  const pending = readPending();
  if (!pending) return { ok: true };
  const previous = pending.previous;
  const keep = pending.keepSession || null;
  const registered = (readCompanyRegistry(rootDir)?.companies || []).some((item) => item.id === pending.id);
  clearPending();
  if (registered) return { ok: true };
  try {
    await closeBooks();
  } catch {
    /* ignore */
  }
  if (safeCompanyFolderId(pending.id)) {
    fs.rmSync(path.join(rootDir, "books", "companies", pending.id), { recursive: true, force: true });
  forgetBooksMarker(rootDir, path.join(rootDir, "books", "companies", pending.id, "pgdata"));
  }
  try {
    await reopenCompany(previous);
    // Cancel: the window goes back to the company it came from, still signed in
    reinstateSession(keep);
  } catch {
    /* the previous company could not be reopened */
  }
  return { ok: true };
}

/** Fix 131: delete a company with all its data. The caller (route) has already checked: SuperAdmin on the main PC and the typed name. */
export function deleteCompany(id, opts = {}) {
  return exclusiveCompanyOp(() => deleteCompanyNow(String(id || ""), opts));
}

async function deleteCompanyNow(id, opts) {
  if (!rootDir) throw new Error("Books server is not ready");
  const reg = readCompanyRegistry(rootDir);
  if (!reg) throw new Error("The company list could not be read. Nothing was deleted.");
  parkedSignIns.forget(id);
  const { config } = readProtection(rootDir);
  const result = deleteCompanyData({
    root: rootDir,
    reg,
    id,
    keepCopy: opts.keepCopy !== false,
    actor: String(opts.actor || ""),
    safetyDir: safetyFolder(rootDir, config),
    pending: Boolean(readPending()),
    writeRegistry: (next) => writeCompanyRegistry(rootDir, next),
    forgetMarker: (dir) => forgetBooksMarker(rootDir, dir),
    listCopies: listSafetyCopies,
  });
  return { ...publicCompanyList(readCompanyRegistry(rootDir)), keptCopy: result.keptAs, warning: result.warning, deletedName: String(result.row.name || "") };
}

/* ---------- books protection (Fix 110): missing-books guard, safety copies, Windows lock ---------- */

function companyIdForPath(root, dir) {
  const key = path.resolve(String(dir || ""));
  for (const item of readCompanyRegistry(root)?.companies || []) {
    if (path.resolve(resolveCompanyPath(root, item.path)) === key) return String(item.id);
  }
  return "main";
}

function openCompanyId() {
  return String(readCompanyRegistry(rootDir)?.active || "main");
}

/** The company the open books belong to now: the one being created while a new company is pending, else the registry's active one. */
export function currentBooksCompanyId() {
  const pending = readPending();
  if (pending?.id) return String(pending.id);
  return String(readCompanyRegistry(rootDir)?.active || "");
}

/** A window names the company it was opened in (`x-sjmr-company`); when another company is open now the request is refused. No header = no check. */
export function companyMismatch(req) {
  const asked = String(req?.headers?.["x-sjmr-company"] || "").trim();
  if (!asked) return false;
  return asked !== currentBooksCompanyId();
}

export const COMPANY_CHANGED_CODE = "company-changed";
const COMPANY_CHANGED_TEXT = "The company was changed on this computer. Nothing was saved. Sign in again.";

/** Books that were open here before and are now gone or empty are never replaced by new empty books. */
export function assertBooksPresent(root, dir) {
  // A company moved to the new database has no PGlite folder; its storage descriptor is the check (Plan v3 4.2).
  if (readDescriptor(companyDirFor(dir))?.engine === "native") return;
  const problem = booksMissingProblem(root, dir, pgdataLooksUsed, companyIdForPath(root, dir));
  if (problem) throw new BooksMissingError(problem);
}

async function gzFile(file) {
  // Fix 700: read in pieces (same archive, same errors as decodeSafetyBackup)
  return new File([await readSafetyCopy(file)], "pgdata.tar.gz", { type: "application/x-gzip" });
}

async function tableCount(db) {
  const rows = (await db.query("select count(*)::int as c from information_schema.tables where table_schema = 'public'")).rows;
  return Number(rows[0]?.c || 0);
}

let safetyCopyRunning = false;

/**
 * One safety copy of the OPEN company: a compressed copy of the whole books folder made by the database itself,
 * opened again as a check (same table count as the live books) before it is kept. Older copies beyond `keep` are removed.
 */
export async function makeSafetyCopy(folder, companyId, keep) {
  if (!pg || !engineOptions) return { ok: false, error: "The books are not open." };
  // Audit BUG-03: the busy check comes first for both engines (no copy during a save or a company switch).
  if (switching || txSession || pgInTx) return { ok: false, busy: true, error: "The books are busy. Try again in a minute." };
  if (safetyCopyRunning) return { ok: false, busy: true, error: "A safety copy is already running." };
  safetyCopyRunning = true;
  try {
    if (openEngine === "native") {
      // Plan v3 11: pg_dump copy of the company database, checked (every table's data listed) before it is kept.
      if (!openNativeConn) return { ok: false, native: true, error: "The books are not open." };
      const encSql = "select backup_encryption_enabled from settings where id = 'company'";
      const settings = ((typeof pg.read === "function" ? await pg.read(encSql).catch(() => null) : null) || (await pg.query(encSql).catch(() => ({ rows: [] })))).rows || [];
      const out = await makeNativeSafetyCopy({ verifyNative: readProtection(rootDir || dataRoot()).config.verifyNative, connection: openNativeConn, database: openDescriptor.native.database, folder, companyId, keep, encrypted: settings[0]?.backup_encryption_enabled !== false });
      return { ...out, native: true };
    }
    return await makePgliteSafetyCopy(folder, companyId, keep);
  } finally {
    safetyCopyRunning = false;
  }
}

/** The open books folder as .tar.gz. Fix 955: the engine only writes one plain file, so the books are stopped for a moment and not until it is packed. */
async function packedBooks() {
  const dir = pg.booksDir;
  if (dir) {
    try {
      await pg.snapshotTar(snapshotFile(dir));
      return await gzipFile(snapshotFile(dir));
    } catch (err) {
      if (err?.code === "ENGINE_STOPPED") throw err;
      console.log(`[books] quick safety copy not possible, made the slower way: ${err instanceof Error ? err.message : err}`);
    } finally {
      clearSnapshot(dir);
    }
  }
  return new Uint8Array(await (await pg.dumpDataDir("gzip")).arrayBuffer());
}

async function makePgliteSafetyCopy(folder, companyId, keep) {
  const name = safetyCopyName(companyId);
  const final = path.join(folder, name);
  const part = `${final}.part`;
  try {
    fs.mkdirSync(folder, { recursive: true });
    await checkpointNow();
    const live = await tableCount(pg);
    const settings = (await pg.query("select * from settings where id = 'company'")).rows;
    const encrypted = settings[0]?.backup_encryption_enabled !== false;
    // Fix 700: written in pieces, same file as encodeSafetyBackup; other requests are answered between the pieces
    await writeSafetyCopyFile(part, await packedBooks(), encrypted);
    const check = createEngine({ ...engineOptions, memory: true, loadDataDir: await gzFile(part) }, { inThread: engineInThread });
    let copied = 0;
    try {
      await check.waitReady;
      copied = await tableCount(check);
    } finally {
      try {
        await check.close();
      } catch {
        /* the check copy is in memory only */
      }
    }
    if (!copied || copied !== live) throw new Error(`The copy did not open correctly (${copied} of ${live} tables).`);
    fs.renameSync(part, final);
    pruneSafetyCopies(folder, companyId, keep);
    return { ok: true, name, file: final, size: fs.statSync(final).size };
  } catch (err) {
    try {
      fs.rmSync(part, { force: true });
    } catch {
      /* ignore */
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Puts a safety copy back as the books folder `target` (which must be missing or empty). */
export async function restoreSafetyCopyFile(root, file, target) {
  if (pgdataLooksUsed(target)) throw new Error("There are books in that folder already. Nothing was restored.");
  const archive = await gzFile(file);
  const paths = enginePaths(installRoot(root));
  const work = `${target}.restoring`;
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const testRun = testRunSkipsFlush(work);
  const db = createEngine({ ...paths, dir: work, loadDataDir: archive, flushOff: testRun }, { inThread: readProtection(root).config.booksInThread === true });
  let opened;
  try {
    await db.waitReady;
    if (!(await tableCount(db))) throw new Error("The safety copy has no tables.");
    await db.exec("checkpoint");
    opened = true;
  } finally {
    await db.close();
  }
  if (!opened) {
    fs.rmSync(work, { recursive: true, force: true });
    throw new Error("The restored books could not be flushed to disk. Nothing was restored.");
  }
  const settled = testRun ? { skipped: 0 } : await baselineFilesAsync(work);
  if (settled.skipped) {
    fs.rmSync(work, { recursive: true, force: true });
    throw new Error("The restored books could not be flushed to disk. Nothing was restored.");
  }
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(work, target);
  if (!testRun) writeBaselineMarker(baselineMarker(target));
}

function repairCopyList(root) {
  const { config } = readProtection(root);
  const folder = safetyFolder(root, config);
  const id = openCompanyId();
  const native = openEngine === "native" ? listNativeCopies(folder, id).map((row) => ({ ...row, native: true })) : [];
  return [...native, ...listSafetyCopies(folder, id)];
}

/** Opens one safety copy in a side folder and counts. The open books are not changed. */
export async function testSafetyCopyFile(root, file) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-copy-test-"));
  try {
    await restoreSafetyCopyFile(root, file, work);
    const paths = enginePaths(installRoot(root));
    const db = createEngine({ ...paths, dir: work }, { inThread: false });
    try {
      await db.waitReady;
      const tables = await tableCount(db);
      let invoices = null;
      try { invoices = Number((await db.query("select count(*)::int as n from invoices")).rows[0]?.n); } catch { invoices = null; }
      return { ok: true, tables, invoices, note: "The open books were not changed." };
    } finally {
      await db.close();
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function nativeCompanyDir() {
  return openCompanyDir || (openBooksDir ? companyDirFor(openBooksDir) : "");
}

/** Developer screen. Windows asks for administrator. The open books are not changed. */
function testChosenNativeFromDeveloper(root, name) {
  return requestNativeMaintenance({
    cmd: "test-copy",
    installDir: installRoot(root),
    root,
    companyDir: nativeCompanyDir(),
    companyId: openCompanyId(),
    name,
  });
}

/** Developer screen. Windows asks for administrator. The current database is kept under a new name. */
async function restoreChosenNativeFromDeveloper(root, name) {
  if (!openBooksDir) return { ok: false, error: "The books are not open." };
  if (booksBusy()) return { ok: false, busy: true, error: "The books are busy. Try again in a minute." };
  const companyDir = nativeCompanyDir();
  await closeBooks();
  let done = { ok: false, error: "The copy was not restored." };
  try {
    done = await requestNativeMaintenance({
      cmd: "restore-copy",
      installDir: installRoot(root),
      root,
      companyDir,
      companyId: openCompanyId(),
      name,
    });
  } finally {
    try { await initBooks(root); } catch (err) {
      done = { ok: false, error: `The books did not reopen: ${err instanceof Error ? err.message : "reopen failed"}. ${done.ok ? "The restore finished. Sign in again." : "The open books were not changed."}` };
    }
  }
  return done;
}

/** Puts one chosen copy back. Current books are renamed aside. A PostgreSQL copy is restored from this Developer screen after Windows asks for administrator. */
export async function restoreChosenCompanyBooks(root, name) {
  const listed = repairCopyList(root);
  const chosen = findListedCopy(listed, name);
  if (!chosen) return { ok: false, error: "That safety copy is not in the list. Nothing was changed." };
  if (chosen.native) return restoreChosenNativeFromDeveloper(root, chosen.name);
  if (!openBooksDir) return { ok: false, error: "The books are not open." };
  if (booksBusy()) return { ok: false, busy: true, error: "The books are busy. Try again in a minute." };
  const { config } = readProtection(root);
  const kept = await makeSafetyCopy(safetyFolder(root, config), openCompanyId(), config.copyKeep);
  if (!kept?.ok) return { ok: false, error: `Repair stopped: safety copy failed: ${kept?.busy ? "The books are busy. Try again in a minute." : (kept?.error || "no copy")}` };
  const pgdata = openBooksDir;
  await closeBooks();
  let done = { ok: false, error: "The copy was not restored." };
  try {
    done = await swapInCopy({ pgdata, file: chosen.file, restore: (file, target) => restoreSafetyCopyFile(root, file, target) });
  } finally {
    try { await initBooks(root); } catch (err) {
      done = { ok: false, error: `The books did not reopen: ${err instanceof Error ? err.message : "reopen failed"}. ${done.aside ? `The previous books are in ${done.aside}.` : "The previous books were not renamed."}` };
    }
  }
  return { ...done, kept: kept.name || "", note: done.ok ? `Restored ${done.name || name}. The previous books are kept in ${done.aside}.` : done.error };
}

export async function cancelOwnBooksLock(reason) {
  if (!(txSession || pgInTx)) return { ok: true, already: true };
  await forceReleaseLock(reason || "Developer cancelled the books lock");
  return { ok: true };
}

/** Fix 218: puts the newest good safety copy back for the books folder `pgdata` (the damaged folder is renamed, not deleted). */
export async function repairCompanyBooks(root, pgdata, { admin = null } = {}) {
  const key = path.resolve(pgdata);
  const nativeDesc = readDescriptor(path.dirname(key));
  if (nativeDesc && nativeDesc.engine === "native") {
    // Native repair restores into a new database: only the local admin (updater / SJMR maintenance) may create databases (decision 27.2).
    if (!admin) return { ok: false, native: true, code: "NATIVE_REPAIR_NEEDS_ADMIN", error: "A PostgreSQL company is restored from Advanced repair on the Developer screen. Nothing was changed." };
    const done = await repairNativeCompany({ admin, connection: nativeConnectionWithTools(root), companyDir: path.dirname(key), folder: safetyFolder(root, readProtection(root).config), companyId: companyIdForPath(root, key) });
    try { fs.appendFileSync(path.join(root, "books", "books-repair.log"), `${new Date().toISOString()} ${key} native ${done.ok ? `restored ${done.copy.name} into ${done.database}; damaged database kept as ${done.aside || "(missing)"}` : `NOT repaired: ${done.error}`}\n`); } catch { /* answer matters */ }
    return { ...done, native: true };
  }
  const copies = listSafetyCopies(safetyFolder(root, readProtection(root).config), companyIdForPath(root, key));
  const done = await repairDamagedBooks({ pgdata: key, copies, restore: (file, target) => restoreSafetyCopyFile(root, file, target) });
  try {
    fs.appendFileSync(
      path.join(root, "books", "books-repair.log"),
      `${new Date().toISOString()} ${key} ${done.ok ? `restored from ${done.copy.name}; damaged files kept in ${done.aside}` : `NOT repaired: ${done.error}`}\n`,
    );
  } catch {
    /* the answer below is what matters */
  }
  return done;
}

/** Fix 218: every company's books, tested on a copy in its own process. The open company is reported as open. */
export async function booksHealth(root) {
  const companies = (readCompanyRegistry(root)?.companies || []).map((c) => ({ id: String(c.id), name: String(c.name || c.id), dir: path.resolve(resolveCompanyPath(root, c.path)) }));
  const list = companies.length ? companies : [{ id: "main", name: "Company", dir: path.resolve(path.join(root, "books", "pgdata")) }];
  // Native companies (descriptor engine=native) are checked in the database service, read-only; PGlite ones on a copy as before.
  const nativeOnes = [], pgliteOnes = [];
  for (const c of list) {
    let d;
    try { d = readDescriptor(path.dirname(c.dir)); } catch (err) { nativeOnes.push({ ...c, state: "damaged", error: String(err.message || err).slice(0, 200) }); continue; }
    if (d && d.engine === "native") {
      if (openEngine === "native" && openCompanyDir && path.resolve(openCompanyDir) === path.resolve(path.dirname(c.dir))) { nativeOnes.push({ ...c, engine: "native", state: "open" }); continue; }
      let r;
      try { r = await checkNativeCompany({ connection: nativeConnectionWithTools(root), descriptor: d }); } catch (err) { r = { state: "unknown", error: String(err.message || err).slice(0, 200) }; }
      nativeOnes.push({ ...c, engine: "native", ...r });
    } else pgliteOnes.push(c);
  }
  const rest = pgliteOnes.length ? await checkCompanies({ install: installRoot(root), companies: pgliteOnes, openDir: openBooksDir, workDir: path.join(root, "books", "health-work") }) : [];
  const rows = list.map((c) => nativeOnes.find((x) => x.id === c.id) || rest.find((x) => x.id === c.id)).filter(Boolean);
  return withPrepareProblems(rows, readPrepareProblems(root));
}

/**
 * Fix 449: Repair for a company that opens but could not be prepared. PGlite: the heal statements run on its folder now.
 * PostgreSQL: they run by themselves when the company is opened next. The note is cleared; if opening fails again it comes back.
 */
export async function repairPrepareProblem(root, id, dir) {
  const problem = readPrepareProblems(root)[id];
  if (!problem) return { ok: false, error: "This company has no open preparation problem. Nothing was changed." };
  let desc;
  try { desc = readDescriptor(path.dirname(dir)); } catch { desc = null; }
  let healed = "on open";
  if (!(desc && desc.engine === "native")) {
    const done = await healBooksFolder({ install: installRoot(root), dir, statements: healStatements() });
    if (!done.ok) return { ok: false, error: `The books could not be opened for the repair: ${done.error || "no answer"}. Nothing was changed.` };
    healed = "now";
  }
  clearPrepareProblem(root, id);
  try { fs.appendFileSync(path.join(root, "books", "books-repair.log"), `${new Date().toISOString()} ${dir} prepare repair (${healed}) for: ${problem.error}\n`); } catch { /* answer matters */ }
  return { ok: true, healed, error: problem.error };
}

/** Runs the choice made after the stop message ("Restore latest safety copy" or "Start new empty books"). */
export async function applyGuardAction(root) {
  const action = takeGuardAction(root);
  if (!action) return null;
  const notice = readMissingNotice(root, 15 * 60 * 1000);
  if (action.action === "empty") {
    dropBooksMarker(root);
    clearMissingNotice(root);
    return { action: "empty" };
  }
  const pgdata = notice ? path.resolve(notice.pgdata) : "";
  const rootKey = path.resolve(root) + path.sep;
  if (action.action === "repair") {
    if (!pgdata || !(pgdata + path.sep).startsWith(rootKey)) return null;
    const done = await repairCompanyBooks(root, pgdata);
    if (!done.ok) {
      throw new BooksDamagedError({ ...damagedProblem({ pgdata, copy: null, error: "" }), message: `The repair did not work.\n\n${done.error}\n\nNothing was deleted. Send books-startup.log to the developer.` });
    }
    clearMissingNotice(root);
    return { action: "repair", file: done.copy.file };
  }
  const file = restorableCopy(root, action.file);
  if (!pgdata || !file || !(pgdata + path.sep).startsWith(rootKey)) return null;
  await restoreSafetyCopyFile(root, file, pgdata);
  clearMissingNotice(root);
  return { action: "restore", file };
}

async function syncLock(root, force = false) {
  const { config, state } = readProtection(root);
  const user = currentWindowsUser();
  if (config.lock) {
    // Each program start applies the lock again (an uninstall takes it off); later checks only act when the record is missing.
    if (!force && state.lockAt && state.lockUser === user && !state.lockError) return;
    const res = await applyLock(root);
    writeProtection(root, {
      state: res.ok
        ? { lockAt: new Date().toISOString(), lockUser: user, lockError: "" }
        : { lockAt: "", lockUser: "", lockError: res.skipped ? "" : String(res.error || "The lock was not applied.") },
    });
    return;
  }
  if (state.lockAt) {
    const res = await removeLock(root);
    writeProtection(root, { state: res.ok ? { lockAt: "", lockUser: "", lockError: "" } : { lockError: String(res.error || "") } });
  }
}

let copyWaitSince = 0;

async function copyTick(root) {
  // While a new company is being created the open books are the empty new ones: never copy them under the old company's name.
  if (readPending()) return;
  const { config, state } = readProtection(root);
  const id = openCompanyId();
  if (!copyDue(config, state, id)) return;
  // Fix 165: wait for a quiet moment; a copy that is due but never finds one is made anyway after 30 minutes.
  // Fix 955: quiet = nobody clicked, typed or saved. What an open window asks by itself does not count.
  const waited = (copyWaitSince ||= Date.now());
  if (userQuietMs() < USER_QUIET_MS && Date.now() - waited < 30 * 60_000) return;
  copyWaitSince = 0;
  const res = await makeSafetyCopy(safetyFolder(root, config), id, config.copyKeep);
  if (res.busy) return;
  noteCopyResult(root, id, res);
}

let statsBusy = false;
let statsFirstTimer = null;

/**
 * Fix 750: PGlite books have no autovacuum, so tables that were never analysed (or grew a lot since) make the planner pick slow plans.
 * Analyse only those tables, in a quiet moment (nobody works, no save open). Native PostgreSQL does this by itself.
 */
export async function statisticsTick() {
  if (statsBusy || openEngine === "native" || !pg || closing || switching) return [];
  if (txSession || pgInTx || queue.length || pumping) return [];
  if (userQuietMs() < Number(process.env.SJMR_STATS_QUIET_MS ?? USER_QUIET_MS)) return [];
  statsBusy = true;
  try {
    const started = Date.now();
    const done = await refreshStatistics((text) => runSql("__stats__", text, []));
    if (done.length) console.log(`[startup] planner statistics refreshed for ${done.length} tables in ${Date.now() - started}ms`);
    return done;
  } finally {
    statsBusy = false;
  }
}

let protectionTimer = null;

/** Main PC only (called by run.mjs after the books open). One check every 5 minutes. */
export function startProtectionLoops(root) {
  stopProtectionLoops();
  let first = true;
  const tick = () => {
    void syncLock(root, first).catch(() => undefined);
    first = false;
    void copyTick(root).catch(() => undefined);
    void statisticsTick().catch(() => undefined);
  };
  protectionTimer = setInterval(tick, 5 * 60_000);
  protectionTimer.unref?.();
  // The first look comes one minute after the books open, so a slow ledger is not slow for the first five minutes.
  statsFirstTimer = setTimeout(() => void statisticsTick().catch(() => undefined), 60_000);
  statsFirstTimer.unref?.();
}

export function stopProtectionLoops() {
  if (protectionTimer) clearInterval(protectionTimer);
  protectionTimer = null;
  if (statsFirstTimer) clearTimeout(statsFirstTimer);
  statsFirstTimer = null;
}

function protectionStatus(root) {
  const { config, state } = readProtection(root);
  const folder = safetyFolder(root, config);
  const id = openCompanyId();
  return {
    ok: true,
    config,
    state,
    windows: process.platform === "win32",
    company: id,
    folder,
    // Audit BUG-02: native companies keep pg_dump copies in <folder>/native; show them with the older PGlite copies, newest first.
    copies: [...(openEngine === "native" ? listNativeCopies(folder, id) : []), ...listSafetyCopies(folder, id)]
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .slice(0, 10)
      .map(({ name, size, at }) => ({ name, size, at })),
    diskReason: diskStopReason(),
    diskSafety: diskStopped() ? "stopped" : config.flushOff ? "unsafe" : preparing.active ? "preparing" : "on",
    preparing: preparing.active ? { done: preparing.done, total: preparing.total } : null,
    engine: pg ? pg.kind || "thread" : null,
  };
}

/** Developer → Database (read-only). No password and no pass-file content is ever part of the answer. */
export async function databaseStatus(root) {
  const { config, state } = readProtection(root);
  const folder = safetyFolder(root, config);
  const id = openCompanyId();
  const engine = pg ? (openEngine === "native" ? "native" : "pglite") : null;
  const out = { ok: true, engine, open: Boolean(pg), company: id, busy: booksBusy(), switching: Boolean(switching), ...perfSnapshotLite() };
  let server = { connected: false, version: "", database: "", dbBytes: null, ms: null, error: "" };
  if (pg && !switching) {
    const t0 = Date.now();
    try {
      const rows = await runSql("dev-status", "select current_setting('server_version') as v, current_database() as d, pg_database_size(current_database())::bigint as s", []);
      server = { connected: true, version: String(rows[0]?.v || ""), database: String(rows[0]?.d || ""), dbBytes: rows[0]?.s == null ? null : Number(rows[0].s), ms: Date.now() - t0, error: "" };
    } catch (err) {
      server = { ...server, ms: Date.now() - t0, error: String(err instanceof Error ? err.message : err).slice(0, 200) };
    }
  } else if (switching) server.error = "A company switch is running.";
  else server.error = "The books are not open.";
  out.server = server;
  if (engine === "native" || (!engine && readClusterInfo(root))) {
    const cluster = readClusterInfo(root);
    const pgBin = process.env.SJMR_PG_BIN || path.join(installRoot(root), "pgsql", "bin");
    const dataFolder = cluster ? path.join(cluster.dir, "pg18") : path.join(root, "books", "native", "pg18");
    out.native = {
      service: await serviceInfo(),
      host: String(cluster?.host || "127.0.0.1"),
      port: Number(cluster?.port || NATIVE_DEFAULT_PORT),
      user: String(cluster?.user || ""),
      clusterId: cluster?.clusterId ? String(cluster.clusterId) : "",
      pgVersion: cluster?.pgVersion ? String(cluster.pgVersion) : "",
      database: openDescriptor?.native?.database ? String(openDescriptor.native.database) : server.database,
      configFolder: cluster?.dir || path.join(root, "books", "native"),
      dataFolder,
      dataFolderFound: fs.existsSync(dataFolder),
      pgBin,
      pgBinFound: fs.existsSync(pgBin),
    };
  }
  if (engine === "pglite") {
    const dir = openBooksDir ? path.resolve(openBooksDir) : "";
    out.pglite = { dataFolder: dir, ...(dir ? folderSize(dir) : { bytes: null, partial: false }) };
  }
  out.copies = copiesSummary([...(openEngine === "native" ? listNativeCopies(folder, id) : []), ...listSafetyCopies(folder, id)], { keep: config.copyKeep, folder, state });
  out.checkedAt = new Date().toISOString();
  return out;
}

function perfSnapshotLite() {
  return { queueLength: queue.length, holderAgeMs: txHeldSince ? Math.max(0, Date.now() - txHeldSince) : 0, inTransaction: Boolean(txSession || pgInTx) };
}

/** What the Backup screen talks to (through /__desktop/protection). */
export function protectionApi(root) {
  return {
    status: () => protectionStatus(root),
    async save(body) {
      const patch = {};
      for (const key of ["lock", "copies", "guard", "verifyNative"]) if (typeof body?.[key] === "boolean") patch[key] = body[key];
      if (body?.copyEveryHours != null) patch.copyEveryHours = body.copyEveryHours;
      if (body?.copyKeep != null) patch.copyKeep = body.copyKeep;
      if (typeof body?.copyFolder === "string") {
        const folder = body.copyFolder.trim();
        if (folder) {
          if (!path.isAbsolute(folder)) return { ok: false, error: "Type the full folder path, for example D:\\SJMR-Copies." };
          try {
            fs.mkdirSync(folder, { recursive: true });
            const probe = path.join(folder, `.sjmr-write-test-${process.pid}`);
            fs.writeFileSync(probe, "x");
            fs.rmSync(probe, { force: true });
          } catch {
            return { ok: false, error: "That folder cannot be written. Choose another folder or drive." };
          }
        }
        patch.copyFolder = folder;
      }
      // The Administrator changed how many copies are kept: remember it was chosen, so a later default change never overrides it.
      if (patch.copyKeep !== undefined && Number(patch.copyKeep) !== readProtection(root).config.copyKeep) patch.copyKeepByUser = true;
      writeProtection(root, { config: patch });
      await syncLock(root);
      return protectionStatus(root);
    },
    async copyNow() {
      if (readPending()) return { ...protectionStatus(root), copy: { ok: false, busy: true } };
      const { config } = readProtection(root);
      const id = openCompanyId();
      let res;
      try {
        res = await makeSafetyCopy(safetyFolder(root, config), id, config.copyKeep);
      } catch (e) {
        res = { ok: false, error: `Safety copy failed: ${e instanceof Error ? e.message : String(e)}` };
      }
      if (!res.busy) noteCopyResult(root, id, res);
      return { ...protectionStatus(root), copy: res };
    },
  };
}

let nativeProvisioner = requestNativeCompanyDb;
/** Where database-engine.json and pgsql\ are (the install folder; SJMR_ENGINE_INSTALL_DIR for tests). */
function engineInstallDir(root) { return process.env.SJMR_ENGINE_INSTALL_DIR || installRoot(root); }
let nativeReadyCheck = (root) => checkNativeReady({ root });
/** Tests only: replace the check that the PostgreSQL service is running and answering before an elevated step. */
export function setNativeReadyCheckForTests(fn) { nativeReadyCheck = fn || ((root) => checkNativeReady({ root })); }

// The elevated database operations (move, go back, PostgreSQL install / update) run for minutes in a hidden administrator window. The main PC
// remembers which one is running so every window of this PC can lock itself and show its position (the Companies screen bar and the app-wide watcher).
let nativeOpNow = null;
let nativeLast = null; // how the newest one ended (kept 15 minutes), so a window that was away still sees the reason
export async function trackNativeOp(kind, title, fn, failedOf = null) {
  if (nativeOpNow) throw Object.assign(new Error("Another database operation is running. Wait until it finishes. Nothing was changed."), { code: "MAINTENANCE_RUNNING" });
  if ((kind === "install-package" || kind === "update-package") && companyOpsRunning > 0) throw Object.assign(new Error("A company is being opened, created, moved or deleted. Try again when it has finished. Nothing was changed."), { code: "COMPANY_OP_RUNNING" });
  nativeOpNow = { kind, title, startedAt: Date.now(), mark: cliLogMark(rootDir) };
  try {
    const result = await fn();
    const bad = failedOf ? String(failedOf(result) || "") : "";
    nativeLast = { kind, title, ok: !bad, error: bad.slice(0, 300), endedAt: Date.now() };
    return result;
  } catch (err) {
    nativeLast = { kind, title, ok: false, error: String(err && err.message || err).slice(0, 300), endedAt: Date.now() };
    throw err;
  } finally { nativeOpNow = null; }
}
/** { active: false } or the running operation with its position read from the step's own log lines. */
export function nativeProgressNow() {
  if (!nativeOpNow) return { active: false, last: nativeLast && Date.now() - nativeLast.endedAt < 15 * 60_000 ? nativeLast : null };
  const p = readNativeProgress(rootDir, nativeOpNow.kind, nativeOpNow.mark);
  return { active: true, kind: nativeOpNow.kind, title: nativeOpNow.title, startedAt: nativeOpNow.startedAt, fraction: p.fraction, label: p.label };
}

/** Tests only: replace the elevated "create database" step. */
export function setNativeProvisionerForTests(fn) { nativeProvisioner = fn || requestNativeCompanyDb; }

/**
 * First company on a PostgreSQL install: the empty main books (opened as PGlite at first start) are replaced by a new
 * database before any company data is saved. Only while setup is pending and nothing is saved yet; otherwise unchanged.
 */
async function ensureFirstCompanyEngine(requested) {
  if (requested !== undefined && requested !== "pglite" && requested !== "native") throw new Error("Choose PGlite or PostgreSQL.");
  if (requested === "pglite") {
    if (openEngine === "native") throw new Error("PostgreSQL was already selected for this company. Resume its setup.");
    return;
  }
  if (requested === "native" && !postgresAllowed(currentLicense())) throw new Error("This licence does not include PostgreSQL. Choose PGlite or enable the PostgreSQL permission.");
  if (requested === "native" && engineForNewCompany(engineInstallDir(rootDir)) !== "native") throw new Error("Set up PostgreSQL before creating the company. Nothing was changed.");
  if (openEngine === "native" || engineForNewCompany(engineInstallDir(rootDir)) !== "native") return;
  if (!postgresAllowed(currentLicense())) return; // pre-merge review finding 4: the first company stays on the standard database without the licence permission
  const defaultPg = path.resolve(path.join(rootDir, "books", "pgdata"));
  if (!openBooksDir || path.resolve(openBooksDir) !== defaultPg) return;
  if ((await pgRows("select id from settings where id = 'company'", []))[0]) return;
  const companyDir = path.join(rootDir, "books");
  const made = await nativeProvisioner({ installDir: installRoot(rootDir), root: rootDir, companyDir, companyId: "main" });
  if (!made.ok) throw Object.assign(new Error(made.error), { code: made.code || "CREATE_DB_FAILED" });
  await closeBooks();
  await initBooks(rootDir);
  if (openEngine !== "native") throw new Error("The new PostgreSQL database did not open. Nothing was saved. Try again.");
}

// Only installations created by this version receive this marker. Existing books never enter setup.
function firstCompanyFile() { return path.join(rootDir, "books", "first-company.json"); }
function firstCompanySetup() {
  try {
    const value = JSON.parse(fs.readFileSync(firstCompanyFile(), "utf8"));
    return value.state === "pending" ? value : null;
  } catch { return null; }
}
function writeFirstCompany(value) {
  const file = firstCompanyFile();
  fs.writeFileSync(file + ".tmp", JSON.stringify(value));
  fs.renameSync(file + ".tmp", file);
}
async function assertFirstCompanyEmpty() {
  if (!firstCompanySetup() || readPending()) throw new Error("First company setup is not available.");
  const registered = readCompanyRegistry(rootDir);
  if (registered && (registered.companies.length !== 1 || registered.active !== "main")) throw new Error("Existing companies cannot be changed by first company setup.");
  for (const table of ["invoices", "purchases", "vouchers", "customers", "suppliers", "items", "receipts", "vendor_payments", "employees"]) {
    if ((await pgRows(`select 1 from ${table} limit 1`, []))[0]) throw new Error("Existing data was found. First company setup cannot replace it.");
  }
}

async function checkBackupBeforeRestore(file, opts = {}) {
  renameLegacyBackupTables(file);
  if (!file || file.app !== "sjmr-accounting" || !file.tables || Array.isArray(file.tables)) throw new Error("Choose an SJMR company backup file.");
  const settings = file.tables.settings;
  const company = Array.isArray(settings) ? settings.find(row => row?.id === "company") : null;
  if (!company || !String(company.company_name || "").trim()) throw new Error("The backup has no company details.");
  const country = backupCountryOf(file);
  const supported = companyCountry(country.code);
  if (!supported || supported.regime !== country.regime) throw new Error(COUNTRY_NOT_AVAILABLE);
  assertCountryLicensed(supported.code);
  // Fix 179: the first company may be a bundled demo company; then it must really be that file.
  if (opts.demo === true && !isDemoCompanyName(supported.code, company.company_name)) throw new Error("This is not the demo company file.");
  // The header and the books themselves must describe the same country.
  assertBackupCountry({ tables: file.tables }, country);
  const columns = await pgRows("select table_name, column_name from information_schema.columns where table_schema = 'public'", []);
  const available = new Map();
  for (const column of columns) {
    if (!available.has(column.table_name)) available.set(column.table_name, new Set());
    available.get(column.table_name).add(column.column_name);
  }
  for (const [table, rows] of Object.entries(file.tables)) {
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("The backup contains invalid table data.");
    if (!TABLE_OK.has(table) && rows.length) throw new Error(`This backup contains an unsupported table (${table}). Use the same or a newer SJMR version to restore it.`);
    for (const row of rows) for (const key of Object.keys(row)) {
      if (!available.get(table)?.has(key)) throw new Error(`This backup contains an unsupported field (${table}.${key}). Use the same or a newer SJMR version to restore it.`);
    }
  }
  return { country, supported, company };
}

async function restoreFirstCompany(file, opts = {}) {
  assertYearEndBackup(file);
  const status = await booksStatus();
  if (!booksAreVirgin(status)) throw new Error("Restore is only available before the first company is created. Existing books were not changed.");
  const { country } = await checkBackupBeforeRestore(file, opts);
  const previous = firstCompanySetup();
  writeFirstCompany({ state: "pending", restoring: true });
  try {
    await importBooks(file, country);
    // Older snapshots can lack the explicit country fields; preserve the detected backup country once.
    await pgRows("update settings set country_code = $1, tax_regime = $2 where id = 'company' and (coalesce(country_code, '') = '' or coalesce(tax_regime, '') = '')", [country.code, country.regime]);
    await checkpointNow();
    await registerExistingMain(rootDir);
    if (opts.demo === true) markRegistryDemo(rootDir, "main");
    writeFirstCompany({ state: "complete" });
  } catch (err) {
    if (!(await pgRows("select id from settings where id = 'company'", []))[0]) writeFirstCompany(previous);
    throw err;
  }
}

async function openSchema() {
  schemaBusy = true;
  const companyId = openBooksDir ? companyIdForPath(rootDir, path.resolve(openBooksDir)) : "";
  try {
    // Fix 449: old indexes a later migration replaced are removed first; a failure here is remembered for Check books
    await healSchema((text) => pg.query(text));
    await applyMigrations(pg);
    await ensureFeatureTables(pg);
    clearPrepareProblem(rootDir, companyId);
  } catch (err) {
    notePrepareProblem(rootDir, companyId, err);
    throw err;
  } finally {
    schemaBusy = false;
  }
  // Fix 409 / 411: a per-company switch change (UAE item line VAT rounding, incl. VAT rate to 2 decimals) the licence admin
  // sent while this company was closed goes into its books now
  if (openBooksDir) {
    try {
      await applyPendingSwitches(path.dirname(path.resolve(openBooksDir)), (text, params) => pgRows(text, params));
    } catch {
      /* the change stays queued for the next open */
    }
  }
}

/** Fix 409: what the licence admin's per-company VAT rows need. */
function vatLineDeps() {
  return {
    registry: readCompanyRegistry(rootDir),
    companyDir: (row) => path.dirname(path.resolve(resolveCompanyPath(rootDir, row.path))),
    openDir: openBooksDir ? path.dirname(path.resolve(openBooksDir)) : "",
    query: (text, params) => booksQuery(text, params),
  };
}

export function restoreCheckMemoryAllowed(bytes, freeBytes = os.freemem()) {
  return Number.isFinite(bytes) && bytes >= 0 && bytes <= 64 * 1024 * 1024 && Number.isFinite(freeBytes) && freeBytes >= 1024 * 1024 * 1024;
}

const RESTORE_CHECK_MEMORY = Symbol("temporary backup restore check");
export async function initRestoreCheckBooks(root) {
  if (pg || !root || !fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink() || fs.readdirSync(root).length) throw new Error("A restore check requires a new empty temporary folder and no open company.");
  return initBooks(root, undefined, RESTORE_CHECK_MEMORY);
}

export async function initBooks(root, dataDir, scratchMode) {
  const memory = scratchMode === RESTORE_CHECK_MEMORY;
  const initStarted = Date.now();
  rootDir = root;
  closing = false;
  if (!dataDir) sweepUnregisteredCompanies(root);
  const defaultPg = path.resolve(path.join(root, "books", "pgdata"));
  let chosen = "";
  if (dataDir) chosen = path.resolve(dataDir);
  else {
    const reg = readCompanyRegistry(root);
    const active = reg?.companies?.find((item) => item.id === reg.active);
    if (active?.path) chosen = path.resolve(resolveCompanyPath(root, active.path));
  }
  if (!chosen) chosen = defaultPg;
  recoverCopySwap(chosen);
  if (process.env.SJMR_TEST_NATIVE_ADMIN) await provisionTestNativeCompany(chosen);
  const planOpts = { nativeEnabled: nativeEnabled(engineInstallDir(root), readProtection(root).config) };
  let plan;
  try { plan = openPlan(chosen, planOpts); }
  catch (e) {
    // Review H2: a move that was killed (or failed with the database service down) must not lock the books for ever.
    if (!e || e.code !== "BOOKS_MOVING") throw e;
    const undone = recoverUnfinishedMove(companyDirFor(chosen));
    if (!undone) throw e;
    console.log(`[books] an earlier move did not finish; the PGlite books were put back (${undone.actions.join(", ")})`);
    plan = openPlan(chosen, planOpts);
  }
  if (plan.engine === "native") return openNativeBooks(root, chosen, plan, initStarted, { dataDir, defaultPg });
  openEngine = "pglite";
  openDescriptor = plan.descriptor;
  openCompanyDir = plan.companyDir;
  assertBooksPresent(root, chosen);
  const freshInstall = !dataDir && !readCompanyRegistry(root) && chosen === defaultPg && !pgdataLooksUsed(defaultPg);
  const adoptExisting = !dataDir && !readCompanyRegistry(root) && chosen === defaultPg && pgdataLooksUsed(defaultPg);
  fs.mkdirSync(chosen, { recursive: true });
  if (!memory && chosen === defaultPg) adoptLegacyBooksIfEmpty(chosen);
  const install = installRoot(root);
  engineInThread = readProtection(root).config.booksInThread === true;
  engineOptions = enginePaths(install);
  const savedFlushOff = readProtection(root).config.flushOff === true;
  const testRun = !savedFlushOff && testRunSkipsFlush(chosen);
  const flushOff = savedFlushOff || testRun;
  if (flushOff) clearBaselineMarker(chosen);
  try {
    pg = memory
      ? createEngine({ ...engineOptions, memory: true }, { inThread: engineInThread })
      : createEngine({ ...engineOptions, dir: chosen, flushOff }, { inThread: engineInThread });
    openBooksDir = chosen;
    fnHost.resetScope();
    clearSnapshot(chosen); // left when the program was closed during a safety copy
    await pg.waitReady;
  } catch (err) {
    // Fix 218: books that were used before but cannot be opened (a crash damaged the files): say so and offer the repair, never crash or start empty books.
    try {
      await pg?.close();
    } catch {
      /* it never opened */
    }
    pg = null;
    openBooksDir = "";
    if (looksTransient(err) || !pgdataLooksUsed(chosen)) throw err;
    const copy = listSafetyCopies(safetyFolder(root, readProtection(root).config), companyIdForPath(root, chosen))[0] || null;
    throw new BooksDamagedError(damagedProblem({ pgdata: chosen, copy, error: err instanceof Error ? err.message : String(err) }));
  }
  if (memory) {
    console.log("[startup] temporary JSON restore check uses memory only");
  } else if (testRun) {
    console.log("[startup] books flush=OFF (node test run in a temp folder)");
  } else if (flushOff) {
    console.log("[startup] books flush=OFF (UNSAFE: power cut may damage books)");
  } else {
    const check = await pg.confirmFlush();
    if (!check.ok) {
      try {
        await pg.close();
      } catch {
        /* it confirmed nothing */
      }
      pg = null;
      openBooksDir = "";
      throw new Error("Saves could not be confirmed on disk. The books were not opened for writing. Restart SJMR Accounting.");
    }
    let baseline = "done";
    if (!fs.existsSync(baselineMarker(chosen))) {
      try {
        await pg.exec("checkpoint");
      } catch (err) {
        if (diskStopped()) throw err;
      }
      preparing = { active: true, done: 0, total: 0, abort: false };
      const mine = preparing;
      console.log("[startup] books baseline start");
      let settled;
      try {
        settled = await pg.baseline(chosen, {
          shouldAbort: () => mine.abort,
          onProgress: ({ done, total }) => {
            mine.done = done;
            mine.total = total;
            console.log(`[startup] books baseline ${done} of ${total}`);
          },
        });
      } finally {
        mine.active = false;
      }
      if (settled.aborted) {
        baseline = "aborted";
        console.log("[startup] books baseline stopped (the books were closed); it will run at the next open");
      } else if (settled.skipped || diskStopped()) {
        const attempt = settled.skipped ? noteBaselineAttempt(chosen, settled.skippedNames) : { partial: false };
        if (attempt.partial && !diskStopped()) {
          writeBaselineMarker(baselineMarker(chosen), { partial: true, skipped: settled.skippedNames });
          clearBaselineAttempts(chosen);
          baseline = "partial";
          console.log(`[startup] books baseline partial: these files were in use three times: ${settled.skippedNames.join(", ")}`);
        } else {
          baseline = "repeat";
          console.log("[startup] books baseline will repeat (a file was in use)");
        }
      } else {
        clearBaselineAttempts(chosen);
        writeBaselineMarker(baselineMarker(chosen));
        console.log(`[startup] books baseline done flushed=${settled.flushed}`);
      }
    }
    console.log(`[startup] books flush=on wal=fsync sync_commit=on fpw=on baseline=${baseline}`);
  }
  await openSchema();
  if (freshInstall && !(await pgRows("select id from settings where id = 'company'", []))[0]) {
    writeFirstCompany({ state: "pending" });
  }
  await checkpointNow();
  recordBooksMarker(root, chosen);
  if (checkpointTimer) clearInterval(checkpointTimer);
  checkpointTimer = setInterval(() => {
    void checkpoint();
  }, CHECKPOINT_TIMING.everyMs);
  if (typeof checkpointTimer.unref === "function") checkpointTimer.unref();
  startLicenseWatch();
  scheduleStaffSync();
  // A restored/legacy company populated before setup started remains an existing company.
  const setup = firstCompanySetup();
  if (setup && !setup.draft && (await pgRows("select id from settings where id = 'company'", []))[0]) {
    writeFirstCompany({ state: "complete" });
  }
  if (adoptExisting && !firstCompanySetup()) await registerExistingMain(root);
  startupLog("books opened", initStarted);
  return pg;
}

// Native company (descriptor engine=native, flag ON): no PGlite folder, flush baseline or physical safety copy. A missing database or
// another cluster is an error, never "create an empty company" (Plan v3 4.2).
async function openNativeBooks(root, chosen, plan, initStarted, { dataDir = "", defaultPg = "" } = {}) {
  const desc = plan.descriptor;
  engineOptions = enginePaths(installRoot(root));
  engineInThread = false;
  const connection = nativeConnection(root);
  const registry = readCompanyRegistry(root);
  assertDatabaseUnshared(plan.companyDir, desc.native.database, (registry?.companies || []).map((c) => ({ id: c.id, dir: companyDirFor(resolveCompanyPath(root, c.path)) })));
  openNativeConn = { ...connection, pgBin: process.env.SJMR_PG_BIN || path.join(installRoot(root), "pgsql", "bin") };
  // Open item 53: the database service starts late after a boot (delayed automatic start). Wait for it (only for NATIVE_UNAVAILABLE)
  // instead of failing once and leaving this process idle.
  await waitForNativeOpen(async () => {
    try {
      pg = createEngine({}, { backend: "native", nativeEnabled: true, native: { connection, database: desc.native.database, clusterId: desc.native.clusterId || connection.clusterId || null } });
      openBooksDir = chosen;
      fnHost.resetScope();
      await pg.waitReady;
      const check = await pg.confirmFlush();
      if (!check.ok) throw Object.assign(new Error(`The database service is not set up to keep saves safe (${check.error}). The books were not opened.`), { code: "NATIVE_DURABILITY" });
    } catch (err) {
      try { await pg?.close(); } catch { /* never opened */ }
      pg = null;
      openBooksDir = "";
      throw err;
    }
  }, { log: (line) => console.log(line) });
  openEngine = "native";
  openDescriptor = desc;
  openCompanyDir = plan.companyDir;
  await openSchema();
  if (checkpointTimer) clearInterval(checkpointTimer);
  // the same first-company rules as the PGlite path (an empty main company starts setup; a filled one is registered)
  const mainNoRegistry = !dataDir && !readCompanyRegistry(root) && chosen === defaultPg;
  const hasCompany = Boolean((await pgRows("select id from settings where id = 'company'", []))[0]);
  if (mainNoRegistry && !hasCompany && !firstCompanySetup()) writeFirstCompany({ state: "pending" });
  startLicenseWatch();
  scheduleStaffSync();
  const setup = firstCompanySetup();
  if (setup && !setup.draft && hasCompany) writeFirstCompany({ state: "complete" });
  if (mainNoRegistry && hasCompany && !firstCompanySetup()) await registerExistingMain(root);
  noteTestNativeOpen(desc.native.database);
  startupLog(`books opened (native ${desc.native.database}, generation ${desc.migrationGeneration}, ${desc.state})`, initStarted);
  return pg;
}

export function openBooksEngine() {
  return { engine: openEngine, state: openDescriptor?.state || "ready", generation: openDescriptor?.migrationGeneration || 0, frozen: Boolean(migrationFreeze), database: openDescriptor?.native?.database || null, poolSize: pg?.poolSize || 1, stats: pg?.stats ? { ...pg.stats } : null };
}

export const CLIENT_VERSION_HEADER = "x-sjmr-client-version";
export const GENERATION_HEADER = "x-sjmr-books-generation";
/**
 * Plan v3 8.3 / 10 request gates, before any action or SQL runs:
 *  - frozen (migration in progress): every write refused, reads allowed;
 *  - native company: a request that names an older books generation is told to sign in again (409);
 *  - native company: writes need a client that reports a version >= minClientVersion;
 *  - native-unwritten: the first write is refused until an Administrator confirms the point of no return.
 */
/** Audit BUG-08: schema statements (CREATE/ALTER ... IF NOT EXISTS) are allowed for read-only licences but still change the
 *  database, so a migration freeze pauses them too. They do not ask for the first-save confirmation (no books data changes). */
export function sqlGateKind(text) {
  const query = classifySql(text) === "query";
  return { write: query && !licenseSqlAllowed(text), ddl: query && !viewerSqlAllowed(text) && licenseSqlAllowed(text) };
}

export function booksRequestGate(req, { write, ddl = false }) {
  if (migrationFreeze && (write || ddl)) {
    const unreachable = /did not answer/.test(String(migrationFreeze.actor || ""));
    return { status: 423, code: "BOOKS_MOVING", error: unreachable ? "The database did not answer after the PostgreSQL update, so saving stays paused. Close and open SJMR Accounting." : "Books are being moved. Saving is paused." };
  }
  if (openEngine !== "native" || !openDescriptor) return null;
  const sent = String(req?.headers?.[GENERATION_HEADER] || "").trim();
  if (sent && Number(sent) !== Number(openDescriptor.migrationGeneration)) return { status: 409, code: "BOOKS_GENERATION", error: "These books were moved. Please sign in again." };
  if (!write) return null;
  const min = openDescriptor.minClientVersion;
  const have = String(req?.headers?.[CLIENT_VERSION_HEADER] || "").trim();
  if (min && (!have || compareVersions(have, min) < 0)) return { status: 409, code: "CLIENT_TOO_OLD", error: "Update SJMR Accounting on this device before saving. The books were not changed." };
  if (openDescriptor.state === "native-unwritten" && !openDescriptor.firstNativeWriteAt) return { status: 409, code: "FIRST_NATIVE_WRITE", error: "An Administrator must confirm the move to the new database before the first save. The books were not changed." };
  return null;
}

/**
 * Plan v3 10: the point of no return. Only an Administrator, typing the company name. firstNativeWriteAt and native-live are
 * written durably and logged BEFORE any write can commit.
 */
export async function confirmFirstNativeWrite({ role, typedName, actor = "", pc = "" }) {
  if (openEngine !== "native" || !openDescriptor) throw new Error("These books are not in the new database.");
  if (openDescriptor.state !== "native-unwritten") return { ok: true, already: true, state: openDescriptor.state };
  if (!["ADMIN", "SUPERADMIN"].includes(String(role || "").toUpperCase())) throw Object.assign(new Error("Only an Administrator can confirm this."), { status: 403 });
  const name = await settingsCompanyName();
  const normalize = (value) => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
  if (!normalize(name) || normalize(typedName) !== normalize(name)) throw new Error("Type the company name exactly to confirm.");
  const next = { ...openDescriptor, state: "native-live", firstNativeWriteAt: new Date().toISOString() };
  writeDescriptor(openCompanyDir, next);
  logMigrationEvent(openCompanyDir, { event: "first-native-write-confirmed", actor, pc, generation: next.migrationGeneration });
  openDescriptor = readDescriptor(openCompanyDir);
  return { ok: true, state: openDescriptor.state };
}

/**
 * Plan v3 8.3 step 2 (quiesce before conversion): refuse new writes, let the save in progress finish (or cancel it after
 * timeoutMs with the existing 30 s lock rules), then report idle. The converter (Phase 6 updater) runs only after this.
 */
export async function quiesceForMigration({ timeoutMs = 30_000, actor = "", markDescriptor = true } = {}) {
  if (!pg) throw new Error("The books are not open.");
  migrationFreeze = { since: Date.now(), actor };
  if (openCompanyDir && markDescriptor) {
    const desc = readDescriptor(openCompanyDir) || { companyId: "", engine: "pglite", state: "ready", pglite: { path: path.basename(openBooksDir) }, migrationGeneration: 0 };
    if (desc.state === "ready") writeDescriptor(openCompanyDir, { ...desc, state: "frozen", frozenAt: new Date().toISOString() });
    logMigrationEvent(openCompanyDir, { event: "frozen", actor });
  }
  const until = Date.now() + timeoutMs;
  while ((txSession || pgInTx || pumping) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  if (txSession || pgInTx) await forceReleaseLock("books are being moved");
  await checkpointNow();
  return { ok: true, waitedMs: Date.now() - migrationFreeze.since };
}

export function releaseMigrationFreeze({ actor = "" } = {}) {
  if (!migrationFreeze) return { ok: true };
  migrationFreeze = null;
  if (openCompanyDir) {
    const desc = readDescriptor(openCompanyDir);
    if (desc && desc.state === "frozen") writeDescriptor(openCompanyDir, { ...desc, state: "ready" });
    logMigrationEvent(openCompanyDir, { event: "unfrozen", actor });
  }
  return { ok: true };
}

async function forceReleaseLock(reason) {
  const held = txSession;
  logTx("timeout", held, reason);
  try {
    if (pg) await pg.exec("rollback");
  } catch (err) {
    console.error("[books-tx] force rollback failed", err instanceof Error ? err.message : err);
  }
  txSession = null;
  pgInTx = false;
  txUntil = 0;
  txHeldSince = 0;
  if (held) markTxCancelled(held);
}

async function execQuery(session, text, params) {
  if (!pg) throw new Error("Books server is not ready");
  const sid = String(session || "anon");
  if ((txSession || pgInTx) && txUntil && Date.now() > txUntil) {
    await forceReleaseLock("transaction held the books lock for more than 30 seconds");
  }
  const kind = classifySql(text);
  if (cancelledTx.size) {
    const gate = cancelledTxGate(sid, text);
    if (!gate.ok) throw new Error(gate.error);
  }
  if (kind === "checkpoint") {
    if (txSession || pgInTx) return [];
    await checkpointNow();
    return [];
  }
  if (kind === "begin" || kind === "end" || kind === "savepoint-rollback") logTx(kind, sid, text);
  if (kind === "begin") {
    txSession = sid;
    txUntil = Date.now() + TX_LOCK_MS;
    if (!txHeldSince) txHeldSince = Date.now();
  }
  try {
    if (diskStopped() && sqlChangesBooks(text)) throw diskStopError();
    const result = await pg.query(text, Array.isArray(params) ? params : []);
    if (sqlWritesRows(text)) lastWriteAt = Date.now();
    if (/\b(insert|update|delete)\b[\s\S]{0,40}\bstaff_users\b/i.test(text)) staffTouched = true;
    if (kind === "begin") pgInTx = true;
    if (kind === "end") {
      pgInTx = false;
      txSession = null;
      txUntil = 0;
      txHeldSince = 0;
      if (/^commit\b/i.test(String(text || "").trim())) scheduleIdleCheckpoint();
    } else if (txSession === sid) {
      txUntil = Date.now() + TX_LOCK_MS;
    }
    if (staffTouched && !pgInTx) scheduleStaffSync();
    return result.rows || [];
  } catch (err) {
    if (err && err.code === "DISK_STOP") throw err;
    if (diskStopped() && sqlChangesBooks(text)) throw diskUncertainError();
    // Review finding 1: the engine refused a COMMIT that the database had already turned into a ROLLBACK (the transaction is over): release the
    // books lock, then report the save as NOT stored.
    if (kind === "end" && err && err.code === "COMMIT_ROLLED_BACK" && txSession === sid) {
      pgInTx = false;
      txSession = null;
      txUntil = 0;
      txHeldSince = 0;
    }
    if (kind === "begin" && txSession === sid) {
      txSession = null;
      txUntil = 0;
      txHeldSince = 0;
    }
    throw err;
  }
}

function perfSql(text) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(0, 80);
}

function recordJob(text, waitMs, ms) {
  const row = { at: new Date().toISOString(), ms, waitMs, kind: classifySql(text), sql: perfSql(text) };
  perfRows.push(row);
  if (perfRows.length > 200) perfRows.splice(0, perfRows.length - 200);
  if (ms > 300 || waitMs > 1000) console.log(`[books-perf] ${row.kind} run ${ms}ms wait ${waitMs}ms ${row.sql}`);
}

function perfSnapshot() {
  return {
    rows: perfRows.slice(-200),
    queueLength: queue.length,
    holderAgeMs: txHeldSince ? Math.max(0, Date.now() - txHeldSince) : 0,
  };
}

function runSql(session, text, params) {
  if (switching) return Promise.reject(new Error(COMPANY_SWITCH_SQL));
  return new Promise((resolve, reject) => {
    queue.push({ session: String(session || "anon"), text, params, enqueuedAt: Date.now(), resolve, reject });
    void pump();
  });
}

export function booksQuery(text, params) {
  return runSql("company", text, params || []);
}

const readsRunning = new Set();
function parallelRead(job) {
  if (openEngine !== "native" || !pg || typeof pg.read !== "function" || job.noParallel) return false;
  if (job.session === txSession || cancelledTx.has?.(job.session)) return false;
  if (classifySql(job.text) !== "query") return false;
  return /^\(*\s*select\b/i.test(String(job.text || "").trim()) && !/\bfor\s+(update|share|no\s+key|key\s+share)\b/i.test(job.text);
}
function startParallelRead(job) {
  const started = Date.now();
  const waitMs = Math.max(0, started - (job.enqueuedAt || started));
  const p = (async () => {
    try {
      const r = await pg.read(job.text, Array.isArray(job.params) ? job.params : []);
      if (r === null) {
        // it wrote after all (read-only refusal): back into the write queue, in front, unchanged
        queue.unshift({ ...job, noParallel: true });
        void pump();
        return;
      }
      recordJob(job.text, waitMs, Date.now() - started);
      job.resolve(r.rows || []);
    } catch (err) {
      recordJob(job.text, waitMs, Date.now() - started);
      job.reject(err);
    }
  })();
  readsRunning.add(p);
  p.finally(() => readsRunning.delete(p));
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length) {
      if ((txSession || pgInTx) && txUntil && Date.now() > txUntil) {
        await forceReleaseLock("transaction held the books lock for more than 30 seconds");
      }
      const idx = txSession ? queue.findIndex((j) => j.session === txSession) : 0;
      if (idx < 0) {
        pumping = false;
        setTimeout(() => {
          void pump();
        }, 20);
        return;
      }
      const job = queue.splice(idx, 1)[0];
      // Native (Plan 6.2/8.1): plain reads of sessions that do not hold the transaction go to the read pool in parallel; everything
      // else waits for those reads to finish and runs on the single writer in queue order (the per-company write queue).
      if (parallelRead(job)) {
        startParallelRead(job);
        continue;
      }
      if (readsRunning.size) await Promise.allSettled([...readsRunning]);
      const started = Date.now();
      const waitMs = Math.max(0, started - (job.enqueuedAt || started));
      try {
        const rows = await execQuery(job.session, job.text, job.params);
        recordJob(job.text, waitMs, Date.now() - started);
        job.resolve(rows);
      } catch (err) {
        recordJob(job.text, waitMs, Date.now() - started);
        job.reject(err);
      }
    }
  } finally {
    pumping = false;
  }
}

async function withCompanyName(status) {
  const pending = readPending();
  if (pending) {
    return { ...status, companyId: pending.id, companyName: pending.name, pending: true, country: companyCountry(pending.country)?.code || "", pendingDraft: pending.draft && typeof pending.draft === "object" ? pending.draft : {} };
  }
  let reg = readCompanyRegistry(rootDir);
  const now = Date.now();
  let settingsName = settingsNameValue;
  if (!settingsNameAt || now - settingsNameAt >= 10_000) {
    settingsName = pg ? await settingsCompanyName() : "";
    settingsNameAt = now;
    settingsNameValue = settingsName;
  }
  const active = (reg?.companies || []).find((item) => item.id === reg?.active);
  // Fix 182: the name of the company list entry follows the books only when these books ARE that company's books. While a new company is
  // being created, restored or cancelled the open books are another company's: its name must never be written onto the listed company.
  const booksAreActive = Boolean(active?.path) && Boolean(openBooksDir) && path.resolve(resolveCompanyPath(rootDir, active.path)) === path.resolve(openBooksDir);
  if (settingsName && active && booksAreActive && settingsName !== active.name) {
    const companies = reg.companies.map((item) => (item.id === active.id ? { ...item, name: settingsName } : item));
    reg = { ...reg, companies };
    writeCompanyRegistry(rootDir, reg);
  }
  const named = (reg?.companies || []).find((item) => item.id === reg?.active);
  return { ...status, companyName: named?.name || "", companyId: String(reg?.active || ""), firstSetupRequired: Boolean(firstCompanySetup()), booksEngine: openEngine, booksGeneration: openDescriptor?.migrationGeneration || 0, booksState: migrationFreeze ? "frozen" : openDescriptor?.state || "ready" };
}

// Public readiness polling never performs metadata writes or table counts.
let publicCompanyCache = null;
async function publicBooksStatus() {
  const busy = schemaBusy || preparing.active;
  const registry = readCompanyRegistry(rootDir);
  const active = registry?.companies?.find(row => row.id === registry.active);
  let hasCompany = Boolean(active?.name?.trim());
  if (pg && !busy) {
    const key = `${rootDir}:${registry?.active || ""}`;
    if (!publicCompanyCache || publicCompanyCache.engine !== pg || publicCompanyCache.key !== key || publicCompanyCache.until <= Date.now()) {
      const entry = { engine: pg, key, until: Date.now() + 5000, value: null };
      entry.value = runSql("__status__", "select 1 from settings where id = 'company' limit 1", [])
        .then(rows => Boolean(rows[0]))
        .catch(() => { if (publicCompanyCache === entry) publicCompanyCache = null; return hasCompany; });
      publicCompanyCache = entry;
    }
    hasCompany = await publicCompanyCache.value;
  }
  return { hasCompany, preparing: Boolean(busy), done: preparing.done, total: preparing.total, ready: Boolean(pg) && !busy };
}

export async function booksStatusLight() {
  if (schemaBusy) return withCompanyName({ hasCompany: false, preparing: true, done: preparing.done, total: preparing.total });
  if (preparing.active) return { hasCompany: false, preparing: true, done: preparing.done, total: preparing.total };
  if (!pg) return withCompanyName({ hasCompany: false });
  try {
    const company = await runSql("__status__", "select 1 from settings where id = 'company' limit 1", []);
    return withCompanyName({ hasCompany: Boolean(company[0]) });
  } catch {
    return withCompanyName({ hasCompany: false });
  }
}

export async function booksStatus() {
  if (schemaBusy) return withCompanyName({ hasCompany: false, preparing: true, invoices: 0, customers: 0, vouchers: 0, purchases: 0 });
  if (!pg) return withCompanyName({ hasCompany: false, invoices: 0, customers: 0, vouchers: 0, purchases: 0 });
  const count = async (table) => {
    try {
      const rows = await runSql("__status__", `select count(*)::int as n from ${table}`, []);
      return Number(rows[0]?.n || 0);
    } catch {
      return 0;
    }
  };
  try {
    const company = await runSql("__status__", "select id from settings where id = 'company'", []);
    return withCompanyName({
      hasCompany: Boolean(company[0]),
      invoices: await count("invoices"),
      customers: await count("customers"),
      vouchers: await count("vouchers"),
      purchases: await count("purchases"),
    });
  } catch {
    return withCompanyName({ hasCompany: false, invoices: 0, customers: 0, vouchers: 0, purchases: 0 });
  }
}

async function importBooks(file, expectedCountry) {
  renameLegacyBackupTables(file);
  assertYearEndBackup(file);
  if (!pg) throw new Error("Books server is not ready");
  if (!file?.tables || typeof file.tables !== "object") {
    throw new Error("This is not a books backup file.");
  }
  if (file.app && file.app !== "sjmr-accounting") {
    throw new Error("This is not a books backup file.");
  }
  const status = await booksStatus();
  if (!booksAreVirgin(status)) {
    throw new Error("Will not replace books that already have company, invoices or journals.");
  }
  // Empty books belong to the company being created (or the open company): the backup must be from the same country.
  const pending = readPending();
  const reg = readCompanyRegistry(rootDir);
  const openRow = pending || (reg?.companies || []).find((row) => row.id === reg.active);
  const openCode = countryText(openRow?.country) || DEFAULT_COMPANY_COUNTRY;
  assertBackupCountry(file, expectedCountry || { code: openCode, regime: openCode });
  await ensureFeatureTables({
    query: (text, params) => runSql("__feature__", text, params),
  });
  await pg.exec("begin");
  try {
    try {
      await pg.exec("set constraints all deferred");
    } catch {
      /* older snapshot */
    }
    const have = new Set();
    try {
      const rows = await pg.query(
        `select table_name from information_schema.tables
         where table_schema = 'public' and table_type = 'BASE TABLE'`,
      );
      for (const r of rows.rows || []) have.add(String(r.table_name));
    } catch {
      TABLES.forEach((t) => have.add(t));
    }
    for (const table of DELETE_ORDER) {
      if (!have.has(table)) continue;
      await pg.exec(`delete from ${table}`);
    }
    for (const table of TABLES) {
      if (!TABLE_OK.has(table) || !have.has(table)) continue;
      const rows = file.tables[table] || [];
      let colSet = null;
      try {
        const colsRows = await pg.query(
          `select column_name from information_schema.columns
           where table_schema = 'public' and table_name = $1`,
          [table],
        );
        colSet = new Set((colsRows.rows || []).map((r) => String(r.column_name).toLowerCase()));
      } catch {
        colSet = null;
      }
      for (const row of rows) {
        const cols = Object.keys(row || {}).filter((c) => {
          if (!/^[a-z0-9_]+$/i.test(c)) return false;
          if (!colSet) return true;
          return colSet.has(c.toLowerCase());
        });
        if (!cols.length) continue;
        const values = cols.map((c) => row[c]);
        const placeholders = cols.map((_, i) => `$${i + 1}`);
        await pg.query(
          `insert into ${table} (${cols.join(", ")}) values (${placeholders.join(", ")})`,
          values,
        );
      }
    }
    await pg.exec("commit");
    fnHost.resetScope();
    await checkpointNow();
  } catch (err) {
    try {
      await pg.exec("rollback");
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function readJson(req) {
  const max = bodyLimitFor(String(req && req.sjmrPath || ""));
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on("data", (c) => {
      size += c.length;
      if (size > max || req.sjmrTooBig) {
        const err = new Error("too large");
        err.statusCode = 413;
        if (typeof req.destroy === "function") req.destroy();
        fail(err);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString("utf8") || "{}";
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", fail);
    req.on("aborted", () => {
      const err = new Error(req.sjmrTooBig ? "too large" : "aborted");
      err.statusCode = req.sjmrTooBig ? 413 : 400;
      fail(err);
    });
  });
}

async function readJsonSoft(req, res) {
  try {
    return await readJson(req);
  } catch (err) {
    if (err && err.statusCode === 413) {
      sendJson(res, 413, { ok: false, error: "That request was too large. Nothing was changed." });
      return null;
    }
    return {};
  }
}

async function readJsonStrict(req, res) {
  try {
    return await readJson(req);
  } catch (err) {
    if (err && err.statusCode === 413) {
      sendJson(res, 413, { ok: false, error: "That request was too large. Nothing was changed." });
      return null;
    }
    throw err;
  }
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

function hashPasswordNode(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(String(password), salt, 100000, 32, "sha256");
  return `pbkdf2$100000$${salt.toString("base64")}$${hash.toString("base64")}`;
}

function verifyPasswordNode(password, stored) {
  if (!stored) return false;
  const value = String(stored);
  if (value.startsWith("plain$")) return value.slice(6) === password;
  const parts = value.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return value === password;
  const iterations = Number(parts[1]);
  const salt = Buffer.from(parts[2], "base64");
  const expected = Buffer.from(parts[3], "base64");
  if (!Number.isFinite(iterations) || iterations < 1 || !expected.length) return false;
  const actual = crypto.pbkdf2Sync(password, salt, iterations, expected.length, "sha256");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

const STAFF_ROLES = new Set(["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"]);

function staffRoleAllowed(role) {
  return STAFF_ROLES.has(String(role || "").toUpperCase());
}

function staffFromRow(row, extra = {}) {
  return {
    id: String(row.id || ""),
    user_id: String(row.user_id || ""),
    username: row.username == null ? null : String(row.username),
    name: String(row.name || extra.user || ""),
    email: row.email == null ? null : String(row.email),
    role: String(row.role || "VIEWER"),
    permissions: String(row.permissions || "{}"),
    is_active: true,
    must_change_password: Boolean(extra.mustChange),
  };
}

// Fix 915: a sign-in ends (or gets its new role) as soon as the user is changed in the books. What the password was is kept in memory only,
// as a fingerprint; a sign-in from before the program started is learned at the first look.
const passwordMark = (hash) => staffFingerprint({ password_hash: hash });
const verifiedMarks = new Map(), sessionMarks = new Map();
let staffTouched = false, staffTimer = null;
function scheduleStaffSync() {
  staffTouched = false;
  if (staffTimer) clearTimeout(staffTimer);
  staffTimer = setTimeout(() => void syncStaffSessions().catch(() => undefined), 250);
  staffTimer.unref?.();
}
/** Compares the sign-ins with the users of the open books. `keep` = the window that saved the change itself (its new password does not sign it out). */
async function syncStaffSessions(keep = "") {
  if (staffTimer) { clearTimeout(staffTimer); staffTimer = null; }
  const live = () => Object.entries(readSessions()).filter(([, row]) => row && !row.logoutAt);
  if (!live().length) return;
  const books = fnHost.scopeNow();
  const rows = await runSql("staff-sync", "select user_id, username, role, is_active, password_hash from staff_users", []);
  if (!rows.length || books !== fnHost.scopeNow()) return;
  const all = readSessions();
  for (const id of sessionMarks.keys()) if (!all[id]) sessionMarks.delete(id);
  for (const [id, row] of live()) {
    const user = rows.find((u) => (row.userId ? String(u.user_id || "") === row.userId : String(u.username || "").toLowerCase() === String(row.username || "").toLowerCase()));
    const known = sessionMarks.get(id), mark = user ? passwordMark(user.password_hash) : "";
    const off = user ? [false, 0, "f", "false"].includes(user.is_active) || !staffRoleAllowed(user.role) : Boolean(known);
    if (off || (user && known && known !== mark && id !== keep)) {
      recordLogout(id, row.ip, { reason: "account", action: off ? "Signed out: the user was switched off or removed" : "Signed out: the password was changed" });
      continue;
    }
    if (!user) continue;
    sessionMarks.set(id, mark);
    const role = String(user.role).toUpperCase();
    if (role === row.role) continue;
    const map = readSessions();
    if (map[id]) { map[id].role = role; writeSessions(map); }
  }
}

async function loginStaff(username, password, ip = "") {
  const user = String(username || "")
    .trim()
    .toLowerCase();
  const pass = String(password || "");
  if (!user) throw new Error("Username is required");
  if (!pass) throw new Error("Password is required");
  const paused = loginLockMessage(user, Date.now(), ip);
  if (paused) throw new Error(paused);
  const rows = await runSql("login", `select * from staff_users
     where lower(coalesce(username, '')) = $1 or lower(coalesce(email, '')) = $1
     limit 1`, [user]);
  const row = rows[0];
  if (!row) throw new Error(recordLoginFailure(user, Date.now(), ip));
  // Fix 915: only who knows the password hears that the user is switched off
  if (!verifyPasswordNode(pass, row.password_hash)) throw new Error(recordLoginFailure(user, Date.now(), ip));
  const active = row.is_active;
  if (active === false || active === 0 || active === "f" || active === "false") {
    throw new Error("This account is disabled");
  }
  if (!staffRoleAllowed(row.role)) throw new Error("This user's role is invalid. Ask the administrator.");
  clearLoginLock(user, ip);
  const stored = String(row.password_hash || "");
  let mark = passwordMark(stored);
  if (!stored.startsWith("pbkdf2$")) {
    try {
      const better = hashPasswordNode(pass);
      await runSql("login", "update staff_users set password_hash = $1 where id = $2", [better, row.id]);
      // the same password, stored better: nobody is signed out for it
      for (const [id, s] of Object.entries(readSessions())) if (s?.userId && s.userId === String(row.user_id) && sessionMarks.has(id)) sessionMarks.set(id, passwordMark(better));
      mark = passwordMark(better);
    } catch {
      /* keep signing in */
    }
  }
  verifiedMarks.set(String(row.user_id || ""), mark);
  const flagged = loginMustChange(row);
  return staffFromRow(row, { user, mustChange: flagged });
}

export function loginMustChange(row) {
  return row?.must_change_password === true || row?.must_change_password === "t" || row?.must_change_password === 1;
}

async function changeStaffPassword(sessionId, current, next, ip = "") {
  const pass = String(next || "");
  if (pass.length < 4) throw new Error("Password must be at least 4 characters");
  const map = readSessions();
  const sess = map[String(sessionId || "")];
  if (!sess || sess.logoutAt) throw new Error("Sign in first");
  const userId = sess.userId || "";
  const username = String(sess.username || "").toLowerCase();
  const rows = userId
    ? await runSql("login", "select * from staff_users where user_id = $1 limit 1", [userId])
    : await runSql(
        "login",
        "select * from staff_users where lower(coalesce(username,'')) = $1 limit 1",
        [username],
      );
  const row = rows[0];
  if (!row) throw new Error("Unknown user");
  // Fix 915: the same pause as at sign-in
  const paused = loginLockMessage(username, Date.now(), ip);
  if (paused) throw new Error(paused);
  if (!verifyPasswordNode(String(current || ""), row.password_hash)) { recordLoginFailure(username, Date.now(), ip); throw new Error("Current password is wrong"); }
  const staffUser = String(row.username || "").toLowerCase();
  if (staffUser === "admin" && pass === "admin") throw new Error("Choose a password that is not the default");
  const hash = hashPasswordNode(pass);
  clearLoginLock(username, ip);
  sessionMarks.set(String(sessionId), passwordMark(hash)); // this window stays signed in, the other places sign in again
  try {
    await runSql(
      "login",
      "update staff_users set password_hash = $1, must_change_password = false where id = $2",
      [hash, row.id],
    );
  } catch {
    await runSql("login", "update staff_users set password_hash = $1 where id = $2", [hash, row.id]);
  }
}

export function lanInfo(port) {
  const enabled = readLanSettings().enabled === true;
  const urls = enabled ? lanAddresses(port) : [];
  return {
    enabled,
    port,
    urls,
    hint: urls[0] || `http://THIS-PC:${port}`,
  };
}

function dataRoot() {
  return rootDir || path.dirname(fileURLToPath(import.meta.url));
}
/** Audit BUG-01: the native connection plus where the pg tools are (<install>\pgsql\bin, or SJMR_PG_BIN for tests). */
export function nativeConnectionWithTools(root) {
  return { ...nativeConnection(root), pgBin: process.env.SJMR_PG_BIN || path.join(installRoot(root), "pgsql", "bin") };
}

function installRoot(root) {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const here = path.join(moduleDir, "..");
  const packed = (dir) => path.join(dir || "", "node_modules", "@electric-sql", "pglite", "dist", "index.js");
  if (root && fs.existsSync(packed(root))) return root;
  // Data folder chosen in setup: program files stay next to this file.
  if (fs.existsSync(packed(moduleDir))) return moduleDir;
  return here;
}
function netLogPath() {
  return path.join(dataRoot(), "network-log.json");
}
function sessPath() {
  return path.join(dataRoot(), "network-sessions.json");
}

export function pushNetLog(entry) {
  let list = [];
  try {
    const raw = JSON.parse(fs.readFileSync(netLogPath(), "utf8"));
    if (Array.isArray(raw)) list = raw;
  } catch {
    /* ignore */
  }
  list.unshift({ at: new Date().toISOString(), ...entry });
  try {
    fs.writeFileSync(netLogPath(), JSON.stringify(list.slice(0, 200), null, 2));
  } catch {
    /* ignore */
  }
}

export function readNetLog() {
  try {
    const raw = JSON.parse(fs.readFileSync(netLogPath(), "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

/**
 * Fix 295: the sessions file is read many times per request. The parsed map is kept in memory and used again while the file is unchanged
 * (same size and modified time, and not written in the last 30 ms); every caller gets its own copy, so a caller that changes a row and does not
 * write it back cannot damage the next reader. The file is written through a temporary file and a rename, so a crash in the middle of a write can no
 * longer leave a half file that reads as "nobody is signed in".
 */
let sessionsCache = null;
function sessionsStat() {
  try {
    const st = fs.statSync(sessPath());
    return { path: sessPath(), size: st.size, mtimeMs: st.mtimeMs, ino: st.ino };
  } catch {
    return null;
  }
}
function readSessions() {
  const st = sessionsStat();
  if (!st) return {};
  const c = sessionsCache;
  if (c && c.path === st.path && c.size === st.size && c.mtimeMs === st.mtimeMs && c.ino === st.ino && Date.now() - st.mtimeMs > 30) {
    return structuredClone(c.map);
  }
  try {
    const raw = JSON.parse(fs.readFileSync(st.path, "utf8"));
    const map = raw && typeof raw === "object" ? raw : {};
    sessionsCache = { ...st, map };
    return structuredClone(map);
  } catch {
    sessionsCache = null;
    return {};
  }
}
function writeSessions(map) {
  const file = sessPath();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2));
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* none */
    }
  }
  sessionsCache = null;
}

/**
 * Fix 358: a company switch clears every sign-in (switchBooks). While a NEW company is being created the window that asked still has to
 * save the company's details through the main PC, so its own sign-in is kept across that one switch and given back on Cancel; it is
 * dropped when the company is confirmed (the window then signs in to the new company).
 */
function takeSessionRow(sessionId) {
  const id = String(sessionId || "");
  if (!id) return null;
  const row = readSessions()[id];
  return row && !row.logoutAt ? { id, row } : null;
}

function reinstateSession(keep) {
  if (!keep || !keep.id || !keep.row) return;
  const map = readSessions();
  map[keep.id] = { ...keep.row, lastSeen: new Date().toISOString() };
  writeSessions(map);
  try {
    const file = path.join(dataRoot(), "company-switch.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(raw.ids)) fs.writeFileSync(file, JSON.stringify({ ids: raw.ids.filter((x) => x !== keep.id) }));
  } catch {
    /* no switch recorded */
  }
}

function dropSession(sessionId) {
  const id = String(sessionId || "");
  if (!id) return;
  const map = readSessions();
  if (!map[id]) return;
  delete map[id];
  writeSessions(map);
}

/** The text fields of the new company's details kept with the pending company, so a resumed setup (sign-in screen) loses nothing. */
const PENDING_DRAFT_KEYS = ["trn", "address", "phone", "email", "fyStart", "stateCode", "legalName", "currency", "currencySymbol", "invoiceDecimals", "generalTax"];
function pendingDraftOf(profile) {
  const draft = {};
  for (const key of PENDING_DRAFT_KEYS) {
    const value = profile && profile[key];
    if (value !== undefined && value !== null && String(value) !== "") draft[key] = String(value).slice(0, 2000);
  }
  return draft;
}

const ONLINE_MS = 90_000;

export function sessionState(row, now = Date.now(), idleMs = 600_000) {
  if (!row || row.logoutAt) return "gone";
  const seen = Date.parse(row.lastSeen || row.loginAt || "") || 0;
  if (!seen || now - seen > ONLINE_MS) return "gone";
  const windowMs = seatIdleMs();
  if (Number.isFinite(windowMs) && now - seen > windowMs) return "gone";
  const activeAt = Date.parse(row.lastActive || row.loginAt || "") || 0;
  const idle = Number(idleMs);
  if (!activeAt || (Number.isFinite(idle) && now - activeAt >= idle)) return "idle";
  return "active";
}

function sameStaffSession(row, staff) {
  const left = String(row?.userId || "");
  const right = String(staff?.user_id || "");
  if (left && right) return left === right;
  const a = String(row?.username || "").trim().toLowerCase();
  const b = String(staff?.username || "").trim().toLowerCase();
  return Boolean(a) && a === b;
}

export function enforceOneLogin({ staff, ip, device, loopback, now = Date.now(), apply = true, force = false }) {
  const role = String(staff?.role || "").toUpperCase();
  if (role === "SUPERADMIN") return { ok: true };
  const settings = readLanSettings();
  if (settings.oneLoginPerUser === false) return { ok: true };
  const idleMs = clampIdleMinutes(settings.takeoverIdleMinutes) * 60_000;
  const map = readSessions();
  const name = String(staff?.name || staff?.username || "User");
  const user = String(staff?.username || name);
  const storedDevice = loopback ? "" : String(device || "");
  const newLabel = storedDevice || String(ip || "");
  const newSeat = seatKey(storedDevice, ip);
  let mainBlock = null;
  const activeRows = [];
  const idleRows = [];
  const take = [];
  const otherSeat = (row, status) => ({
    ip: row.ip || "",
    via: row.via === "Tailscale" ? "Tailscale" : "LAN",
    app: clientAppLabel(row.ua),
    lastActive: row.lastActive || row.loginAt || "",
    status,
  });
  for (const [id, row] of Object.entries(map)) {
    if (!row || row.logoutAt) continue;
    if (!sameStaffSession(row, staff)) continue;
    const state = sessionState(row, now, idleMs);
    const mainPc = loopbackIp(row.ip) && !loopback;
    if (mainPc && (state === "active" || state === "idle")) {
      mainBlock = {
        ok: false,
        code: "main-pc",
        error: `${name} is signed in on the main PC. Sign out there first.`,
      };
      continue;
    }
    if (seatKey(row.device, row.ip) === newSeat) {
      take.push({ id, same: true });
      continue;
    }
    if (state === "active") {
      activeRows.push(otherSeat(row, "Active"));
      continue;
    }
    if (state === "idle" && force !== true) {
      idleRows.push(otherSeat(row, "Idle"));
      continue;
    }
    take.push({ id, same: false, oldIp: row.ip || "", oldUser: row.username || user });
  }
  if (mainBlock) return mainBlock;
  if (activeRows.length) {
    pushNetLog({ action: `Sign-in refused: ${user} in use on another computer`, user, ip });
    return {
      ok: false,
      code: "in-use",
      error: `${name} is signed in and in use on another computer.`,
      sessions: activeRows,
    };
  }
  if (idleRows.length) {
    return {
      ok: false,
      code: "idle",
      error: `${name} is already signed in on another computer and is idle. Sign out that computer?`,
      sessions: idleRows,
    };
  }
  const signOutTaken = () => {
    for (const item of take) {
      if (item.same) recordLogout(item.id, ip, { reason: "replaced" });
      else {
        recordLogout(item.id, ip, {
          replacedBy: newLabel,
          action: `Signed out ${item.oldUser} on ${item.oldIp} (idle) — signed in on another computer`,
        });
      }
    }
  };
  if (apply === false) return { ok: true, take: take.map((item) => item.id), signOutTaken };
  signOutTaken();
  return { ok: true };
}

export function networkSessionLive(sessionId, now = Date.now()) {
  const map = readSessions();
  const row = map[String(sessionId || "")];
  if (!row || row.logoutAt) return null;
  const role = String(row.role || "").toUpperCase();
  if (!staffRoleAllowed(role)) return null;
  const last = Date.parse(row.lastSeen || row.loginAt || "") || 0;
  const windowMs = seatIdleMs();
  if (!last || (Number.isFinite(windowMs) && now - last > windowMs)) return null;
  return { role, username: String(row.username || "") };
}

function requestIsLoopback(req) {
  return vpnRequestIsLoopback(req, process.env.SJMR_VPN_PROXY_SECRET || "");
}

function presentedHeader(req, name) {
  const header = req.headers[name];
  return String(Array.isArray(header) ? header[0] : header || "");
}

function presentedNetSession(req) {
  return presentedHeader(req, "x-sjmr-net-session");
}

/** Staff network session, or the signed-in Developer session on this PC. */
function hisecCaller(req) {
  const live = networkSessionLive(presentedNetSession(req));
  if (live) return { ok: true, username: live.username };
  const id = presentedHeader(req, "x-sjmr-superadmin-session");
  if (!id) return { ok: false, status: 401, error: clearedSessionError(req, "Sign in to this company first.") };
  if (!requestIsLoopback(req)) {
    // Remote Developer only: a remote-window proof from its approved IP. A main-PC proof never works remotely.
    if (remoteDeveloper(req)) return { ok: true, username: "superadmin" };
    return { ok: false, status: 403, error: "Not allowed" };
  }
  // On the main PC the Developer also needs the window's host token.
  if (!requestHostTrusted(req)) return { ok: false, status: 403, error: "Not allowed" };
  if (!superAdminSessionProof(rootDir, id, { ip: clientIp(req) }).ok) return { ok: false, status: 401, error: clearedSessionError(req, "Sign in to this company first.") };
  return { ok: true, username: "superadmin" };
}

/** Staff network session, or the signed-in SuperAdmin session. SuperAdmin does not get a staff session. */
export function actorRole(req, root = dataRoot()) {
  const proofId = presentedHeader(req, "x-sjmr-superadmin-session");
  if (proofId) {
    const proof = superAdminSessionProof(root, proofId, { ip: clientIp(req) });
    if (proof.ok && (requestIsLoopback(req) || proof.remote === true)) return "SUPERADMIN";
  }
  const live = networkSessionLive(presentedNetSession(req));
  return live?.role || "";
}

/** Remote Developer window from the licence admin: a remote proof from its approved IP.
 *  On the main PC the Developer is trusted through the host token instead (requestHostTrusted). */
function remoteDeveloper(req) {
  if (requestIsLoopback(req)) return false;
  const id = presentedHeader(req, "x-sjmr-superadmin-session");
  if (!id) return false;
  const proof = superAdminSessionProof(dataRoot(), id, { ip: clientIp(req) });
  return proof.ok && proof.remote === true;
}

function requestHostTrusted(req) {
  if (!requestIsLoopback(req)) return false;
  const header = req.headers["x-sjmr-host-token"];
  return hostTokenMatches(process.env.SJMR_HOST_OPEN_TOKEN || "", Array.isArray(header) ? header[0] : header);
}

async function gateCompanyChange(req, body) {
  if (!requestHostTrusted(req)) return { ok: false, status: 403, error: "Not allowed" };
  const live = networkSessionLive(presentedNetSession(req));
  let role = String(live?.role || actorRole(req) || "").toUpperCase();
  let username = live?.username || "";
  let viaPassword = false;
  if (role !== "ADMIN" && role !== "SUPERADMIN" && body?.username) {
    viaPassword = true;
    try {
      const staff = await loginStaff(body.username, body.password, clientIp(req));
      role = String(staff.role || "").toUpperCase();
      username = String(staff.username || body.username);
    } catch (err) {
      return { ok: false, status: 401, error: err instanceof Error ? err.message : "Wrong password" };
    }
  }
  if (role !== "ADMIN" && role !== "SUPERADMIN") return { ok: false, status: 403, error: "Not allowed" };
  return { ok: true, username: username || "superadmin", viaPassword };
}

/** Sign-in screen "Create new company" (Owner 2026-10-31): only while every company on this PC is a demo company. */
export function onlyDemoCompanies(reg) {
  const rows = reg?.companies || [];
  return rows.length > 0 && rows.every((row) => row.demo === true);
}

async function creatingAdminRow(username) {
  if (!username || username === "superadmin") return null;
  const rows = await runSql(
    "company",
    "select * from staff_users where lower(coalesce(username,'')) = lower($1) limit 1",
    [username],
  );
  return rows[0] || null;
}

function readLicenceHiSec() {
  try {
    const parsed = JSON.parse(fs.readFileSync(licenceHiSecPath(rootDir), "utf8"));
    if (parsed && typeof parsed.hash === "string" && parsed.hash.startsWith("pbkdf2$")) return parsed;
  } catch {
    /* this installation has no licence Hi-Sec */
  }
  return null;
}

/** Fix 958: `session` = the connection of the action that asks. A save that is open holds the books: read on another connection, the PIN would
 * wait for that save, and the save for the PIN (stopped after 30 seconds). */
export async function hiSecPinMatches(pin, session = "hisec") {
  const licence = readLicenceHiSec();
  if (licence) {
    if (!verifyPasswordNode(String(pin || ""), licence.hash)) return { ok: false, error: "Wrong Hi-Sec PIN" };
    return { ok: true, error: "" };
  }
  let rows;
  try {
    rows = await runSql(session, "select hi_sec_pin from settings where id = 'company'", []);
  } catch {
    return { ok: false, error: "Set a Hi-Sec PIN in Users & access first" };
  }
  const stored = String(rows[0]?.hi_sec_pin || "");
  if (!stored) return { ok: false, error: "Set a Hi-Sec PIN in Users & access first" };
  if (!verifyPasswordNode(String(pin || ""), stored)) return { ok: false, error: "Wrong Hi-Sec PIN" };
  return { ok: true, error: "" };
}

export function listOnline(now = Date.now()) {
  const map = readSessions();
  const windowMs = seatIdleMs();
  const idleMs = clampIdleMinutes(readLanSettings().takeoverIdleMinutes) * 60_000;
  const online = [];
  const devices = new Set();
  let dirty = false;
  for (const [id, s] of Object.entries(map)) {
    const last = Date.parse(s.lastSeen || s.loginAt || "") || 0;
    if (now - last > ONLINE_MS * 4 && s.logoutAt) {
      delete map[id];
      dirty = true;
      continue;
    }
    if (s.logoutAt || !last) continue;
    if (Number.isFinite(windowMs) && now - last > windowMs) continue;
    if (loopbackIp(s.ip)) continue;
    const device = String(s.device || "");
    devices.add(seatKey(device, s.ip));
    const state = sessionState(s, now, idleMs);
    online.push({
      seatId: seatIdFor(id),
      name: s.name || s.username || "",
      username: s.username || "",
      role: s.role || "",
      ip: s.ip || "",
      via: s.via === "Tailscale" ? "Tailscale" : "LAN",
      app: clientAppLabel(s.ua),
      device: device.slice(0, 8),
      loginAt: s.loginAt,
      lastSeen: s.lastSeen,
      lastActive: s.lastActive || "",
      status: state === "active" ? "Online" : state === "idle" ? "Idle" : "Away",
    });
  }
  if (dirty) writeSessions(map);
  return { online, seatsUsed: devices.size, maxClients: Number(currentLicense().maxClients) || 0 };
}

function findOpenSeat(seatId) {
  const want = String(seatId || "");
  if (!want) return null;
  const map = readSessions();
  for (const [id, row] of Object.entries(map)) {
    if (!row || row.logoutAt) continue;
    if (seatIdFor(id) === want) return { id, row };
  }
  return null;
}

export function recordLogin(staff, ip, device, meta = {}) {
  const role = String(staff.role || "").toUpperCase();
  if (!staffRoleAllowed(role)) return "";
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const map = readSessions();
  map[id] = {
    username: staff.username || "",
    name: staff.name || staff.username || "",
    role,
    userId: staff.user_id || "",
    ip: ip || "",
    device: String(device || ""),
    ua: String(meta.ua || "").slice(0, 200),
    via: signInVia(ip, meta.viaProxy === true),
    loginAt: now,
    lastSeen: now,
    lastActive: now,
  };
  writeSessions(map);
  const mark = verifiedMarks.get(String(staff.user_id || ""));
  if (mark) sessionMarks.set(id, mark);
  pushNetLog({
    action: "login",
    user: staff.username || staff.name,
    name: staff.name,
    ip,
    sessionId: id,
  });
  return id;
}

/** Fix 294: the Android app's Exit button. The sign-in stays (the next start needs no login) but the user shows as inactive at once. */
export function markAway(sessionId, ip) {
  const map = readSessions();
  const s = map[String(sessionId || "")];
  if (!s || s.logoutAt) return false;
  s.lastActive = new Date(0).toISOString();
  writeSessions(map);
  pushNetLog({ action: "Left the app (Exit)", user: s.username || s.name, name: s.name, ip: ip || s.ip });
  return true;
}

export function recordLogout(sessionId, ip, extra = {}) {
  const map = readSessions();
  const s = map[String(sessionId || "")];
  if (!s || s.logoutAt) return false;
  const now = new Date().toISOString();
  s.logoutAt = now;
  s.lastSeen = now;
  if (extra && extra.replacedBy) s.replacedBy = String(extra.replacedBy);
  if (extra && extra.reason) s.logoutReason = String(extra.reason);
  writeSessions(map);
  pushNetLog({
    action: extra && extra.action ? String(extra.action) : "logout",
    user: s.username || s.name,
    name: s.name,
    ip: ip || s.ip,
    sessionId,
    loginAt: s.loginAt,
  });
  return true;
}

function signedOutPayload(sessionId) {
  const row = readSessions()[String(sessionId || "")];
  const body = { ok: false, signedOut: true };
  if (row && row.replacedBy) {
    body.reason = "replaced";
    body.user = String(row.username || row.name || "");
  } else if (row?.logoutReason === "account") body.reason = "account"; // Fix 915
  return body;
}

export function touchActivity(sessionId, ip, now = Date.now()) {
  const map = readSessions();
  const s = map[String(sessionId || "")];
  if (!s || s.logoutAt) {
    return {
      ok: false,
      signedOut: true,
      reason: s && s.replacedBy ? "replaced" : s?.logoutReason === "account" ? "account" : "",
      user: s ? String(s.username || s.name || "") : "",
    };
  }
  const last = Date.parse(s.lastSeen || s.loginAt || "") || 0;
  const windowMs = seatIdleMs();
  if (!last || (Number.isFinite(windowMs) && now - last > windowMs)) {
    s.logoutAt = new Date(now).toISOString();
    writeSessions(map);
    return { ok: false, signedOut: true, reason: "", user: "" };
  }
  const iso = new Date(now).toISOString();
  s.lastActive = iso;
  s.lastSeen = iso;
  if (ip) s.ip = ip;
  writeSessions(map);
  return { ok: true, signedOut: false, reason: "", user: "" };
}

export function heartbeat(sessionId, ip, now = Date.now()) {
  const map = readSessions();
  const s = map[String(sessionId || "")];
  if (!s || s.logoutAt) return false;
  const last = Date.parse(s.lastSeen || s.loginAt || "") || 0;
  const windowMs = seatIdleMs();
  if (!last || (Number.isFinite(windowMs) && now - last > windowMs)) {
    s.logoutAt = new Date(now).toISOString();
    writeSessions(map);
    return false;
  }
  s.lastSeen = new Date(now).toISOString();
  if (ip) s.ip = ip;
  writeSessions(map);
  return true;
}

function clientIp(req) {
  return clientAddress(req, process.env.SJMR_VPN_PROXY_SECRET || "");
}

/** Community Edition: older companies may use PIN 0000. defaultPin tells the admin to change it. */
export const STARTING_HISEC_PIN = "0000";

export async function companyHiSecState() {
  try {
    const rows = await runSql("hisec", "select hi_sec_pin from settings where id = 'company'", []);
    const stored = String(rows[0]?.hi_sec_pin || "");
    if (!stored) return { set: false, defaultPin: false };
    return { set: true, defaultPin: verifyPasswordNode(STARTING_HISEC_PIN, stored) };
  } catch {
    return { set: false, defaultPin: false };
  }
}

async function fnHiSecStatus() {
  const selfChange = readHisecSelfOn(dataRoot());
  if (readLicenceHiSec()) return { set: true, licence: true, selfChange, defaultPin: false };
  const state = await companyHiSecState();
  return { ...state, licence: false, selfChange };
}

/** The Hi-Sec PIN check for a books action: the same pause and counting as the /__desktop/hisec-verify route. */
/**
 * The licence Hi-Sec PIN is changed here, on the main PC: by SuperAdmin, or by an administrator when the licence allows it (Fix 119: the
 * books action `hi-sec.setHiSecPin` asks for this through the host, so a staff PC needs no database access for it).
 */
async function hiSecLicenceChange({ superOk, role, username, current, pin }) {
  const selfOn = readHisecSelfOn(dataRoot());
  if (!superOk && !(String(role || "").toUpperCase() === "ADMIN" && selfOn)) {
    return { ok: false, status: 403, error: String(role || "").toUpperCase() === "ADMIN" ? "Your software provider has not allowed PIN changes." : "Not allowed" };
  }
  const paused = hisecLockMessage(username);
  if (paused) return { ok: false, status: 403, error: paused };
  const matched = await hiSecPinMatches(current);
  const decision = matched.ok || matched.error === "Wrong Hi-Sec PIN"
    ? reviewHisecAttempt(username, matched.ok)
    : { ok: false, error: matched.error || "Wrong Hi-Sec PIN" };
  if (!decision.ok) return { ok: false, status: 403, error: decision.error || "Wrong Hi-Sec PIN" };
  const next = String(pin || "").trim();
  if (!/^\d{4,10}$/.test(next)) return { ok: false, status: 400, error: "Hi-Sec PIN must be 4 to 10 digits" };
  const licence = readLicenceHiSec();
  if (!licence) return { ok: false, status: 400, error: "Hi-Sec PIN is not set by the licence" };
  const file = licenceHiSecPath(rootDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hash: hashPasswordNode(next), rev: licence.rev, by: "customer" }) + "\n", { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* the mode was set on create */ }
  return { ok: true, rev: licence.rev };
}

async function fnHiSecLicenceSet(caller, current, pin) {
  const done = await hiSecLicenceChange({ superOk: caller.superAdmin === true && caller.localTrusted === true, role: caller.role, username: caller.superAdmin ? "superadmin" : String(caller.username || ""), current, pin });
  return { ok: done.ok, error: done.ok ? "" : done.error };
}

async function fnHiSecVerify(caller, pin, session) {
  const username = String(caller.username || "");
  if (!username) return { ok: false, error: "Sign in to this company first." };
  const paused = hisecLockMessage(username);
  if (paused) return { ok: false, error: paused };
  const result = await hiSecPinMatches(pin, session);
  const decision = result.ok || result.error === "Wrong Hi-Sec PIN"
    ? reviewHisecAttempt(username, result.ok)
    : { ok: false, error: result.error || "Wrong Hi-Sec PIN" };
  return { ok: decision.ok, error: decision.ok ? "" : (decision.error || "Wrong Hi-Sec PIN") };
}

/** The main PC runs books actions itself (Fix 117, see server-fns-host.mjs). */
const billScanner = createBillScanner({ root: () => dataRoot() });
// Fix 271: the customer's e-invoicing provider (key on this PC only, per company)
const einvoiceProvider = createEInvoiceProvider({ root: () => dataRoot(), companyId: () => openCompanyId(), allowed: (provider) => moduleAllowed(currentLicense(), PROVIDER_MODULE[provider] || provider) });
// Fix 362: the India GST e-invoice portal connection (GSP WhiteBooks; credentials on this PC only, per company)
const gstEinvoice = createGstEinvoice({ root: () => dataRoot(), companyId: () => openCompanyId() });
// Fix 386: pull a company from another SJMR PC. The token exists in this process only; it lets the books server (not a window) run the export action.
const syncToken = crypto.randomBytes(24).toString("hex");
globalThis.__sjmrSyncToken = syncToken;
const booksSync = createBooksSync({
  root: () => dataRoot(),
  installId: () => readInstallId(String(process.env.SJMR_LICENSE_DIR || "").trim()),
  computerName: () => os.hostname(),
});
const SYNC_MAIN_ONLY = new Set(["setEnabled", "pairStart", "pairCheck", "forget", "fetchExport", "safetyCopy", "markPulled"]);
async function booksSyncHook(action, data, caller) {
  if (SYNC_MAIN_ONLY.has(action) && !caller?.mainWindow) throw new Error("Do this on the main PC itself.");
  switch (action) {
    case "overview": return {
      source: { ...booksSync.source.settings(), pending: booksSync.source.pending() },
      target: booksSync.target.info(),
      installId: readInstallId(String(process.env.SJMR_LICENSE_DIR || "").trim()),
      computerName: os.hostname(),
    };
    case "pending": return booksSync.source.pending();
    case "approve": return booksSync.source.approve(data?.installId);
    case "reject": return booksSync.source.reject(data?.installId);
    case "remove": return booksSync.source.remove(data?.installId);
    case "setEnabled": return booksSync.source.setEnabled(data?.on === true);
    case "pairStart": return booksSync.target.pairStart(data?.address);
    case "pairCheck": return booksSync.target.pairCheck();
    case "forget": return booksSync.target.forget();
    case "fetchExport": return booksSync.target.fetchExport();
    case "markPulled": booksSync.target.markPulled(data || {}); return { ok: true };
    case "safetyCopy": {
      const { config } = readProtection(rootDir || dataRoot());
      const kept = await makeSafetyCopy(safetyFolder(rootDir || dataRoot(), config), openCompanyId(), config.copyKeep);
      return String(kept?.name || kept || "");
    }
    default: throw new Error("Unknown pull action");
  }
}

/** The three no-sign-in routes of the pulling PC (each proves itself: see books-sync.mjs). Returns true when the request was one of them. */
export async function handleBooksSyncRoute(req, res, url, method, { callerIp = "" } = {}) {
  return handleSyncRoute(req, res, url, method, {
    sync: booksSync,
    readBody: (r) => readJson(r),
    callerIp,
    sendJson,
    exportFile: async () => {
      const file = await fnHost.run({ name: "books-sync.syncExportForPeer", method: "GET", data: { token: syncToken, companyId: openCompanyId() }, userId: "", caller: { localTrusted: true, role: "SUPERADMIN" }, internal: true });
      return JSON.stringify(file);
    },
  });
}

const chequeEngine = createChequeEngine();
const fnHost = createFnHost({
  booksSync: booksSyncHook,
  pettyReceipt: async (action, value, expectedName) => {
    if (!openCompanyDir) throw new Error("Open a company first.");
    const folder = path.join(openCompanyDir, "petty-receipts");
    const types = { jpg:"image/jpeg", png:"image/png", pdf:"application/pdf" };
    if (action === "read") {
      if (!/^[0-9a-f]{64}\.(jpg|png|pdf)$/.test(value)) throw new Error("Invalid receipt.");
      const info = await fs.promises.lstat(path.join(folder,value)).catch(()=>null);
      if (!info?.isFile() || info.size>3*1024*1024) throw new Error("Receipt file missing or invalid. Restore the petty-receipts folder.");
      const bytes = await fs.promises.readFile(path.join(folder,value));
      if (crypto.createHash("sha256").update(bytes).digest("hex") !== value.slice(0,64)) throw new Error("Receipt file changed.");
      return `data:${types[value.split(".")[1]]};base64,${bytes.toString("base64")}`;
    }
    if (action !== "write" || typeof value !== "string" || value.length > 4200000) throw new Error("Choose a receipt up to 3 MB.");
    const match = /^data:(image\/jpeg|image\/png|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(value);
    if (!match) throw new Error("Choose a JPEG, PNG or PDF.");
    const bytes = Buffer.from(match[2],"base64");
    const ext = bytes.subarray(0,5).toString() === "%PDF-" ? "pdf" :
      bytes.subarray(0,3).toString("hex") === "ffd8ff" ? "jpg" : bytes.subarray(0,8).toString("hex") === "89504e470d0a1a0a" ? "png" : "";
    if (bytes.length>3*1024*1024 || !ext || types[ext] !== match[1]) throw new Error("Invalid receipt format.");
    const name = crypto.createHash("sha256").update(bytes).digest("hex")+"."+ext;
    if (expectedName !== undefined && name !== expectedName) throw new Error("Receipt checksum mismatch.");
    await fs.promises.mkdir(folder,{recursive:true,mode:0o700});
    const temp = path.join(folder,crypto.randomUUID());
    await fs.promises.writeFile(temp,bytes,{mode:0o600,flag:"wx"});
    await fs.promises.rename(temp,path.join(folder,name));
    return name;
  },
  roPictures: async (action, body) => {
    if (action === "folder") return roPictureFolder(body.companyName,openCompanyId());
    if (action === "newFolder") return roPictureFolder(body.companyName,`${openCompanyId()}:restore:${crypto.randomUUID()}`);
    return roPictureStore(dataRoot(),action,body);
  },
  chequeEngine: (action, data, caller) => chequeEngine.execute(action, data, caller),
  billScanning: async (action, data, caller) => {
    if (action === "status") return { ...await billScanner.refreshQuota(), mainWindow: caller.mainWindow };
    if (!currentLicense().canPost) throw new Error("The licence is read-only. Bill scanning is unavailable.");
    if (action === "configure") return billScanner.configure(data, caller);
    if (action === "scan") return billScanner.scan(data);
    throw new Error("Unknown scanner action");
  },
  einvoiceProvider: async (action, data, caller) => {
    if (action === "status") return { ...einvoiceProvider.status(), mainWindow: caller.mainWindow === true };
    if (action === "configure") return einvoiceProvider.configure(data, caller);
    if (action === "test") return einvoiceProvider.test();
    if (action === "entryStatus") return einvoiceProvider.entryStatus(data?.entryId, data?.kind);
    if (action === "findEntry") return einvoiceProvider.findEntry(data?.documentId, data || {});
    // Fix 468: supplier e-invoices (read only at the provider)
    if (action === "inboxList") return einvoiceProvider.inboxList(data || {});
    if (action === "file") return einvoiceProvider.downloadFile(data?.transactionId, String(data?.file || ""), { lang: data?.lang, provider: data?.provider, notification: data?.notification });
    if (!currentLicense().canPost) throw new Error("The licence is read-only. Sending e-invoices is unavailable.");
    if (action === "prepareSubmission") return einvoiceProvider.prepareSubmission(data?.xml);
    if (action === "submit") return einvoiceProvider.submitXml(data?.xml, { submit: data?.submit === true, key: data?.key, expectedProvider: data?.expectedProvider, expectedEnvironment: data?.expectedEnvironment });
    throw new Error("Unknown e-invoicing provider action");
  },
  gstEinvoice: async (action, data, caller) => {
    if (action === "status") return { ...gstEinvoice.status(), mainWindow: caller.mainWindow === true };
    if (action === "configure") return gstEinvoice.configure(data, caller);
    if (action === "test") return gstEinvoice.test(data?.gstin);
    if (!currentLicense().canPost) throw new Error("The licence is read-only. Sending e-invoices is unavailable.");
    if (action === "generate") return gstEinvoice.generate(data?.doc, data?.gstin);
    if (action === "find") return gstEinvoice.findByDoc(data || {}, data?.gstin);
    if (action === "ewayBill") return gstEinvoice.ewayBill(data?.body, data?.gstin);
    if (action === "gstin") return gstEinvoice.gstinDetails(data?.look, data?.gstin);
    throw new Error("Unknown e-invoice portal action");
  },
  afterWrite: (name, req) => { if (name === "masters.updateStaff") void syncStaffSessions(req ? presentedNetSession(req) : "").catch(() => undefined); },
  root: () => dataRoot(),
  yearEndBackup: (file) => persistYearEndBackup(dataRoot(), openCompanyId(), file),
  programDirs: () => {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    return [installRoot(dataRoot()), moduleDir, path.join(moduleDir, "..")];
  },
  runSql: (session, text, params) => runSql(session, text, params),
  currentLicense: () => currentLicense(),
  reviewLicenseSql,
  stripRows: (rows, caller) => sqlRowsForCaller(rows, { localTrusted: caller.localTrusted === true, role: caller.role }),
  sqlWriteKind,
  logWrite: (caller, text) =>
    logSqlWrite(dataRoot(), {
      user: caller.superAdmin ? "Main PC (remote)" : String(caller.username || ""),
      role: caller.role,
      ip: caller.ip,
      company: String(readCompanyRegistry(rootDir)?.active || ""),
      text,
    }),
  hiSecStatus: () => fnHiSecStatus(),
  hiSecVerify: (caller, pin, session) => fnHiSecVerify(caller, pin, session),
  hiSecLicenceSet: (caller, current, pin) => fnHiSecLicenceSet(caller, current, pin),
});

/** Start the supplier receiver on a separate loopback port when a webhook has been configured on the main PC. */
export function startWafeqSupplierReceipt(root, version) {
  const port = Number(process.env.SJMR_WAFEQ_WEBHOOK_PORT || 18865);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    console.warn("[wafeq-receipts] Invalid loopback port.");
    return null;
  }
  const writableCompany = () => !closing && !switching && !preparing.active && currentLicense().canPost &&
    currentBooksCompanyId() === openCompanyId() && !booksRequestGate({ headers: { [CLIENT_VERSION_HEADER]: version } }, { write: true });
  return startWafeqWebhook({
    root,
    port,
    secrets: { sandbox: process.env.SJMR_WAFEQ_SANDBOX_WEBHOOK_SECRET, live: process.env.SJMR_WAFEQ_LIVE_WEBHOOK_SECRET },
    connection: async () => {
      if (!writableCompany() || !moduleAllowed(currentLicense(), "einvoiceAE")) return null;
      const companyId = openCompanyId();
      const [settings] = await booksQuery("select einvoice_enabled, einvoice_receive, einvoice_receive_provider from settings where id = 'company'");
      if (!writableCompany() || openCompanyId() !== companyId || !settings?.einvoice_enabled || !settings.einvoice_receive) return null;
      const provider = settings.einvoice_receive_provider;
      if ((provider !== "wafeq" && provider !== "wafeq_live") || !moduleAllowed(currentLicense(), PROVIDER_MODULE[provider])) return null;
      const registered = readCompanyRegistry(root)?.companies || [];
      const connection = einvoiceProvider.inboundConnection(provider, registered.map(company => company.id));
      return connection ? { ...connection, companyId, provider } : null;
    },
    receive: ({ companyId, provider }, job) => fnHost.run({
      name: "einvoice-inbox.fetchWafeqNotification",
      method: "POST",
      data: { provider, documentId: job.documentId, receivedAt: job.receivedAt, notification: job },
      userId: "",
      caller: { localTrusted: true },
      internal: true,
      inboundCompanyCurrent: () => writableCompany() && openCompanyId() === companyId,
    }),
  });
}

const RAW_SQL_CLOSED_CODE = "raw-sql-closed";
const RAW_SQL_CLOSED = "This device cannot send database commands; the main PC runs every action. Reload the page. If this continues, ask the administrator to enable all server actions and update/restart the main PC.";

/** Who is asking for a books action: always the user the presented SuperAdmin proof or network session belongs to. A user id sent by the window is ignored (security fix: the host token alone does not choose the user). */
async function fnIdentity(req, clientUserId) {
  const loopback = requestIsLoopback(req);
  const hostTrusted = requestHostTrusted(req);
  const live = networkSessionLive(presentedNetSession(req));
  const remoteDev = remoteDeveloper(req);
  if (!booksSqlAllowed({ loopback, hostTrusted, sessionLive: Boolean(live) || remoteDev })) {
    return { ok: false, status: 401, error: clearedSessionError(req, "Sign in to this company first. The books were not changed.") };
  }
  const role = actorRole(req);
  const ip = clientIp(req);
  if (loopback && hostTrusted) {
    // The main PC window's user comes from its own sign-in (SuperAdmin proof or network session), never from the request body.
    if (role === "SUPERADMIN") {
      return { ok: true, userId: "superadmin-local", caller: { localTrusted: true, role, username: "superadmin", name: "", ip, superAdmin: true } };
    }
    if (!live) return { ok: false, status: 401, error: "Sign in to this company first. The books were not changed." };
    const rows = await runSql("fn-identity", "select user_id, name, is_active from staff_users where lower(coalesce(username,'')) = lower($1) limit 1", [live.username]);
    const row = rows[0];
    if (!row || !row.user_id || row.is_active === false) return { ok: false, status: 403, error: "This account is not available. Ask the administrator." };
    void clientUserId;
    return { ok: true, userId: String(row.user_id), caller: { localTrusted: true, role, username: live.username, name: "", ip, superAdmin: false } };
  }
  if (role === "SUPERADMIN") {
    return { ok: true, userId: "superadmin-local", caller: { localTrusted: false, role, username: "superadmin", name: "SuperAdmin", ip, superAdmin: true } };
  }
  if (!live) return { ok: false, status: 403, error: "Not allowed" };
  const rows = await runSql("fn-identity", "select user_id, name, is_active from staff_users where lower(coalesce(username,'')) = lower($1) limit 1", [live.username]);
  const row = rows[0];
  if (!row || !row.user_id || row.is_active === false) return { ok: false, status: 403, error: "This account is not available. Ask the administrator." };
  return { ok: true, userId: String(row.user_id), caller: { localTrusted: false, role: live.role, username: live.username, name: String(row.name || ""), ip, superAdmin: false } };
}

export async function handleBooksRequest(req, res, url, port) {
  if (req && url) req.sjmrPath = url.pathname;
  const lane = String(req.headers["x-sjmr-vpn-lane"] || "").toLowerCase();
  if (lane === "files") {
    send(res, 403, { ok: false, error: "Not available" });
    return true;
  }
  const method = (req.method || "GET").toUpperCase();
  // Free has no interactive database maintenance or conversion endpoints.
  if (["/__desktop/books-health", "/__desktop/native-move", "/__desktop/native/add-postgresql",
       "/__desktop/db-repair", "/__desktop/pg-package", "/__desktop/companies/purge", "/__desktop/companies/open-folder", "/__desktop/companies/deleted", "/__desktop/hisec-licence-set"].includes(url.pathname)) {
    send(res, 404, { ok: false, error: "Not available in the Community Edition" });
    return true;
  }
  const waiting = preparingAnswer(url.pathname, method, preparing);
  if (waiting) {
    res.setHeader("Retry-After", String(waiting.retryAfter));
    send(res, waiting.status, waiting.body);
    return true;
  }
  if (url.pathname === "/__desktop/pc-check" && method === "POST") {
    // About > Check this PC: advice only; the main PC itself or an Administrator.
    const roleNow = String(actorRole(req) || "").toUpperCase();
    if (!requestHostTrusted(req) && roleNow !== "ADMIN" && roleNow !== "SUPERADMIN") {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    send(res, 200, await runPcCheck({ installDir: path.dirname(process.execPath), dataDir: dataRoot(), role: "server" }));
    return true;
  }
  if (url.pathname === "/__desktop/actor" && method === "POST") {
    if (!requestHostTrusted(req)) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    const role = actorRole(req);
    const live = networkSessionLive(presentedNetSession(req));
    let raw = "";
    if (live && live.username) {
      try {
        const rows = await runSql(
          "actor",
          "select permissions from staff_users where lower(coalesce(username, '')) = lower($1) limit 1",
          [live.username],
        );
        raw = rows && rows[0] ? String(rows[0].permissions || "") : "";
      } catch {
        raw = "";
      }
    }
    const { clientVpnAccess } = await import("./lane-permissions.mjs");
    send(res, 200, { ok: true, role, clientVpn: clientVpnAccess(raw, role) });
    return true;
  }
  if (url.pathname === "/__desktop/client-vpn-access" && method === "POST") {
    const live = networkSessionLive(presentedNetSession(req));
    if (!live) {
      send(res, 401, { ok: false, error: "Sign in to this company first." });
      return true;
    }
    let raw = "";
    if (live.username) {
      try {
        const rows = await runSql(
          "client-vpn",
          "select permissions from staff_users where lower(coalesce(username, '')) = lower($1) limit 1",
          [live.username],
        );
        raw = rows && rows[0] ? String(rows[0].permissions || "") : "";
      } catch {
        raw = "";
      }
    }
    const { clientVpnAccess } = await import("./lane-permissions.mjs");
    const role = String(live.role || "");
    send(res, 200, { role, clientVpn: clientVpnAccess(raw, role) });
    return true;
  }
  if (url.pathname === "/__desktop/files-lane" && method === "GET") {
    const live = networkSessionLive(presentedNetSession(req));
    if (!live) {
      send(res, 403, { ok: false, error: "Not available" });
      return true;
    }
    let enabled = false;
    let filesPort = 0;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dataRoot(), "files-lane.json"), "utf8"));
      enabled = raw.enabled === true;
      filesPort = Number(raw.port) || 0;
    } catch { /* not published */ }
    send(res, 200, { ok: true, enabled, port: filesPort });
    return true;
  }
  if (url.pathname === "/__desktop/lan" && method === "GET") {
    send(res, 200, lanInfo(port));
    return true;
  }
  if (url.pathname === "/__desktop/smb" && method === "GET") {
    const live = networkSessionLive(presentedNetSession(req));
    if (!live && !requestHostTrusted(req) && !remoteDeveloper(req)) {
      send(res, 401, { ok: false, error: clearedSessionError(req, "Sign in to this company first.") });
      return true;
    }
    let share = { ok: true, shareName: "", lanPath: "", tailnetPath: "", tailnetIp: "", users: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dataRoot(), "smb-public.json"), "utf8"));
      share = {
        ok: true,
        shareName: String(raw.shareName || ""),
        lanPath: String(raw.lanPath || ""),
        tailnetPath: String(raw.tailnetPath || ""),
        tailnetIp: String(raw.tailnetIp || ""),
        users: Array.isArray(raw.users) ? raw.users.map((row) => ({ username: String(row?.username || ""), access: row?.access === "full" ? "full" : "read" })).filter((row) => row.username) : [],
      };
    } catch {
      /* the share is not configured */
    }
    send(res, 200, share);
    return true;
  }
  if (url.pathname === "/__desktop/perf" && method === "GET") {
    if (!requestHostTrusted(req) && actorRole(req) !== "SUPERADMIN") {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    send(res, 200, perfSnapshot());
    return true;
  }
  // Developer → Database panel: read-only status (GET) and a connection test (POST action "test"). Same gate as /__desktop/perf.
  if (url.pathname === "/__desktop/db-status" && (method === "GET" || method === "POST")) {
    if (!requestHostTrusted(req) && actorRole(req) !== "SUPERADMIN") {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    try {
      send(res, 200, await databaseStatus(rootDir || dataRoot()));
    } catch (err) {
      send(res, 200, { ok: false, error: err instanceof Error ? err.message : "Could not read the database status." });
    }
    return true;
  }
  if (url.pathname === "/__desktop/books-status" && method === "GET") {
    const trusted = requestHostTrusted(req) || Boolean(networkSessionLive(presentedNetSession(req))) || remoteDeveloper(req);
    send(res, 200, trusted ? (url.searchParams.get("full") === "1" ? await booksStatus() : await booksStatusLight()) : await publicBooksStatus());
    return true;
  }
  if (url.pathname === "/__desktop/first-company") {
    if (!requestIsLoopback(req) || !requestHostTrusted(req)) {
      send(res, 403, { ok: false, error: "Set up the first company on the main PC." });
      return true;
    }
    if (method === "GET") {
      const setup = firstCompanySetup();
      send(res, 200, { ok: true, required: Boolean(setup), draft: setup?.draft || null });
      return true;
    }
    if (method === "POST") {
      const body = await readJsonSoft(req, res);
      if (body == null) return true;
      if (process.env.SJMR_LICENSE_DIR) readLicenseSnapshot();
      if (!currentLicense().canPost) {
        send(res, 403, { ok: false, error: "Activate a licence or start a trial before creating the company." });
        return true;
      }
      try {
        await exclusiveCompanyOp(async () => {
          await assertFirstCompanyEmpty();
          if (body.action === "start" || body.action === "restore") await ensureFirstCompanyEngine(body.action === "start" ? body.profile?.databaseEngine : body.databaseEngine);
          if (body.action === "start") {
            const country = companyCountry(body.profile?.country);
            const name = String(body.profile?.name || "").trim();
            if (!name || name.length > 200 || !body.profile?.country || !country) throw new Error("Enter a company name and choose a supported country.");
            assertCountryLicensed(country.code);
            const stored = await settingsCountryCode();
            const prior = firstCompanySetup()?.draft;
            const seeded = (await pgRows("select id from settings where id = 'company'", []))[0];
            if ((stored && stored !== country.code) || (seeded && prior?.country !== country.code)) throw new Error("The country has already been selected. Resume setup with that country.");
            const draft = { name, country: country.code, databaseEngine: openEngine === "native" ? "native" : "pglite" };
            for (const key of ["trn", "address", "phone", "email", "fyStart", "stateCode", "legalName", "currency", "currencySymbol", "invoiceDecimals", "generalTax"]) draft[key] = String(body.profile[key] ?? "").slice(0, 2000);
            writeFirstCompany({ state: "pending", draft });
          } else if (body.action === "restore") {
            await restoreFirstCompany(body.backup, { demo: body.demo === true });
          } else if (body.action === "finish") {
            const draft = firstCompanySetup()?.draft;
            const rows = await pgRows("select company_name, country_code, vat_trn, state_code from settings where id = 'company'", []);
            if (!draft || rows[0]?.company_name !== draft.name || rows[0]?.country_code !== draft.country) throw new Error("Company details are not saved yet. Please retry setup.");
            // Fix 358: the tax number and the state typed in setup must really be in the books (a half-saved profile is not a finished company)
            const wantTrn = String(draft.trn || "").replace(/\s+/g, "").toUpperCase();
            if (wantTrn && String(rows[0]?.vat_trn || "").replace(/\s+/g, "").toUpperCase() !== wantTrn) throw new Error("Company details are not saved yet. Please retry setup.");
            if (draft.stateCode && String(rows[0]?.state_code || "") !== String(draft.stateCode)) throw new Error("Company details are not saved yet. Please retry setup.");
            await setNewCompanyAdminPassword(body);
            await checkpointNow();
            await registerExistingMain(rootDir);
            writeFirstCompany({ state: "complete" });
          } else throw new Error("Choose a setup action.");
        });
        send(res, 200, { ok: true });
      } catch (err) { send(res, 400, { ok: false, error: err instanceof Error ? err.message : "Could not set up the company." }); }
      return true;
    }
  }
  if (url.pathname === "/__desktop/companies" && method === "GET") {
    const live = networkSessionLive(presentedNetSession(req));
    if (!live && !requestHostTrusted(req) && !remoteDeveloper(req)) {
      send(res, 401, { ok: false, error: clearedSessionError(req, "Sign in to this company first.") });
      return true;
    }
    const remember = normalizeRemember(readLanSettings().rememberSignIn);
    send(res, 200, {
      ...publicCompanyList(readCompanyRegistry(rootDir)),
      limit: effectiveCompanyLimit(enginePlanForLimits(), currentLicense().maxCompanies),
      remember,
      parked: remember.enabled ? parkedSignIns.summary(remember.hours, Date.now(), seatIdleMs()) : {},
      // names only for the main PC window; they are never sent to a client PC
      others: requestHostTrusted(req) ? otherSignedIn(presentedNetSession(req)) : [],
    });
    return true;
  }
  // Fix 218: check / repair the books of every company from the sign-in screen (main PC window + an administrator of the open company).
  if (url.pathname === "/__desktop/native-progress" && method === "POST") {
    if (!requestHostTrusted(req)) { send(res, 403, { ok: false, error: "Not allowed" }); return true; }
    send(res, 200, { ok: true, ...nativeProgressNow() });
    return true;
  }
  if (url.pathname === "/__desktop/companies/forget" && method === "POST") {
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    const gate = await gateCompanyChange(req, body);
    if (!gate.ok) {
      send(res, gate.status, { ok: false, error: gate.error });
      return true;
    }
    if (body.all === true) parkedSignIns.clear();
    else parkedSignIns.forget(String(body.id || ""));
    send(res, 200, { ok: true });
    return true;
  }
  if ((url.pathname === "/__desktop/companies/open" || url.pathname === "/__desktop/companies/create") && method === "POST") {
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    const gate = await gateCompanyChange(req, body);
    // From the sign-in screen (admin password, no live session) a company may be created only while all companies are demos.
    if (gate.ok && gate.viaPassword && url.pathname === "/__desktop/companies/create" && !onlyDemoCompanies(readCompanyRegistry(rootDir))) {
      send(res, 403, { ok: false, error: "Sign in first, then create the company from Setup > Companies." });
      return true;
    }
    if (!gate.ok) {
      send(res, gate.status, { ok: false, error: gate.error });
      return true;
    }
    try {
      if (url.pathname === "/__desktop/companies/open") {
        // Fix 227: "sign out and open": the sign-in of the company that is left ends and is not parked; every other
        // company keeps its remembered sign-in. Only a window that passed the gate (administrator) can ask for it.
        const leaving = body.signOutCurrent === true ? presentedNetSession(req) : "";
        await openCompany(String(body.id || ""), leaving ? { sessionId: "", noPark: true } : { sessionId: presentedNetSession(req) });
        if (leaving) recordLogout(leaving, clientIp(req));
      } else {
        const admin = await creatingAdminRow(gate.username);
        const created = await createCompany(
          {
            name: body.name,
            trn: body.trn,
            address: body.address,
            phone: body.phone,
            email: body.email,
            fyStart: body.fyStart,
            country: body.country,
            stateCode: body.stateCode,
            legalName: body.legalName,
            currency: body.currency,
            currencySymbol: body.currencySymbol,
            invoiceDecimals: body.invoiceDecimals,
            generalTax: typeof body.generalTax === "string" ? body.generalTax : "",
            demo: body.demo === true,
          },
          admin,
          { developer: String(actorRole(req) || "").toUpperCase() === "SUPERADMIN" && requestHostTrusted(req), keepSession: gate.viaPassword ? null : takeSessionRow(presentedNetSession(req)) },
        );
        send(res, 200, { ok: true, ...created, ...publicCompanyList(readCompanyRegistry(rootDir)) });
        return true;
      }
      send(res, 200, { ok: true, ...publicCompanyList(readCompanyRegistry(rootDir)) });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not change company";
      send(res, /licence allows/i.test(message) ? 403 : message === COUNTRY_NOT_AVAILABLE ? 400 : 500, { ok: false, error: message });
    }
    return true;
  }
  if (url.pathname === "/__desktop/companies/create-backup" && method === "POST") {
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    const gate = await gateCompanyChange(req, body);
    if (!gate.ok || gate.viaPassword) {
      send(res, gate.ok ? 403 : gate.status, { ok: false, error: gate.ok ? "Sign in first, then create the company from Companies." : gate.error });
      return true;
    }
    try {
      const admin = await creatingAdminRow(gate.username);
      const created = await createBackupCompany({ name: body.name, country: body.country, file: body.file }, admin,
        { developer: String(actorRole(req) || "").toUpperCase() === "SUPERADMIN" && requestHostTrusted(req) });
      send(res, 200, { ok: true, ...created, ...publicCompanyList(readCompanyRegistry(rootDir)) });
    } catch (err) {
      send(res, err?.code === "LICENCE_REQUIRED" ? 403 : 400, { ok: false, error: err instanceof Error ? err.message : "Could not create the company from backup" });
    }
    return true;
  }
  // Fix 190: a demo company is created and loaded in one step on the main PC (see createDemoCompany).
  if (url.pathname === "/__desktop/companies/create-demo" && method === "POST") {
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    const gate = await gateCompanyChange(req, body);
    if (!gate.ok) {
      send(res, gate.status, { ok: false, error: gate.error });
      return true;
    }
    try {
      const admin = await creatingAdminRow(gate.username);
      const created = await createDemoCompany({ country: body.country, file: body.file }, admin);
      send(res, 200, { ok: true, ...created, ...publicCompanyList(readCompanyRegistry(rootDir)) });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not create the demo company";
      send(res, /licence allows/i.test(message) ? 403 : message === COUNTRY_NOT_AVAILABLE ? 400 : 500, { ok: false, error: message });
    }
    return true;
  }
  if ((url.pathname === "/__desktop/companies/confirm" || url.pathname === "/__desktop/companies/abort") && method === "POST") {
    if (!requestHostTrusted(req)) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    try {
      if (url.pathname === "/__desktop/companies/abort") await abortCompany();
      else if (body.restored === true) await confirmCompany({ name: body.name });
      else await confirmCompany({ name: body.name, adminPassword: body.adminPassword, hiSecPin: body.hiSecPin });
      send(res, 200, { ok: true, ...publicCompanyList(readCompanyRegistry(rootDir)) });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not change company";
      send(res, /licence allows/i.test(message) ? 403 : 500, { ok: false, error: message });
    }
    return true;
  }
  // Fix 363: the Developer (SuperAdmin on the main PC) can open the folder of one company's books to identify it. The folder comes from the
  // company list, never from the request, and must lie inside this PC's books folder.
  if (url.pathname === "/__desktop/companies/open-folder" && method === "POST") {
    if (actorRole(req) !== "SUPERADMIN" || !requestHostTrusted(req)) {
      send(res, 403, { ok: false, error: "Only the Developer on the main PC can open a books folder." });
      return true;
    }
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    try {
      const row = (readCompanyRegistry(rootDir)?.companies || []).find((item) => String(item.id) === String(body.id || ""));
      if (!row) throw new Error("Unknown company");
      const dir = path.dirname(path.resolve(resolveCompanyPath(rootDir, row.path)));
      const inside = path.relative(path.resolve(rootDir, "books"), dir);
      if (inside.startsWith("..") || path.isAbsolute(inside)) throw new Error("This company's books are not in the program's books folder, so SJMR does not open it.");
      if (!fs.existsSync(dir)) throw new Error("The folder does not exist.");
      const open = defaultOpenCommand(dir);
      if (!open) throw new Error("The folder could not be opened on this PC.");
      if (process.env.NODE_TEST_CONTEXT) { send(res, 200, { ok: true, folder: path.basename(dir), tested: true }); return true; }
      const child = spawnDetached(open.command, open.args, { detached: true, stdio: "ignore", windowsHide: false });
      child.on("error", () => {});
      child.unref();
      send(res, 200, { ok: true, folder: path.basename(dir) });
    } catch (err) {
      send(res, 400, { ok: false, error: err instanceof Error ? err.message : "Could not open the folder" });
    }
    return true;
  }
  // Fix 131: delete a company with all its data (Developer on the main PC only) and manage the copies kept from deleted companies.
  if (url.pathname === "/__desktop/companies/deleted" && method === "GET") {
    if (actorRole(req) !== "SUPERADMIN" || !requestHostTrusted(req)) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    send(res, 200, { ok: true, copies: listDeletedCompanies(rootDir) });
    return true;
  }
  if ((url.pathname === "/__desktop/companies/delete" || url.pathname === "/__desktop/companies/purge") && method === "POST") {
    // Fix 183: an administrator on the main PC may delete a bundled DEMO company (no kept copy); every other company, the kept copies
    // and the purge stay with the Developer.
    const developerCall = actorRole(req) === "SUPERADMIN" && requestHostTrusted(req);
    const adminCall = !developerCall && actorRole(req) === "ADMIN" && requestHostTrusted(req) && url.pathname === "/__desktop/companies/delete";
    if (!developerCall && !adminCall) {
      send(res, 403, { ok: false, error: "Only the Developer on the main PC can do this." });
      return true;
    }
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    try {
      if (url.pathname === "/__desktop/companies/purge") {
        if (body.confirm !== true) throw new Error("Confirm the removal first.");
        purgeDeletedCompany(rootDir, String(body.key || ""), "Developer");
        send(res, 200, { ok: true, copies: listDeletedCompanies(rootDir) });
        return true;
      }
      const reg = readCompanyRegistry(rootDir);
      const row = (reg?.companies || []).find((item) => String(item.id) === String(body.id || ""));
      if (!row) throw new Error("Unknown company");
      // Fix 184: any company only when the licence admin ticked "Administrators may delete companies" for this licence.
      const adminMayAny = adminCall && adminMayDeleteCompanies(currentLicense());
      if (adminCall && row.demo !== true && !adminMayAny) {
        send(res, 403, { ok: false, error: "An administrator can delete only a demo company. Ask the Developer to delete this company." });
        return true;
      }
      if (String(body.confirmName ?? "").trim() !== String(row.name || "").trim()) throw new Error("The typed name does not match the company name. Nothing was deleted.");
      const done = await deleteCompany(String(body.id), adminCall ? { keepCopy: row.demo === true ? false : body.keepCopy !== false, actor: "Administrator" } : { keepCopy: body.keepCopy !== false, actor: "Developer" });
      send(res, 200, { ok: true, ...done });
    } catch (err) {
      send(res, 400, { ok: false, error: err instanceof Error ? err.message : "Could not delete the company" });
    }
    return true;
  }
  if (url.pathname === "/__desktop/license" && method === "GET") {
    const live = networkSessionLive(presentedNetSession(req));
    if (!live && !requestHostTrusted(req) && !remoteDeveloper(req)) {
      send(res, 401, { ok: false, error: clearedSessionError(req, "Sign in to this company first.") });
      return true;
    }
    send(res, 200, publicLicenseView());
    return true;
  }
  if (url.pathname === "/__desktop/license/reload" && method === "POST") {
    if (!requestHostTrusted(req)) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    send(res, 200, publicLicenseView(readLicenseSnapshot()));
    return true;
  }
  if (url.pathname === "/__desktop/login" && method === "POST") {
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    if (readPending()) {
      send(res, 409, { ok: false, error: "A new company is being set up. Finish or cancel it first." });
      return true;
    }
    try {
      const staff = await loginStaff(body.username, body.password, clientIp(req));
      const device = presentedHeader(req, "x-sjmr-device");
      const ip = clientIp(req);
      const loopback = requestIsLoopback(req);
      const gate = enforceOneLogin({ staff, ip, device, loopback, force: body.force === true, apply: false });
      if (!gate.ok) {
        send(res, 409, { ok: false, code: gate.code, error: gate.error, sessions: gate.sessions || [] });
        return true;
      }
      const taken = new Set(gate.take || []);
      const limit = clientLimitDecision({
        sessions: Object.fromEntries(Object.entries(readSessions()).filter(([id]) => !taken.has(id))),
        deviceId: device,
        ip,
        loopback,
        maxClients: currentLicense().maxClients,
      });
      if (!limit.ok) {
        send(res, 403, { ok: false, error: limit.error });
        return true;
      }
      if (typeof gate.signOutTaken === "function") gate.signOutTaken();
      const sessionId = recordLogin(staff, ip, loopback ? "" : device, {
        ua: presentedHeader(req, "user-agent"),
        viaProxy: viaVpnProxy(req, process.env.SJMR_VPN_PROXY_SECRET || ""),
      });
      send(res, 200, { ok: true, staff, sessionId });
    } catch (err) {
      pushNetLog({
        action: "login-fail",
        user: String(body.username || ""),
        ip: clientIp(req),
      });
      send(res, 401, { ok: false, error: err instanceof Error ? err.message : "Wrong password" });
    }
    return true;
  }
  if (url.pathname === "/__desktop/change-password" && method === "POST") {
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    try {
      await changeStaffPassword(body.sessionId, body.current, body.next, clientIp(req));
      send(res, 200, { ok: true });
    } catch (err) {
      send(res, 400, { ok: false, error: err instanceof Error ? err.message : "Could not change password" });
    }
    return true;
  }
  if (url.pathname === "/__desktop/time-zone" && method === "GET") {
    send(res, 200, { timeZone: readLanSettings().timeZone || detectedTimeZone() });
    return true;
  }
  if (url.pathname === "/__desktop/lan-toggle" && method === "POST") {
    const superActor = actorRole(req) === "SUPERADMIN";
    if (!superActor && !requestIsLoopback(req) && !networkSessionLive(presentedNetSession(req))) {
      send(res, 401, { ok: false, error: "Sign in on this PC first." });
      return true;
    }
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    const patch = {};
    const live = networkSessionLive(presentedNetSession(req));
    const role = String(live?.role || "").toUpperCase();
    const admin = superActor || requestIsLoopback(req) || role === "ADMIN" || role === "SUPERADMIN";
    // Office LAN on/off and "open the PDF on the main PC": an administrator, and only on the main PC (never from a client PC or phone).
    if (typeof body.enabled === "boolean" || typeof body.openPdfOnServer === "boolean") {
      const roleAdmin = superActor || role === "ADMIN" || role === "SUPERADMIN";
      if (!requestIsLoopback(req) || !roleAdmin) {
        send(res, 403, { ok: false, error: "Only an administrator signed in on the main PC can change this." });
        return true;
      }
      if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
      if (typeof body.openPdfOnServer === "boolean") patch.openPdfOnServer = body.openPdfOnServer;
    }
    if (Object.prototype.hasOwnProperty.call(body, "autoSignoutEnabled") || Object.prototype.hasOwnProperty.call(body, "autoSignoutHours")) {
      if (!admin) {
        send(res, 403, { ok: false, error: "Not allowed" });
        return true;
      }
      const updated = autoSignoutUpdate(body, readLanSettings().autoSignout);
      if (!updated.ok) {
        send(res, 400, { ok: false, error: updated.error });
        return true;
      }
      patch.autoSignout = updated.autoSignout;
    }
    if (Object.prototype.hasOwnProperty.call(body, "oneLoginPerUser") || Object.prototype.hasOwnProperty.call(body, "takeoverIdleMinutes")) {
      if (Object.prototype.hasOwnProperty.call(body, "oneLoginPerUser") && !superActor) {
        send(res, 403, { ok: false, error: "Only your software provider can change this." });
        return true;
      }
      if (Object.prototype.hasOwnProperty.call(body, "takeoverIdleMinutes")) {
        if (!admin) {
          send(res, 403, { ok: false, error: "Not allowed" });
          return true;
        }
      }
      const updated = oneLoginUpdate(body, readLanSettings());
      if (!updated.ok) {
        send(res, 400, { ok: false, error: updated.error });
        return true;
      }
      if (updated.changed) {
        patch.oneLoginPerUser = updated.oneLoginPerUser;
        patch.takeoverIdleMinutes = updated.takeoverIdleMinutes;
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, "rememberSignInEnabled") || Object.prototype.hasOwnProperty.call(body, "rememberSignInHours")) {
      if (!admin) {
        send(res, 403, { ok: false, error: "Not allowed" });
        return true;
      }
      const updated = rememberUpdate(body, readLanSettings().rememberSignIn);
      if (!updated.ok) {
        send(res, 400, { ok: false, error: updated.error });
        return true;
      }
      patch.rememberSignIn = updated.rememberSignIn;
      if (!updated.rememberSignIn.enabled) parkedSignIns.clear();
    }
    if (body.detectTimeZone === true) {
      if (!admin) {
        send(res, 403, { ok: false, error: "Not allowed" });
        return true;
      }
      patch.timeZone = detectedTimeZone();
    }
    const cfg = writeLanSettings(patch);
    pushNetLog({ ip: clientIp(req), action: "network-config", enabled: cfg.enabled });
    send(res, 200, {
      ok: true,
      ...cfg,
      note: patch.enabled !== undefined ? "Restart the program on the main PC for LAN on/off to apply." : "Saved.",
    });
    return true;
  }
  // Fix 409 / 411: the companies of this PC and their per-company switches, for the licence admin's feature table
  if (url.pathname === "/__desktop/vat-line-switch" && method === "GET") {
    if (!requestIsLoopback(req) || !requestHostTrusted(req)) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    try {
      send(res, 200, { ok: true, state: await companySwitchState(vatLineDeps()) });
    } catch {
      send(res, 200, { ok: true, state: {} });
    }
    return true;
  }
  if (url.pathname === "/__desktop/remote-net-apply" && method === "POST") {
    if (!requestIsLoopback(req) || !requestHostTrusted(req)) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    const items = body && body.items && typeof body.items === "object" && !Array.isArray(body.items) ? body.items : {};
    const results = {};
    if (items.lan === "on" || items.lan === "off") {
      const decided = nextLan(readLanSettings().enabled, items.lan === "on");
      if (decided.result !== "already") {
        writeLanSettings({ enabled: decided.enabled });
        writeOwnerNet(dataRoot(), { lanRestart: true });
      }
      results.lan = decided.result;
    }
    if (items.autoSignout === "on" || items.autoSignout === "off") {
      const decided = nextAutoSignout(readLanSettings().autoSignout, items.autoSignout === "on", body.autoSignoutHours);
      if (decided.result !== "already") writeLanSettings({ autoSignout: decided.autoSignout });
      results.autoSignout = decided.result;
    }
    if (items.oneLogin === "on" || items.oneLogin === "off") {
      const wantOn = items.oneLogin === "on";
      const onNow = readLanSettings().oneLoginPerUser !== false;
      if (onNow === wantOn) results.oneLogin = "already";
      else {
        writeLanSettings({ oneLoginPerUser: wantOn });
        results.oneLogin = "done";
      }
    }
    const uiKeys = [
      ["uiNewWindowBrowser", "ui_new_window_browser"],
      ["uiNewWindowElectron", "ui_new_window_electron"],
      ["hideDelete", "hide_delete_buttons"],
      ["tallyAdmin", "tally_admin_enabled"],
    ];
    // Fix 143: module switches from the licence admin are kept beside the licence (this PC only); the licence list itself is not changed.
    const moduleKeys = [
      ["modYearEnd", "yearEnd"],
      ["modGstReturns", "gstReturns"],
      ["modInventoryAdjustments", "inventoryAdjustments"],
      ["modCompanies", "companies"],
      ["modCloudBackup", "cloudBackup"],
      ["modAuditor", "logs"],
      ["modAdminJournalEdit", "adminJournalEdit"], // Fix 385
    ];
    if (moduleKeys.some(([key]) => items[key] === "on" || items[key] === "off") || items.modPostgresEngine === "on" || items.modPostgresEngine === "off" || items.modCompanyDelete === "on" || items.modCompanyDelete === "off" || items.modPgMove === "on" || items.modPgMove === "off") {
      let name;
      try {
        const rows = await booksQuery("select company_name from settings where id = 'company'");
        name = String((rows[0] || {}).company_name || "").trim();
      } catch {
        name = "";
      }
      try {
        const dir = String(process.env.SJMR_LICENSE_DIR || "").trim();
        if (!dir) throw new Error("no licence folder");
        const store = openLicense(dir, String(process.env.SJMR_LICENSE_KEYS_FILE || "").trim() ? { keysFile: String(process.env.SJMR_LICENSE_KEYS_FILE).trim() } : {});
        for (const [key, module] of moduleKeys) {
          if (items[key] !== "on" && items[key] !== "off") continue;
          const want = items[key] === "on";
          const onNow = !store.moduleOff().includes(module);
          if (onNow === want) {
            results[key] = uiResult(name, false);
            continue;
          }
          store.setModuleOff(module, !want);
          results[key] = uiResult(name, true);
        }
        // Fix 186: a permission row: On grants it to this PC, Off takes it away even if the signed licence ticks it
        if (items.modCompanyDelete === "on" || items.modCompanyDelete === "off") {
          const want = items.modCompanyDelete === "on";
          const nowOn = permissionAllowed({ modules: readLicenseSnapshot().modules, moduleOff: store.moduleOff(), moduleOn: store.moduleOn() }, "companyDelete");
          if (nowOn === want) results.modCompanyDelete = uiResult(name, false);
          else {
            store.setModuleOff("companyDelete", !want);
            store.setModuleOn("companyDelete", want);
            results.modCompanyDelete = uiResult(name, true);
          }
        }
        // Fix 761: PostgreSQL is the default database: Off takes it away from this PC (Standard only), On gives it back
        if (items.modPostgresEngine === "on" || items.modPostgresEngine === "off") {
          const want = items.modPostgresEngine === "on";
          const nowOn = postgresAllowed({ modules: readLicenseSnapshot().modules, moduleOff: store.moduleOff(), moduleOn: store.moduleOn() });
          if (nowOn === want) results.modPostgresEngine = uiResult(name, false);
          else {
            store.setModuleOff("postgresEngine", !want);
            store.setModuleOn("postgresEngine", want);
            results.modPostgresEngine = uiResult(name, true);
          }
        }
        if (items.modPgMove === "on" || items.modPgMove === "off") {
          const want = items.modPgMove === "on";
          const nowOn = permissionAllowed({ modules: readLicenseSnapshot().modules, moduleOff: store.moduleOff(), moduleOn: store.moduleOn() }, "pgMove");
          if (nowOn === want) results.modPgMove = uiResult(name, false);
          else {
            store.setModuleOff("pgMove", !want);
            store.setModuleOn("pgMove", want);
            results.modPgMove = uiResult(name, true);
          }
        }
        readLicenseSnapshot();
      } catch {
        if ((items.modPostgresEngine === "on" || items.modPostgresEngine === "off") && !results.modPostgresEngine) results.modPostgresEngine = "failed";
        if ((items.modPgMove === "on" || items.modPgMove === "off") && !results.modPgMove) results.modPgMove = "failed";
        if ((items.modCompanyDelete === "on" || items.modCompanyDelete === "off") && !results.modCompanyDelete) results.modCompanyDelete = "failed";
        for (const [key] of moduleKeys) {
          if ((items[key] === "on" || items[key] === "off") && !results[key]) results[key] = "failed";
        }
      }
    }
    // Fix 409 / 411: per-company switches ("vatLine.<company id>", "inclRate.<company id>")
    if (Object.keys(items).some((key) => COMPANY_SWITCH_KEY.test(key))) {
      try {
        Object.assign(results, await applyCompanySwitchItems(items, vatLineDeps()));
      } catch {
        for (const key of Object.keys(items)) if (COMPANY_SWITCH_KEY.test(key) && !results[key]) results[key] = "failed";
      }
    }
    if (uiKeys.some(([key]) => items[key] === "on" || items[key] === "off")) {
      try {
        const rows = await booksQuery("select company_name, ui_new_window_browser, ui_new_window_electron, hide_delete_buttons, tally_admin_enabled from settings where id = 'company'");
        const row = rows[0] || {};
        const name = String(row.company_name || "").trim();
        for (const [key, column] of uiKeys) {
          if (items[key] !== "on" && items[key] !== "off") continue;
          const want = items[key] === "on";
          const onNow = row[column] === true;
          if (onNow === want) {
            results[key] = uiResult(name, false);
            continue;
          }
          await booksQuery(`update settings set ${column} = $1 where id = 'company'`, [want]);
          results[key] = uiResult(name, true);
        }
      } catch {
        for (const [key] of uiKeys) {
          if ((items[key] === "on" || items[key] === "off") && !results[key]) results[key] = "failed";
        }
      }
    }
    send(res, 200, { ok: true, results });
    return true;
  }
  if (url.pathname === "/__desktop/network" && method === "GET") {
    const live = networkSessionLive(presentedNetSession(req));
    // Who signed in, when and from where is shown only to a signed-in person or to SJMR's own window, also on this PC.
    const mayReadLog = Boolean(live) || requestHostTrusted(req);
    if (!requestIsLoopback(req)) {
      const role = String(live?.role || "").toUpperCase();
      if (role !== "ADMIN" && role !== "SUPERADMIN" && actorRole(req) !== "SUPERADMIN") {
        send(res, 401, { ok: false, error: "Not allowed" });
        return true;
      }
    }
    const cfg = readLanSettings();
    const info = lanInfo(port);
    const seats = listOnline();
    const owner = readOwnerNet(dataRoot());
    let companyName = "";
    let uiNewWindowBrowser = null;
    let uiNewWindowElectron = null;
    let hideDelete = null;
    let tallyAdmin = null;
    try {
      const rows = await booksQuery("select company_name, ui_new_window_browser, ui_new_window_electron, hide_delete_buttons, tally_admin_enabled from settings where id = 'company'");
      const row = rows[0];
      if (row) {
        companyName = String(row.company_name || "");
        uiNewWindowBrowser = row.ui_new_window_browser === true;
        uiNewWindowElectron = row.ui_new_window_electron === true;
        hideDelete = row.hide_delete_buttons === true;
        tallyAdmin = row.tally_admin_enabled === true;
      }
    } catch {
      /* settings are not ready */
    }
    // Fix 143: a module is off when the owner switched it off here or when the signed licence list (v2) leaves it out
    const lic = readLicenseSnapshot();
    const modules = {};
    const list = Array.isArray(lic.modules) ? lic.modules : null;
    for (const key of ["yearEnd", "gstReturns", "inventoryAdjustments", "companies", "cloudBackup", "logs"]) {
      const offHere = Array.isArray(lic.moduleOff) && lic.moduleOff.includes(key);
      const notLicensed = list !== null && list.includes("licenceV2") && !list.includes(key);
      modules[key] = !(offHere || notLicensed);
    }
    modules.adminJournalEdit = moduleAllowed(lic, "adminJournalEdit"); // Fix 385: shown in the licence admin feature table (default On)
    modules.postgresEngine = postgresAllowed(lic);
    modules.companyDelete = adminMayDeleteCompanies(lic); // Fix 186: shown in the licence admin feature table
    modules.pgMove = pgMoveAllowed(lic); // shown in the licence admin feature table (customers may move companies, default Off)
    const hisecSelf = readHisecSelfOn(dataRoot());
    const vpnConfigSelf = readVpnConfigSelfOn(dataRoot());
    const updatePopup = readUpdatePopupOn(dataRoot());
    const clientModeSwitch = readClientModeSwitchOn(dataRoot());
    const log = (mayReadLog ? readNetLog() : []).map((row) => {
      if (!row || typeof row !== "object") return row;
      const copy = { ...row };
      delete copy.sessionId;
      return copy;
    });
    send(res, 200, {
      ok: true,
      enabled: cfg.enabled,
      openPdfOnServer: cfg.openPdfOnServer,
      autoSignout: cfg.autoSignout,
      rememberSignIn: normalizeRemember(cfg.rememberSignIn),
      oneLoginPerUser: cfg.oneLoginPerUser !== false,
      takeoverIdleMinutes: clampIdleMinutes(cfg.takeoverIdleMinutes),
      timeZone: cfg.timeZone || detectedTimeZone(),
      port,
      urls: cfg.enabled ? info.urls || [] : [],
      hint: info.hint,
      log,
      online: mayReadLog ? seats.online : [],
      seatsUsed: seats.seatsUsed,
      maxClients: seats.maxClients,
      pendingShare: owner.pendingShare,
      lanRestart: owner.lanRestart,
      companyName,
      uiNewWindowBrowser,
      uiNewWindowElectron,
      hideDelete,
      tallyAdmin,
      modules,
      hisecSelf,
      vpnConfigSelf,
      updatePopup,
      clientModeSwitch,
      billScanning: readBillScanningOn(dataRoot()),
    });
    return true;
  }
  if (url.pathname === "/__desktop/session-signout" && method === "POST") {
    if (!requestIsLoopback(req) || !requestHostTrusted(req)) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    const live = networkSessionLive(presentedNetSession(req));
    const role = String(live?.role || "").toUpperCase();
    const superOk = superAdminSessionProof(rootDir, presentedHeader(req, "x-sjmr-superadmin-session"), { ip: clientIp(req) }).ok;
    if (role !== "ADMIN" && role !== "SUPERADMIN" && !superOk) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    const found = findOpenSeat(body.seatId);
    if (!found) {
      send(res, 404, { ok: false, error: "Seat not found" });
      return true;
    }
    const user = found.row.username || found.row.name || "user";
    const via = found.row.via === "Tailscale" ? "Tailscale" : "LAN";
    recordLogout(found.id, clientIp(req));
    pushNetLog({ action: `Forced sign-out of ${user} (${via})`, user, ip: clientIp(req) });
    send(res, 200, { ok: true });
    return true;
  }
  if (url.pathname === "/__desktop/session-away" && method === "POST") {
    try {
      const body = await readJsonStrict(req, res);
      if (body == null) return true;
      const presented = presentedNetSession(req);
      if (presented && String(body.sessionId || "") === presented) markAway(body.sessionId, clientIp(req));
      send(res, 200, { ok: true });
    } catch {
      send(res, 200, { ok: true });
    }
    return true;
  }
  if (url.pathname === "/__desktop/logout" && method === "POST") {
    try {
      const body = await readJsonStrict(req, res);
    if (body == null) return true;
      const presented = presentedNetSession(req);
      if (presented && String(body.sessionId || "") === presented) recordLogout(body.sessionId, clientIp(req));
      send(res, 200, { ok: true });
    } catch {
      send(res, 200, { ok: true });
    }
    return true;
  }
  if (url.pathname === "/__desktop/books-quiet" && method === "GET") {
    if (!(requestIsLoopback(req) && requestHostTrusted(req))) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    const quiet = booksQuiet();
    send(res, 200, { ok: true, busy: quiet.busy, lastWriteAt: quiet.lastWriteAt });
    return true;
  }
  if (url.pathname === "/__desktop/heartbeat" && method === "POST") {
    try {
      const body = await readJsonStrict(req, res);
    if (body == null) return true;
      const alive = heartbeat(body.sessionId, clientIp(req));
      if (!alive) {
        send(res, 200, signedOutPayload(body.sessionId));
        return true;
      }
      const changed = companySwitchMessage(body.sessionId);
      send(res, 200, { ok: true, companyChanged: Boolean(changed), error: changed });
    } catch {
      send(res, 200, { ok: true });
    }
    return true;
  }
  if (url.pathname === "/__desktop/activity" && method === "POST") {
    try {
      const body = await readJsonStrict(req, res);
    if (body == null) return true;
      const presented = presentedNetSession(req);
      const sessionId = String(body.sessionId || "");
      if (!presented || sessionId !== presented) {
        send(res, 403, { ok: false, error: "Not allowed" });
        return true;
      }
      noteUserAction();
      const result = touchActivity(sessionId, clientIp(req));
      if (!result.ok) {
        const out = { ok: false, signedOut: true };
        if (result.reason) {
          out.reason = result.reason;
          out.user = result.user || "";
        }
        send(res, 200, out);
        return true;
      }
      send(res, 200, { ok: true, signedOut: false });
    } catch {
      send(res, 200, { ok: true, signedOut: false });
    }
    return true;
  }
  if (url.pathname === "/__desktop/hisec-status" && method === "GET") {
    const caller = hisecCaller(req);
    if (!caller.ok) {
      send(res, caller.status, { ok: false, error: caller.error });
      return true;
    }
    const licence = readLicenceHiSec();
    const selfChange = readHisecSelfOn(dataRoot());
    if (licence) {
      send(res, 200, { set: true, licence: true, selfChange, defaultPin: false });
      return true;
    }
    const state = await companyHiSecState();
    send(res, 200, { ...state, licence: false, selfChange });
    return true;
  }
  if (url.pathname === "/__desktop/hisec-verify" && method === "POST") {
    const caller = hisecCaller(req);
    if (!caller.ok) {
      send(res, caller.status, { ok: false, error: caller.error });
      return true;
    }
    const paused = hisecLockMessage(caller.username);
    if (paused) {
      send(res, 403, { ok: false, error: paused });
      return true;
    }
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    const result = await hiSecPinMatches(body.pin);
    const decision = result.ok || result.error === "Wrong Hi-Sec PIN"
      ? reviewHisecAttempt(caller.username, result.ok)
      : { ok: false, error: result.error || "Wrong Hi-Sec PIN" };
    send(res, decision.ok ? 200 : 403, { ok: decision.ok, error: decision.ok ? "" : (decision.error || "Wrong Hi-Sec PIN") });
    return true;
  }
  if (url.pathname === "/__desktop/hisec-licence-set" && method === "POST") {
    const superOk = requestIsLoopback(req) && requestHostTrusted(req) && superAdminSessionProof(rootDir, presentedHeader(req, "x-sjmr-superadmin-session"), { ip: clientIp(req) }).ok;
    const live = networkSessionLive(presentedNetSession(req));
    const role = String(live?.role || "").toUpperCase();
    const selfOn = readHisecSelfOn(dataRoot());
    if (!superOk && !(role === "ADMIN" && selfOn)) {
      const denied = role === "ADMIN" && !selfOn
        ? "Your software provider has not allowed PIN changes."
        : "Not allowed";
      send(res, 403, { ok: false, error: denied });
      return true;
    }
    const body = await readJsonSoft(req, res);
    if (body == null) return true;
    const done = await hiSecLicenceChange({ superOk, role, username: superOk ? "superadmin" : String(live?.username || "admin"), current: body.current, pin: body.pin });
    send(res, done.ok ? 200 : done.status, done.ok ? { ok: true, rev: done.rev } : { ok: false, error: done.error });
    return true;
  }
  if (url.pathname === "/__desktop/fn-mode" && (method === "GET" || method === "POST")) {
    // Developer only: the SuperAdmin window on the main PC (host token) or a remote Developer window (proof + approved address).
    if (actorRole(req) !== "SUPERADMIN" || !(requestHostTrusted(req) || remoteDeveloper(req))) {
      send(res, 403, { ok: false, error: "Not allowed" });
      return true;
    }
    if (method === "POST") {
      const body = await readJsonSoft(req, res);
      if (body == null) return true;
      if (body.mode !== "on" && body.mode !== "off" && body.mode !== "all") {
        send(res, 400, { ok: false, error: "Choose off, on (reading actions) or all (reading and writing actions)." });
        return true;
      }
      fnHost.setMode(body.mode);
    }
    send(res, 200, { ok: true, ...(await fnHost.info()) });
    return true;
  }
  if (url.pathname === "/__desktop/fn-status" && method === "GET") {
    send(res, 200, { ...(await fnHost.status()), closed: !((requestIsLoopback(req) && requestHostTrusted(req)) || remoteDeveloper(req)) });
    return true;
  }
  // Plan v3 10: an Administrator confirms the first save into the new database (types the company name).
  if (url.pathname === "/__desktop/books-confirm-native" && method === "POST") {
    try {
      if (companyMismatch(req)) {
        send(res, 409, { ok: false, code: COMPANY_CHANGED_CODE, error: COMPANY_CHANGED_TEXT });
        return true;
      }
      const body = await readJsonStrict(req, res);
      if (body == null) return true;
      const live = networkSessionLive(presentedNetSession(req));
      const out = await confirmFirstNativeWrite({ role: actorRole(req), typedName: body.companyName, actor: String(live?.username || actorRole(req) || ""), pc: clientIp(req) });
      send(res, 200, out);
    } catch (err) {
      send(res, Number(err && err.status) || 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }
  if ((url.pathname === "/__desktop/fn" || url.pathname === "/__desktop/fn-big") && method === "POST") {
    try {
      if (companyMismatch(req)) {
        send(res, 409, { ok: false, code: COMPANY_CHANGED_CODE, error: COMPANY_CHANGED_TEXT });
        return true;
      }
      const forScope = fnHost.scopeNow(); // Fix 915: these books and no others
      const body = await readJsonStrict(req, res);
      if (body == null) return true;
      const gate = booksRequestGate(req, { write: String(body.method || "").toUpperCase() !== "GET" });
      if (gate) {
        send(res, gate.status, { ok: false, code: gate.code, error: gate.error });
        return true;
      }
      // The request is handed on as a copy of what the checks read (headers, peer address): a background step of an action (the WhatsApp
      // queue) may still ask the main PC a question after this request has ended.
      const who = await fnIdentity(req, body.userId);
      if (!who.ok) {
        send(res, who.status, { ok: false, error: who.error });
        return true;
      }
      noteUserAction(String(body.name || ""));
      const value = await fnHost.run({ name: String(body.name || ""), method: String(body.method || ""), data: body.data === null ? undefined : body.data, requestId: body.requestId, forScope, userId: who.userId, caller: who.caller, req: { headers: { ...req.headers }, socket: { remoteAddress: req.socket?.remoteAddress }, url: req.url, method: req.method } });
      send(res, 200, { ok: true, value });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = Number(err && err.status) || 400;
      send(res, status, { ok: false, error: message, code: err && err.code ? String(err.code) : "" });
    }
    return true;
  }
  if (url.pathname === "/__desktop/sql" && method === "POST") {
    try {
      if (companyMismatch(req)) {
        send(res, 409, { ok: false, code: COMPANY_CHANGED_CODE, error: COMPANY_CHANGED_TEXT });
        return true;
      }
      const live = networkSessionLive(presentedNetSession(req));
      const localTrusted = requestIsLoopback(req) && requestHostTrusted(req);
      if (localTrusted && presentedNetSession(req) && !live && actorRole(req) !== "SUPERADMIN") {
        send(res, 401, { ok: false, code: "SESSION_EXPIRED", error: "Your sign-in has expired. Sign in again. The books were not changed." });
        return true;
      }
      // SuperAdmin has no staff session: the main PC uses the host token, the remote window its proof + IP.
      const signedIn = Boolean(live) || remoteDeveloper(req);
      if (!booksSqlAllowed({ loopback: requestIsLoopback(req), hostTrusted: requestHostTrusted(req), sessionLive: signedIn })) {
        send(res, 401, { ok: false, error: clearedSessionError(req, "Sign in to this company first. The books were not changed.") });
        return true;
      }
      const body = await readJsonStrict(req, res);
    if (body == null) return true;
      // Staff PCs and phones never fall back to raw SQL. The trusted main-PC window and approved remote Developer retain maintenance access.
      if (!localTrusted && !remoteDeveloper(req)) {
        const closedLog = sqlWriteKind(body.text)
          ? { user: String(live?.username || ""), role: actorRole(req), ip: clientIp(req), company: String(readCompanyRegistry(rootDir)?.active || ""), text: body.text, ok: false }
          : null;
        if (closedLog) logSqlWrite(dataRoot(), closedLog);
        send(res, 403, { ok: false, code: RAW_SQL_CLOSED_CODE, error: RAW_SQL_CLOSED });
        return true;
      }
      const sqlGate = booksRequestGate(req, sqlGateKind(body.text));
      if (sqlGate) {
        send(res, sqlGate.status, { ok: false, code: sqlGate.code, error: sqlGate.error });
        return true;
      }
      noteUserAction();
      const licenseReview = reviewLicenseSql({ canPost: currentLicense().canPost, text: body.text });
      if (!licenseReview.ok) {
        send(res, 403, { ok: false, error: licenseReview.error });
        return true;
      }
      const role = actorRole(req);
      const sqlTrusted = localTrusted && (role === "ADMIN" || role === "SUPERADMIN" || (!live && !presentedNetSession(req) && !presentedHeader(req, "x-sjmr-superadmin-session")));
      const review = reviewBooksSql({ localTrusted: sqlTrusted, role, text: body.text, params: body.params });
      const logEntry = sqlTrusted || !sqlWriteKind(body.text) ? null : {
        user: role === "SUPERADMIN" ? "Main PC (remote)" : String(live?.username || ""),
        role,
        ip: clientIp(req),
        company: String(readCompanyRegistry(rootDir)?.active || ""),
        text: body.text,
      };
      if (!review.ok) {
        if (logEntry) logSqlWrite(dataRoot(), { ...logEntry, ok: false });
        send(res, 403, { ok: false, error: review.error });
        return true;
      }
      if (companyMismatch(req)) { // Fix 915: a switch that ended while the request was read
        send(res, 409, { ok: false, code: COMPANY_CHANGED_CODE, error: COMPANY_CHANGED_TEXT });
        return true;
      }
      const rows = sqlRowsForCaller(await runSql(body.session, body.text, body.params), {
        localTrusted: sqlTrusted,
        role,
      });
      if (logEntry) logSqlWrite(dataRoot(), logEntry);
      send(res, 200, { ok: true, rows });
    } catch (err) {
      send(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }
  if (url.pathname === "/__desktop/import-books" && method === "POST") {
    try {
      if (companyMismatch(req)) {
        send(res, 409, { ok: false, code: COMPANY_CHANGED_CODE, error: COMPANY_CHANGED_TEXT });
        return true;
      }
      const live = networkSessionLive(presentedNetSession(req));
      if (!(requestIsLoopback(req) && requestHostTrusted(req)) && (await fnHost.closesRawSql())) {
        send(res, 403, { ok: false, code: RAW_SQL_CLOSED_CODE, error: "Restore the company with Backup > Restore. The books were not changed." });
        return true;
      }
      if (!importBooksAllowed({
        loopback: requestIsLoopback(req),
        hostTrusted: requestHostTrusted(req),
        sessionLive: Boolean(live),
        sessionRole: live?.role || "",
      })) {
        send(res, 403, { ok: false, error: "Only an administrator can restore the company. The books were not changed." });
        return true;
      }
      if (!currentLicense().canPost) {
        send(res, 403, { ok: false, error: LICENCE_READONLY });
        return true;
      }
      const body = await readJsonStrict(req, res);
    if (body == null) return true;
      await importBooks(body);
      scheduleStaffSync();
      send(res, 200, { ok: true });
    } catch (err) {
      send(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }
  return false;
}
