import { encodeBooksBackup, decryptBooksJson } from "./backup-codec.mjs";
import { assertYearEndBackup } from "./year-end-validate.mjs";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
/** Write outside the posting transaction, flush, read back and verify exact bytes. No client backup claims are accepted. */
export async function persistYearEndBackup(root, companyId, file) {
  if (!/^[a-zA-Z0-9_-]+$/.test(companyId))
    throw new Error("Invalid backup company identity.");
  if (
    !file?.tables ||
    !Array.isArray(file.tables.vouchers) ||
    !Array.isArray(file.tables.year_end_runs)
  )
    throw new Error("Incomplete company backup.");
  assertYearEndBackup(file);
  const dir = path.join(root, "books", "year-end-backups", companyId);
  fs.mkdirSync(dir, { recursive: true });
  const name = `year-end-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.sjmr.json`;
  const target = path.join(dir, name);
  const bytes = Buffer.from(await encodeBooksBackup({ ...file, company_id: companyId }));
  const digest = createHash("sha256").update(bytes).digest("hex");
  const handle = fs.openSync(target, "wx", 0o600);
  try {
    fs.writeFileSync(handle, bytes);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  const saved = fs.readFileSync(target);
  if (createHash("sha256").update(saved).digest("hex") !== digest)
    throw new Error("Backup verification failed. Nothing was closed.");
  const parsed = JSON.parse(await decryptBooksJson(saved.toString("utf8"), "", file));
  for (const table of Object.keys(file.tables))
    if (
      !Array.isArray(parsed.tables[table]) ||
      parsed.tables[table].length !== file.tables[table].length
    )
      throw new Error("Backup is incomplete.");
  return `${companyId}/${name} · SHA256 ${digest}`;
}
