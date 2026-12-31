import {
  booksFileName,
  exportBooks,
  getSavedFolderHandle,
  importBooks,
  openCompanyIdOrEmpty,
  type BooksFile,
} from "@/lib/local-backup";
import { assertBackupCountry, type CountryRef } from "@/lib/tax/backup-country";
import { getLocalSql, requestEmptySeed, resetLocalSql, wipeBooksIdb } from "@/lib/local-db";
import { backupMayRun } from "@/lib/perf-guard";
import { beginWait, withWait } from "@/lib/wait-note";
import { encodeBooksBackup, backupIsEncrypted, backupRequiresPassword, decryptBooksJson } from "../../desktop/backup-codec.mjs";
export { backupIsEncrypted, backupRequiresPassword, decryptBooksJson, encryptBooksJson } from "../../desktop/backup-codec.mjs";

import { isKnownBackupApp } from "@/lib/legacy-ids";
import { isModuleEnabled } from "@/lib/module-flags";

const VAULT = "sjmr-backup-vault";
const STORE = "backups";
/** Fix 872: the list of the saved copies without their content. */
const LIST_DB = "sjmr-backup-list";
const SCHEDULE_KEY = "sjmr.auto-backup";
const UNLOCK_KEY = "sjmr.db-unlocked";
const MAX_KEEP = 20;

export type DbStats = {
  present: boolean;
  storage: "disk" | "memory";
  sizeBytes: number;
  updatedAt: string | null;
  customers: number;
  vendors: number;
  invoices: number;
  receipts: number;
  items: number;
  journals: number;
};

export type VaultBackup = {
  id: string;
  name: string;
  createdAt: string;
  sizeBytes: number;
  json: string;
  encrypted?: boolean;
  folderPath?: string;
  folderError?: string;
  vaultSaved?: boolean;
  /** Where the time went, for example "read 3 s, encrypt 1 s, vault 90 s, folder 2 s" (Fix 300). */
  timing?: string;
  companyId?: string;
  companyName?: string;
};

/** A saved copy without its content. */
export type VaultEntry = Omit<VaultBackup, "json">;

export type BackupSchedule = {
  enabled: boolean;
  hours: number;
  lastAt: string | null;
};

/** Read only for compatibility with an older password-protected backup session. */
export function peekRestorePassword() {
  try { return sessionStorage.getItem("sjmr.restore-password-session") || ""; }
  catch { return ""; }
}

/** CE Fix 16: a locked backup file asks for its password first. "" = the file needs none, null = the person cancelled. */
export async function passwordForBackup(file: File): Promise<string | null> {
  if (!backupRequiresPassword(await file.text())) return "";
  const { askBackupPassword } = await import("@/lib/hi-sec");
  return peekRestorePassword() || askBackupPassword(file.name);
}

