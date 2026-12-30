import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeBackupFile } from "./server-gate.mjs";
import { createDecipheriv, hkdfSync, createHash, pbkdf2Sync, createCipheriv, randomBytes } from "node:crypto";
import { backupIsEncrypted, backupRequiresPassword, encodeBooksBackup, decryptBooksJson, makeOwnBackupKey, safetyEnvelope, OWN_PASSWORD_ROUNDS } from "./backup-codec.mjs";

const company = () => ({ app: "sjmr-accounting", version: 1, company_id: "a", country: "AE", tables: { settings: [{ id: "company", company_name: "Private company" }], customers: [{ id: "c", balance: 84.64, name: "Customer رصيد" }], vouchers: [{ id: "v" }], voucher_lines: [{ debit: 100.12, credit: 0 }, { debit: 0, credit: 100.12 }] } });

test("default backup encrypts all books and restores exactly without a password; fresh randomness each time", async () => {
  const file = company(), first = await encodeBooksBackup(file), second = await encodeBooksBackup(file);
  assert.equal(backupIsEncrypted(first), true); assert.equal(backupRequiresPassword(first), false);
  assert.notEqual(first, second); assert.ok(!first.includes("Private company")); assert.ok(!first.includes("voucher_lines"));
  assert.deepEqual(JSON.parse(await decryptBooksJson(first)), file);
  assert.deepEqual(JSON.parse(await decryptBooksJson(first, "irrelevant old password")), file);
  // Independent native AES-GCM verification, including authenticated metadata.
  const p = JSON.parse(first), salt = Buffer.from(p.salt, "base64"), iv = Buffer.from(p.iv, "base64"), data = Buffer.from(p.data, "base64");
  const material = createHash("sha256").update("sjmr-ce-open:a9d0280b62b2781535b1215aee87f222d5d4fad2842747ad").digest();
  const key = hkdfSync("sha256", material, salt, Buffer.from(p.keyId), 32);
  const cipher = createDecipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify([p.v, p.app, p.enc, p.keyId, p.createdAt]))); cipher.setAuthTag(data.subarray(-16));
  assert.deepEqual(JSON.parse(Buffer.concat([cipher.update(data.subarray(0, -16)), cipher.final()]).toString()), file);
});

test("Developer Off creates plain backups, older plain backups restore, and absent settings default On", async () => {
  const file = company(); file.tables.settings[0].backup_encryption_enabled = false;
  const plain = await encodeBooksBackup(file); assert.equal(backupIsEncrypted(plain), false); assert.deepEqual(JSON.parse(await decryptBooksJson(plain)), file);
  assert.equal(await decryptBooksJson(JSON.stringify(company())), JSON.stringify(company()));
  assert.equal(backupIsEncrypted(await encodeBooksBackup({ tables: {} })), true);
});

test("ciphertext, IV, salt, metadata changes and truncation are refused before any plaintext is returned", async () => {
  const raw = await encodeBooksBackup(company());
  for (const field of ["data", "iv", "salt", "createdAt"]) {
    const p = JSON.parse(raw); p[field] = (p[field][0] === "A" ? "B" : "A") + p[field].slice(1);
    await assert.rejects(() => decryptBooksJson(JSON.stringify(p)), /damaged|changed/);
  }
  const p = JSON.parse(raw); p.keyId = "future-key"; await assert.rejects(() => decryptBooksJson(JSON.stringify(p)), /Update SJMR/);
  p.keyId = "sjmr-portable-1"; await assert.rejects(() => decryptBooksJson(JSON.stringify(p)), /another edition/); p.v = 99; await assert.rejects(() => decryptBooksJson(JSON.stringify(p)), /Update SJMR/);
  await assert.rejects(() => decryptBooksJson(raw.slice(0, -12)), /not valid/);
});

test("legacy password backups made by native crypto still restore unchanged", async () => {
  const salt = randomBytes(16), iv = randomBytes(12), password = "old-backup-test", key = pbkdf2Sync(password, salt, 120000, 32, "sha256");
  const cipher = createCipheriv("aes-256-gcm", key, iv), bytes = Buffer.concat([cipher.update(JSON.stringify(company())), cipher.final(), cipher.getAuthTag()]);
  const raw = JSON.stringify({ app: "sjmr-encrypted-backup", v: 1, enc: "AES-GCM", salt: salt.toString("base64"), iv: iv.toString("base64"), data: bytes.toString("base64") });
  assert.equal(backupRequiresPassword(raw), true); await assert.rejects(() => decryptBooksJson(raw), /original backup password/);
  assert.deepEqual(JSON.parse(await decryptBooksJson(raw, password)), company()); await assert.rejects(() => decryptBooksJson(raw, "wrong"), /Wrong restore password/);
});

