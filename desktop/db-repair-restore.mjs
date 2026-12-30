// Developer: put back one chosen safety copy. The current books are renamed aside, never deleted.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function findListedCopy(copies, name) {
  const wanted = String(name || "");
  if (!wanted || wanted.includes("/") || wanted.includes("\\") || wanted.includes("..")) return null;
  return (copies || []).find((row) => row && row.name === wanted && row.file) || null;
}

function journalPath(live) { return `${live}.restore-journal.json`; }
function syncFolder(folder) {
  let fd;
  try { fd = fs.openSync(folder, "r"); fs.fsyncSync(fd); } catch { /* Windows */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function writeJournal(live, row) {
  const file = journalPath(live), part = `${file}.tmp`;
  const fd = fs.openSync(part, "w", 0o600);
  try { fs.writeSync(fd, JSON.stringify(row)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(part, file); syncFolder(path.dirname(live));
}

/** Finish/undo a validated folder promotion interrupted by a failed rename or process exit. */
export function recoverCopySwap(pgdata) {
  const live = path.resolve(pgdata), file = journalPath(live);
  if (!fs.existsSync(file)) return false;
  const row = JSON.parse(fs.readFileSync(file, "utf8"));
  const base = path.basename(live), parent = path.dirname(live);
  if (row.version !== 1 || typeof row.hadLive !== "boolean" || ![`${base}.before-restore-new`, `${base}.repair-new`].includes(row.tmp) || typeof row.aside !== "string" || path.basename(row.aside) !== row.aside || ![`${base}-before-restore-`, `${base}-damaged-`].some(prefix => row.aside.startsWith(prefix))) throw new Error("The restore recovery record is invalid. Nothing was changed. Contact support.");
  const tmp = path.join(parent, row.tmp), aside = path.join(parent, row.aside);
  if (!fs.existsSync(live)) {
    if (row.hadLive && fs.existsSync(aside)) fs.renameSync(aside, live);
    else if (!row.hadLive && fs.existsSync(tmp)) fs.renameSync(tmp, live);
    else throw new Error(`Restore recovery could not find the previous books. Keep ${file} and contact support.`);
  } else if (fs.existsSync(aside) && fs.existsSync(tmp)) {
    throw new Error(`Restore recovery found more than one possible books folder. Keep ${file} and contact support.`);
  }
  fs.rmSync(file); syncFolder(parent);
  return true;
}

export function promoteCopyFolder({ pgdata, tmp, aside }) {
  const live = path.resolve(pgdata);
  recoverCopySwap(live);
  if (fs.existsSync(aside)) throw new Error("The folder for the kept books already exists. Nothing was changed.");
  writeJournal(live, { version: 1, hadLive: fs.existsSync(live), tmp: path.basename(tmp), aside: path.basename(aside) });
  try {
    if (fs.existsSync(live)) fs.renameSync(live, aside);
    fs.renameSync(tmp, live);
    syncFolder(path.dirname(live));
    fs.rmSync(journalPath(live)); syncFolder(path.dirname(live));
  } catch (error) {
    try { recoverCopySwap(live); }
    catch { throw new Error(`Restore stopped. Recovery is pending; restart SJMR Accounting. Previous books: ${aside}. Replacement: ${tmp}.`); }
    throw error;
  }
}

/** Restores into a side folder first. The live folder is renamed only after that open succeeds. */
export async function swapInCopy({ pgdata, file, restore, now = new Date() }) {
  const live = path.resolve(pgdata);
  recoverCopySwap(live);
  const tmp = `${live}.before-restore-new`;
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    await restore(file, tmp);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    const message = err instanceof Error ? err.message : "The safety copy did not open.";
    return { ok: false, error: `${message} The open books were not changed.` };
  }
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-");
  let aside = `${live}-before-restore-${stamp}`;
  if (fs.existsSync(aside)) aside += `-${crypto.randomBytes(4).toString("hex")}`;
  try { promoteCopyFolder({ pgdata: live, tmp, aside }); }
  catch (err) { return { ok: false, error: `The copy was not put in place. ${err.message}`, aside: fs.existsSync(aside) ? aside : "" }; }
  return { ok: true, aside: fs.existsSync(aside) ? aside : "", name: path.basename(file) };
}