function openNamedVault(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function openVault(): Promise<IDBDatabase> {
  return openNamedVault(VAULT);
}

export function isDbUnlocked() {
  if (typeof sessionStorage === "undefined") return false;
  try {
    return sessionStorage.getItem(UNLOCK_KEY) === "1";
  } catch {
    return false;
  }
}

export function unlockDbPanel(_password: string) {
  throw new Error("Developer is only available when signed in as SuperAdmin.");
}

export function lockDbPanel() {
  try {
    sessionStorage.removeItem(UNLOCK_KEY);
  } catch {
    /* ignore */
  }
}

export async function getDbStats(): Promise<DbStats> {
  const { booksStats } = await import("@/lib/server/books-admin");
  const stats = await booksStats();
  const { customers, vendors, invoices, receipts, items, journals, updatedAt } = stats;
  const last = (await listVaultBackups())[0];
  const sizeBytes = last?.sizeBytes || Math.max(12_000, (customers + invoices + receipts + items) * 420);
  const storage: "disk" | "memory" =
    typeof window !== "undefined" && window.self === window.top
      ? "disk"
      : "memory";
  return {
    present: true,
    storage,
    sizeBytes,
    updatedAt,
    customers,
    vendors,
    invoices,
    receipts,
    items,
    journals,
  };
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

async function openCompanyId(): Promise<string> {
  try {
    const { booksStatus } = await import("@/lib/lan-sql");
    const status = await booksStatus();
    return String(status?.companyId || "") || "main";
  } catch {
    return "main";
  }
}

export function vaultCompanyId(row: { companyId?: string }): string {
  return String(row.companyId || "") || "main";
}

export function vaultRowsForCompany<T extends { companyId?: string }>(rows: T[], companyId: string): T[] {
  const id = companyId || "main";
  return rows.filter((row) => vaultCompanyId(row) === id);
}

export function backupSettingsName(file: { tables?: { settings?: Array<{ id?: string; company_name?: string }> } }): string {
  const rows = file.tables?.settings || [];
  const row = rows.find((item) => item?.id === "company") || rows[0];
  return String(row?.company_name || "").trim();
}

export function otherCompanyRestoreError(backupName: string, openName: string, hasData: boolean, ids?: { backup?: string; open?: string }): string {
  const from = String(backupName || "").trim();
  const open = String(openName || "").trim();
  if (!hasData) return "";
  // A backup that carries its company id is compared by id: two companies can have the same name.
  const backupId = String(ids?.backup || "").trim();
  const openId = String(ids?.open || "").trim();
  if (backupId && openId) {
    if (backupId === openId) return "";
    return `This backup is from another company${from ? ` (${from})` : ""}. The open company is ${open || "another company"}.`;
  }
  if (!from || !open || from === open) return "";
  return `This backup is for ${from}. The open company is ${open}.`;
}

/** Tables whose rows show that the open company is in use (a company with only items or payroll is not empty). */
export const IN_USE_TABLES = ["customers", "suppliers", "items", "invoices", "receipts", "purchases", "vendor_payments", "vouchers", "employees"];

async function openBooksIdentity(): Promise<{ name: string; id: string; hasData: boolean }> {
  try {
    const { booksIdentity } = await import("@/lib/server/books-admin");
    const found = await booksIdentity();
    return { name: found.name, id: await openCompanyIdOrEmpty(), hasData: found.hasData };
  } catch {
    return { name: "", id: "", hasData: false };
  }
}

async function openBooksCountryNow(): Promise<CountryRef> {
  const { booksCountry } = await import("@/lib/server/books-admin");
  return booksCountry();
}

/** A backup from another country is never restored here, and there is no confirm-anyway. Checked before the pre-restore backup is made. */
async function refuseOtherCountryBackup(parsed: BooksFile, expect?: CountryRef) {
  assertBackupCountry(parsed, expect ?? (await openBooksCountryNow()));
}

async function refuseOtherCompanyBackup(parsed: BooksFile, opts?: { confirmOther?: boolean }) {
  if (opts?.confirmOther) return;
  const open = await openBooksIdentity();
  const message = otherCompanyRestoreError(backupSettingsName(parsed), open.name, open.hasData, { backup: parsed.company_id, open: open.id });
  if (message) throw new Error(message);
}

export async function restoreAfterConfirm(
  run: (opts?: { confirmOther: boolean }) => Promise<void>,
): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (!msg.startsWith("This backup is for ") && !msg.startsWith("This backup is from another company")) throw err;
    const { confirmChoice } = await import("@/components/confirm-dialog");
    const ok = await confirmChoice(msg, {
      title: "Different company",
      confirmLabel: "Restore",
      cancelLabel: "Cancel",
      danger: true,
    });
    if (!ok) return false;
    await run({ confirmOther: true });
    return true;
  }
}