test("HTTP LAN without crypto.subtle encrypts and restores interoperably; missing randomness never saves plaintext", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto"), original = globalThis.crypto;
  const native = await encodeBooksBackup(company());
  try {
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: { getRandomValues: original.getRandomValues.bind(original) } });
    assert.deepEqual(JSON.parse(await decryptBooksJson(native)), company());
    const raw = await encodeBooksBackup(company()); assert.equal(backupIsEncrypted(raw), true);
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: original });
    assert.deepEqual(JSON.parse(await decryptBooksJson(raw)), company());
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: {} });
    await assert.rejects(() => encodeBooksBackup(company()));
  } finally { Object.defineProperty(globalThis, "crypto", descriptor); }
});

test("the desktop folder writer preserves encrypted bytes and restores a large backup exactly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-encoded-backup-"));
  try {
    const file = company(); file.tables.customers[0].name = "شركة أموال customer ".repeat(60000);
    const raw = await encodeBooksBackup(file), saved = writeBackupFile(dir, "company.sjmr.bak", raw);
    assert.equal(saved.ok, true, saved.error);
    assert.equal(fs.readFileSync(saved.path, "utf8"), raw);
    assert.deepEqual(JSON.parse(await decryptBooksJson(fs.readFileSync(saved.path, "utf8"))), file);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("CE Fix 16: with the own backup password a file opens only with it; the password and its key are never readable in the file", async () => {
  const password = "Correct horse رصيد 9", own = await makeOwnBackupKey(password), file = company();
  assert.ok(!own.includes(password)); assert.equal(JSON.parse(own).rounds, OWN_PASSWORD_ROUNDS);
  file.tables.settings[0].backup_own_key = own;
  file.tables.settings[0].backup_encryption_enabled = false; // the own password wins: never saved open
  const raw = await encodeBooksBackup(file), p = JSON.parse(raw);
  assert.equal(p.v, 3); assert.equal(backupIsEncrypted(raw), true); assert.equal(backupRequiresPassword(raw), true);
  for (const secret of [password, JSON.parse(own).key, "Private company"]) assert.ok(!raw.includes(secret));
  await assert.rejects(() => decryptBooksJson(raw), /Enter its backup password/);
  await assert.rejects(() => decryptBooksJson(raw, "Correct horse رصيد 8"), /Wrong backup password/);
  assert.deepEqual(JSON.parse(await decryptBooksJson(raw, password)), file);
  assert.deepEqual(JSON.parse(await decryptBooksJson(raw, "", file)), file, "the open books open their own backup (year-end check)");
  // made again with Node's own crypto: the file can be opened without this program
  const master = pbkdf2Sync(password, Buffer.from(p.pw.salt, "base64"), p.pw.rounds, 32, "sha256");
  const key = hkdfSync("sha256", master, Buffer.from(p.salt, "base64"), Buffer.from(p.keyId), 32), data = Buffer.from(p.data, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key, Buffer.from(p.iv, "base64"));
  cipher.setAAD(Buffer.from(JSON.stringify([p.v, p.app, p.enc, p.keyId, p.createdAt, p.pw.salt, p.pw.rounds]))); cipher.setAuthTag(data.subarray(-16));
  assert.deepEqual(JSON.parse(Buffer.concat([cipher.update(data.subarray(0, -16)), cipher.final()]).toString()), file);
  // a changed file, too many rounds, or another key id is refused
  for (const change of [(x) => { x.createdAt = "2020"; }, (x) => { x.pw.rounds = 100000; }, (x) => { x.pw.rounds = 9e9; }, (x) => { x.pw = null; }]) {
    const bad = JSON.parse(raw); change(bad); await assert.rejects(() => decryptBooksJson(JSON.stringify(bad), password), /Wrong backup password/);
  }
  const other = JSON.parse(raw); other.keyId = "sjmr-ce-portable-1"; await assert.rejects(() => decryptBooksJson(JSON.stringify(other), password), /Update SJMR/);
  // no built-in crypto (a phone over plain http)
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto"), original = globalThis.crypto;
  try {
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: { getRandomValues: original.getRandomValues.bind(original) } });
    assert.deepEqual(JSON.parse(await decryptBooksJson(raw, password)), file);
    assert.equal(JSON.parse(await encodeBooksBackup(file)).v, 3);
  } finally { Object.defineProperty(globalThis, "crypto", descriptor); }
});

test("CE Fix 16: a short password is refused, a damaged saved key stops the backup, and safety copies keep the open key", async () => {
  await assert.rejects(() => makeOwnBackupKey("short"), /at least 10/); await assert.rejects(() => makeOwnBackupKey("         1 "), /at least 10/);
  const file = company(); file.tables.settings[0].backup_own_key = "{broken";
  await assert.rejects(() => encodeBooksBackup(file), /Set it again/);
  const head = safetyEnvelope().head; assert.equal(head.keyId, "sjmr-ce-portable-1"); assert.equal(head.v, 2);
});