export function formatWhen(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

/** Fix 301: the old prune read EVERY saved backup (all their JSON) just to count them, 3 s to 40 s for 3 MB books.
 * Now the ids of this company's vault rows are kept in a small list and only the surplus ids are deleted. */
const vaultIdsKey = (companyId: string) => `sjmr.vault-ids.${companyId || "main"}`;

export function vaultIdsAfterAdd(ids: string[], id: string, keep: number): { ids: string[]; drop: string[] } {
  const all = Array.from(new Set([...ids, id])).sort();
  const drop = all.length > keep ? all.slice(0, all.length - keep) : [];
  return { ids: all.slice(drop.length), drop };
}

async function deleteVaultIds(db: IDBDatabase, ids: string[]) {
  for (const id of ids) {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

async function putVault(row: VaultBackup, lap?: (name: string) => void) {
  const db = await openVault();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  lap?.("vault write");
  const companyId = await openCompanyId();
  const key = vaultIdsKey(companyId);
  let known: string[] | null = null;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) known = (JSON.parse(raw) as unknown[]).map(String);
  } catch {
    known = null;
  }
  if (!known) {
    // First time on this PC: one slow look at the old rows, then the list is kept.
    known = vaultRowsForCompany(await listVaultBackups(), companyId).map((r) => r.id);
  }
  const { ids, drop } = vaultIdsAfterAdd(known, row.id, MAX_KEEP);
  await deleteVaultIds(db, drop);
  listing = null; // a look that began before this copy was written is not used for the next one
  try {
    window.localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    /* no storage: the next backup does the slow look again */
  }
  lap?.("vault prune");
}

const done = <T,>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const vaultRow = (db: IDBDatabase, id: string) => done<VaultBackup | undefined>(db.transaction(STORE, "readonly").objectStore(STORE).get(id));

function toEntry(row: VaultBackup): VaultEntry {
  const { json, ...entry } = row;
  return { ...entry, sizeBytes: row.sizeBytes || json?.length || 0, encrypted: row.encrypted || backupIsEncrypted(json) };
}

/**
 * Fix 872: name, time and size of every saved copy, kept beside the copies in a small list of its own (LIST_DB). Before, each look at the
 * list read the full content of the last 20 backups of every company: hundreds of MB, a busy disk and a window that stood still.
 * The keys of the copies decide what is in the list, so a copy written or removed by an older program is found or dropped here. Only a
 * copy that is not in the list yet is opened, one at a time (the first look after the update; then only new ones).
 */
let listing: Promise<VaultEntry[]> | null = null;
function vaultEntries(): Promise<VaultEntry[]> {
  listing ||= readVaultEntries().finally(() => { listing = null; });
  return listing;
}
async function readVaultEntries(): Promise<VaultEntry[]> {
  const db = await openVault();
  let list: IDBDatabase | null = null;
  let note: ReturnType<typeof beginWait> | null = null;
  try {
    const keys = (await done(db.transaction(STORE, "readonly").objectStore(STORE).getAllKeys())).map(String);
    list = await openNamedVault(LIST_DB).catch(() => null);
    const store = (mode: IDBTransactionMode) => list!.transaction(STORE, mode).objectStore(STORE);
    const kept = new Map<string, VaultEntry>();
    if (list) for (const row of await done<VaultEntry[]>(store("readonly").getAll()).catch(() => [])) kept.set(row.id, row);
    const out: VaultEntry[] = [];
    const unread = keys.filter((id) => !kept.has(id)).length;
    let opened = 0;
    if (unread > 2) note = beginWait("Preparing the backup list… This is done once.");
    for (const id of keys) {
      let entry = kept.get(id);
      if (!entry) {
        note?.change(`Preparing the backup list, ${++opened} of ${unread}… This is done once.`);
        const row = await vaultRow(db, id);
        if (!row) continue;
        entry = toEntry(row);
        if (list) await done(store("readwrite").put(entry)).catch(() => undefined);
      }
      kept.delete(id);
      out.push(entry);
    }
    if (list) for (const id of kept.keys()) await done(store("readwrite").delete(id)).catch(() => undefined);
    return out;
  } finally {
    note?.end();
    db.close();
    list?.close();
  }
}

/** The saved copies of the open company, newest first, without their content (`readVaultBackup` reads one). */
export async function listVaultBackups(): Promise<VaultEntry[]> {
  if (typeof indexedDB === "undefined") return [];
  try {
    const rows = await vaultEntries();
    return vaultRowsForCompany(rows, await openCompanyId()).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  } catch {
    return [];
  }
}

/** One saved copy of the open company with its content. */
export async function readVaultBackup(id: string): Promise<VaultBackup | null> {
  if (typeof indexedDB === "undefined") return null;
  const db = await openVault();
  try {
    const row = await vaultRow(db, id);
    return (row && vaultRowsForCompany([row], await openCompanyId())[0]) || null;
  } finally {
    db.close();
  }
}

export async function downloadVaultBackup(id: string): Promise<void> {
  const row = await readVaultBackup(id);
  if (!row) throw new Error("Backup not found");
  downloadJson(row.name, row.json);
}

export async function desktopBackupHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  try {
    const { netSessionId } = await import("@/lib/local-auth");
    const sid = netSessionId();
    if (sid) headers["x-sjmr-net-session"] = sid;
  } catch {
    /* not signed in on this window */
  }
  if (typeof window !== "undefined") {
    try {
      const id = window.sessionStorage.getItem("sjmr.superadmin-session") || "";
      if (id) headers["x-sjmr-superadmin-session"] = id;
    } catch {
      /* this window has no Developer session */
    }
    const office = (window as Window & { sjmrOffice?: { hostPdfToken?: () => Promise<string> } }).sjmrOffice;
    if (office?.hostPdfToken) {
      try {
        const token = String((await office.hostPdfToken()) || "");
        if (token) headers["x-sjmr-host-token"] = token;
      } catch {
        /* the main PC token is missing */
      }
    }
  }
  return headers;
}

/** Google Drive call with the same sign-in headers as a local backup. */
export async function cloudRequest(body: Record<string, unknown>): Promise<Response> {
  return fetch("/__desktop/cloud", { method: "POST", headers: await desktopBackupHeaders(), body: JSON.stringify(body) });
}

/** Books protection switches, status and safety copy on the main PC (Fix 110). */
export async function protectionRequest(body: Record<string, unknown>): Promise<Response> {
  return fetch("/__desktop/protection", { method: "POST", headers: await desktopBackupHeaders(), body: JSON.stringify(body) });
}

/** Community Edition: the anonymous install count switch on this PC. */
export async function installCountRequest(body: Record<string, unknown>): Promise<Response> {
  return fetch("/__desktop/install-count", { method: "POST", headers: await desktopBackupHeaders(), body: JSON.stringify(body) });
}

/** Community Edition: the optional registration, kept in the data folder of the main PC. */
export async function freeRegisterRequest(body: Record<string, unknown>): Promise<Response> {
  return fetch("/__desktop/free-register", { method: "POST", headers: await desktopBackupHeaders(), body: JSON.stringify(body) });
}

/** Program updates on the main PC (Fix 168): status, check, download, install. */
export async function updateRequest(body: Record<string, unknown>): Promise<Response> {
  return fetch("/__desktop/update", { method: "POST", headers: await desktopBackupHeaders(), body: JSON.stringify(body) });
}

/** Downloads one Google Drive backup for restore (SuperAdmin only on the server). */
export async function cloudFileRequest(id: string): Promise<Response> {
  return fetch(`/__desktop/cloud-file?id=${encodeURIComponent(id)}`, { headers: await desktopBackupHeaders() });
}

/** The Google Drive copy after a local backup runs only while the Google Drive module is on for this company and in the licence (Fix 143). */
async function cloudModuleOn(): Promise<boolean> {
  try {
    const sql = await getLocalSql();
    const rows = await sql.query<{ module_flags: string | null }>("select module_flags from settings where id = 'company'");
    return isModuleEnabled(rows[0]?.module_flags, "cloudBackup");
  } catch {
    return true;
  }
}

/** Fix 659: the backup folder accepts only .json / .sjmr.bak names; a label such as "before-vyb-proforma" gets the extension there (the in-app copy keeps its label). */
export function folderFileName(name: string) {
  return /\.(json|sjmr\.bak)$/i.test(name) ? name : `${name}.sjmr.bak`;
}

/** Fix 659: windows of one PC share localStorage; the first one to claim a backup runs it, the others skip it. */
export function claimBackup(companyId?: string, windowMs = 90_000): boolean {
  try {
    const key = `sjmr.backup-claim:${scheduleCompany(companyId)}`;
    const now = Date.now();
    const at = Number(localStorage.getItem(key) || 0);
    if (at && now - at < windowMs) return false;
    localStorage.setItem(key, String(now));
    return true;
  } catch {
    return true;
  }
}

/** The Backup screen reads the note of the main PC again after every backup of this window. */
export const BACKUP_COPY_EVENT = "sjmr-backup-copy";

export type BackupFolderCopy = { at: string; ok: boolean; error: string; lastOkAt: string };

/** Fix 9: how the last copy into the backup folder went (null = none yet, another folder, or no main PC to ask). */
export async function backupFolderCopy(): Promise<BackupFolderCopy | null> {
  const answer = await fetch("/__desktop/backup-folder-copy", { headers: await desktopBackupHeaders() }).catch(() => null);
  if (!answer?.ok) return null;
  const body = (await answer.json().catch(() => null)) as { copy?: BackupFolderCopy | null } | null;
  return body?.copy?.at ? body.copy : null;
}

export async function saveBackupToVault(label?: string, password?: string, backupFolder?: string, cloudForce = false): Promise<VaultBackup> {
  // Password arguments from older callers never control new backup encryption.
  const marks: [string, number][] = [];
  const started = Date.now();
  let mark = started;
  const lap = (name: string) => { const now = Date.now(); marks.push([name, now - mark]); mark = now; };
  const data = await exportBooks();
  lap("read");
  const json = await encodeBooksBackup(data);
  lap("encrypt");
  const encrypted = backupIsEncrypted(json);
  const createdAt = new Date().toISOString();
  let company: string;
  try {
    company = (await openBooksIdentity()).name;
  } catch {
    company = "";
  }
  const companyId = await openCompanyId();
  const row: VaultBackup = {
    id: `${Date.now()}`,
    name: label || booksFileName(company || "Company", new Date(createdAt)),
    createdAt,
    sizeBytes: json.length,
    json,
    encrypted,
    companyId,
    companyName: company,
  };
  await putVault(row, lap);
  const dir = await getSavedFolderHandle();
  let folderError = "";
  if (dir) {
    try {
      const file = await dir.getFileHandle(row.name, { create: true });
      const writable = await file.createWritable();
      await writable.write(json);
      await writable.close();
    } catch (err) {
      folderError = err instanceof Error ? err.message : "The chosen folder could not be written.";
    }
  }
  const folder = String(backupFolder || "").trim();
  let savedPath = "";
  try {
    const headers = await desktopBackupHeaders();
    // Fix 9: a folder that cannot be reached is no longer passed over in silence. The main PC tries it and keeps the result for the Backup screen.
    const place = folder ? null : await fetch("/__desktop/default-backup-folder", { headers }).catch(() => null);
    const known = (await place?.json().catch(() => null)) as { path?: string; error?: string } | null;
    const dest = folder || String(known?.path || "") || (place?.status === 500 && known?.error ? "main-pc" : "");
    if (dest) {
      const saved = await fetch("/__desktop/save-backup-file", {
        method: "POST",
        headers,
        body: JSON.stringify({ folder: dest, name: folderFileName(row.name), json }),
      }).then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok) {
          folderError = folderError || String(body?.error || "The backup folder could not be written.");
          return null;
        }
        return body;
      }).catch((err) => {
        folderError = folderError || (err instanceof Error ? err.message : "The backup folder could not be written.");
        return null;
      });
      if (saved && saved.path) savedPath = String(saved.path);
      else if (saved && saved.ok === false) folderError = folderError || String(saved.error || "The backup folder could not be written.");
    }
  } catch (err) {
    folderError = folderError || (err instanceof Error ? err.message : "The backup folder could not be written.");
  }
  lap("folder");
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BACKUP_COPY_EVENT));
  if (savedPath && (await cloudModuleOn())) {
    void cloudRequest({ action: "after-local", name: folderFileName(row.name), localId: row.id, path: savedPath, force: Boolean(cloudForce) }).catch(() => undefined);
  }
  const timing = marks.map(([name, ms]) => `${name} ${ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`}`).join(", ");
  try { console.info(`[backup] ${timing}`); } catch { /* no console */ }
  return { ...row, folderPath: savedPath, folderError, vaultSaved: true, timing };
}

export function downloadJson(name: string, json: string) {
  const blob = new Blob([json], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name.endsWith(".json") || name.endsWith(".bak") ? name : `${name}.sjmr.bak`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function downloadCurrentBackup(password: string) {
  const row = await saveBackupToVault(undefined, password);
  downloadJson(row.name, row.json);
  return row;
}

export async function restoreFromVault(id: string, password: string, opts?: { confirmOther?: boolean }, expect?: CountryRef) {
  const row = await readVaultBackup(id);
  if (!row) throw new Error("Backup not found");
  const plain = backupIsEncrypted(row.json) ? await decryptBooksJson(row.json, password) : row.json;
  const parsed = JSON.parse(plain) as BooksFile;
  if (!parsed?.tables) throw new Error("This is not a books backup file");
  await refuseOtherCountryBackup(parsed, expect);
  await refuseOtherCompanyBackup(parsed, opts);
  await importBooks(parsed, expect ? { expect } : undefined);
  await resetLocalSql();
}

/** Reads a backup file and refuses it when it is from another country than `expect`. Touches no books. */
export async function checkBackupCountry(file: File, password: string, expect: CountryRef): Promise<void> {
  const text = await file.text();
  const plain = backupIsEncrypted(text) ? await decryptBooksJson(text, password) : text;
  const parsed = JSON.parse(plain) as BooksFile;
  if (!parsed || !isKnownBackupApp(parsed.app) || !parsed.tables) throw new Error("This is not a books backup file");
  assertBackupCountry(parsed, expect);
}

export async function restoreFromUpload(file: File, password: string, opts?: { confirmOther?: boolean }, expect?: CountryRef) {
  const text = await file.text();
  const plain = backupIsEncrypted(text) ? await decryptBooksJson(text, password) : text;
  const parsed = JSON.parse(plain) as BooksFile;
  if (!parsed || !isKnownBackupApp(parsed.app) || !parsed.tables) {
    throw new Error("This is not a books backup file");
  }
  await refuseOtherCountryBackup(parsed, expect);
  await refuseOtherCompanyBackup(parsed, opts);
  const backup = await saveBackupToVault(
    `pre-restore-${new Date().toISOString().slice(0, 19).replace(/[:.]/g, "-")}.sjmr.bak`,
    password,
  );
  await assertBackupReadable(backup);
  await importBooks(parsed, expect ? { expect } : undefined);
  await resetLocalSql();
}

async function assertBackupReadable(row: VaultBackup) {
  if (!row?.id || !row.json || row.json.length < 40) throw new Error("The pre-clear backup was not saved. Nothing was cleared.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.json);
  } catch {
    throw new Error("The pre-clear backup could not be read. Nothing was cleared.");
  }
  const body = parsed as { tables?: unknown; app?: string; data?: string; salt?: string; iv?: string };
  const encrypted = body.app === "sjmr-encrypted-backup" && Boolean(body.data && body.salt && body.iv);
  const plain = Boolean(body.tables && typeof body.tables === "object");
  if (!encrypted && !plain) throw new Error("The pre-clear backup is not a books file. Nothing was cleared.");
  const stored = await readVaultBackup(row.id).catch(() => null);
  if (!stored?.json || stored.json.length < 40) {
    throw new Error("The pre-clear backup is not in the backup list. Nothing was cleared.");
  }
}

type StoredSchedule = BackupSchedule & { lastByCompany?: Record<string, string> };

function scheduleCompany(companyId?: string) {
  return String(companyId || "") || "main";
}

function readStoredSchedule(): StoredSchedule {
  try {
    const raw = localStorage.getItem(SCHEDULE_KEY);
    if (!raw) return { enabled: false, hours: 24, lastAt: null };
    const parsed = JSON.parse(raw) as StoredSchedule;
    return parsed && typeof parsed === "object" ? parsed : { enabled: false, hours: 24, lastAt: null };
  } catch {
    return { enabled: false, hours: 24, lastAt: null };
  }
}

function scheduleLastMap(stored: StoredSchedule): Record<string, string> {
  const map = { ...(stored.lastByCompany || {}) };
  if (stored.lastAt && !map.main) map.main = stored.lastAt;
  return map;
}

export function readSchedule(companyId?: string): BackupSchedule {
  const stored = readStoredSchedule();
  const map = scheduleLastMap(stored);
  return {
    enabled: Boolean(stored.enabled),
    hours: Math.max(1, Number(stored.hours) || 24),
    lastAt: map[scheduleCompany(companyId)] || null,
  };
}

export function writeSchedule(next: BackupSchedule, companyId?: string) {
  const stored = readStoredSchedule();
  const map = scheduleLastMap(stored);
  const id = scheduleCompany(companyId);
  if (next.lastAt) map[id] = next.lastAt;
  else delete map[id];
  localStorage.setItem(
    SCHEDULE_KEY,
    JSON.stringify({
      enabled: Boolean(next.enabled),
      hours: Math.max(1, Number(next.hours) || 24),
      lastAt: map.main || null,
      lastByCompany: map,
    }),
  );
}

export function loginBackupDayKey(companyId?: string) {
  return `sjmr.login-backup-day:${scheduleCompany(companyId)}`;
}

/** Fix 165: backups at sign-in start this long after the screens open. */
export const BACKUP_START_DELAY_MS = 2 * 60 * 1000;

let loopTimer: number | undefined;
let backupStartTimer: number | undefined;
let backupRunning = false;
let backupInputWatch = false;
let lastInputAt = 0;
let backupDeferredSince: number | null = null;
let backupCompanyId = "";

function noteBackupInput() {
  lastInputAt = Date.now();
}

/** The main PC asks its own books whether any window or staff PC has just saved. A missing answer does not block the copy. */
async function hostBackupQuiet(): Promise<{ busy: boolean; lastWriteAt: number }> {
  try {
    const res = await fetch("/__desktop/books-quiet", { headers: await desktopBackupHeaders(), signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return { busy: false, lastWriteAt: 0 };
    const body = (await res.json()) as { busy?: boolean; lastWriteAt?: number };
    return { busy: body.busy === true, lastWriteAt: Number(body.lastWriteAt) || 0 };
  } catch {
    return { busy: false, lastWriteAt: 0 };
  }
}

const AUTO_BACKUP_NOTE = "Saving the automatic backup… You can keep working.";

export function startAutoBackupLoop() {
  if (typeof window === "undefined") return;
  window.clearInterval(loopTimer);
  window.clearTimeout(backupStartTimer);
  if (!backupInputWatch) {
    window.addEventListener("keydown", noteBackupInput, true);
    window.addEventListener("pointerdown", noteBackupInput, true);
    backupInputWatch = true;
  }
  const tick = () => {
    if (backupRunning) return;
    backupRunning = true;
    void (async () => {
      const { isClientOfMainPc } = await import("@/lib/server-fn-client");
      if (await isClientOfMainPc()) return;
      const id = await openCompanyId();
      if (id !== backupCompanyId) {
        backupCompanyId = id;
        backupDeferredSince = null;
      }
      const s = readSchedule(id);
      if (!s.enabled) return;
      const last = s.lastAt ? new Date(s.lastAt).getTime() : 0;
      const due = last + s.hours * 60 * 60 * 1000;
      if (Date.now() < due) {
        backupDeferredSince = null;
        return;
      }
      const host = await hostBackupQuiet();
      const gate = backupMayRun({
        now: Date.now(),
        lastInputAt,
        deferredSince: backupDeferredSince,
        lastHostWriteAt: host.lastWriteAt,
        hostBusy: host.busy,
      });
      backupDeferredSince = gate.deferredSince;
      if (!gate.run) return;
      if (!claimBackup(id)) return;
      await withWait(AUTO_BACKUP_NOTE, () => saveBackupToVault());
      writeSchedule({ ...readSchedule(id), lastAt: new Date().toISOString() }, id);
      backupDeferredSince = null;
    })().catch(() => {}).finally(() => { backupRunning = false; });
  };
  // Fix 165: the first check waits 2 minutes so the backup does not compete with the screens opening after sign-in.
  backupStartTimer = window.setTimeout(tick, BACKUP_START_DELAY_MS);
  loopTimer = window.setInterval(tick, 60 * 1000);
}

export async function maybeDailyLoginBackup(backupFolder?: string) {
  if (typeof localStorage === "undefined") return;
  // Fix 292: a PC or phone that works on the main PC's books must not pull the whole books over the network at sign-in (VPN), then send them back.
  // The main PC keeps its own safety copies without any window (Backup > Protect your books), and its own window still takes this daily copy.
  const { isClientOfMainPc } = await import("@/lib/server-fn-client");
  if (await isClientOfMainPc()) return;
  const key = loginBackupDayKey(await openCompanyId());
  const day = new Date().toISOString().slice(0, 10);
  try {
    if (localStorage.getItem(key) === day) return;
    // Fix 165: the timed backup already saved a copy today (it shares the same vault): do not save a second one.
    const id = await openCompanyId();
    const last = readSchedule(id).lastAt;
    if (last && new Date(last).toISOString().slice(0, 10) === day) {
      localStorage.setItem(key, day);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, BACKUP_START_DELAY_MS + 15_000));
    const { heavyJobBlocked } = await import("@/lib/resource-guard");
    if (await heavyJobBlocked()) return; // busy PC: the next sign-in or the timed backup tries again
    if (backupRunning) return;
    backupRunning = true;
    try {
      const host = await hostBackupQuiet();
      const gate = backupMayRun({ now: Date.now(), lastInputAt, deferredSince: null, lastHostWriteAt: host.lastWriteAt, hostBusy: host.busy });
      if (!gate.run) return; // someone is saving: the next sign-in or the timed backup tries again
      if (localStorage.getItem(key) === day) return; // another window of this PC finished it while this one waited
      if (!claimBackup(await openCompanyId())) return;
      await withWait(AUTO_BACKUP_NOTE, () => saveBackupToVault(undefined, undefined, backupFolder));
      localStorage.setItem(key, day);
    } finally {
      backupRunning = false;
    }
  } catch {
    /* never block sign-in */
  }
}