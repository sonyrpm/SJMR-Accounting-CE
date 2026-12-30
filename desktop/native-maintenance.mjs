// Developer screen only. Test and restore of one PostgreSQL safety copy.
// Creating a database needs the maintenance role, so Windows asks for an administrator and this file's
// elevated step reads maint.pass. The password is never passed on the command line and never written to the result.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { readMaintConnection, companyDirAllowed } from "./native-company-db.mjs";
import { safetyFolder, readProtection } from "./books-protection.mjs";
import { elevatedNodeCommand } from "./elevate.mjs";

const COPY_NAME = /^books-[A-Za-z0-9_-]+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.native\.pgdump$/;

export function validCopyName(name) {
  return COPY_NAME.test(String(name || ""));
}

// Review M6: the elevated process may run as another administrator account, so its own temp folder is not the app's. The result
// goes into a folder under the data root that both sides can name from --root, and nowhere else.
export function resultFolder(root) { return path.join(path.resolve(String(root || ".")), "books", "maint-results"); }
function resultAllowed(file, root) {
  if (!root) return false;
  const rel = path.relative(resultFolder(root), path.resolve(String(file || "")));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function publicResult(row) {
  const out = {
    ok: row?.ok === true,
    tables: Number(row?.tables) || 0,
    rows: Number(row?.rows) || 0,
    name: String(row?.name || ""),
    aside: String(row?.aside || ""),
    note: String(row?.note || ""),
    error: String(row?.error || "").replace(/password=\S+/gi, "password=***").slice(0, 300),
  };
  if (!out.ok && !out.error) out.error = "The safety copy was not opened. Nothing was changed.";
  return out;
}

/** PowerShell line. Paths and the copy name only. No password. */
export function elevatedMaintenanceCommand(installDir, root, companyDir, companyId, name, resultFile, cmd) {
  return elevatedNodeCommand(installDir, cmd, { root, install: installDir, "company-dir": companyDir, company: companyId, name, result: resultFile });
}

function runPs(command) {
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { windowsHide: true, timeout: 900000 },
      (err) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0 }));
  });
}

/** Elevated step. Writes the result file and does not print the password. */
export async function performNativeMaintenance({ cmd, root, companyDir, companyId, name, installDir, resultFile, admin = null, connection = null }) {
  const finish = (row) => {
    const out = publicResult(row.ok === false && row.error ? row : row);
    if (resultAllowed(resultFile, root)) writeResult(resultFile, out);
    return out;
  };
  if (cmd !== "test-copy" && cmd !== "restore-copy") return finish({ ok: false, error: "Unknown action. Nothing was changed." });
  if (!validCopyName(name)) return finish({ ok: false, error: "That safety copy is not in the list. Nothing was changed." });
  if (!companyDirAllowed(root, companyDir)) return finish({ ok: false, error: "The company folder is not inside the books folder. Nothing was changed." });
  if (!resultAllowed(resultFile, root)) return publicResult({ ok: false, error: "The result could not be saved. Nothing was changed." });
  let maint;
  try { maint = admin || readMaintConnection(root); } catch {
    return finish({ ok: false, error: "Windows administrator permission is required. Nothing was changed." });
  }
  const tools = connection || { pgBin: path.join(installDir, "pgsql", "bin") };
  const { listNativeCopies, restoreChosenNativeCopy, testRestoreNativeCopy } = await import("./native-backup.mjs");
  const folder = safetyFolder(root, readProtection(root).config);
  const listed = listNativeCopies(folder, companyId).find((row) => row.name === name);
  if (!listed) return finish({ ok: false, error: "That safety copy is not in the list. Nothing was changed." });
  if (cmd === "test-copy") {
    const tested = await testRestoreNativeCopy({ admin: maint, connection: tools, file: listed.file });
    return finish({
      ...tested,
      name,
      note: tested.ok ? `Shown only. ${tested.tables} tables, ${tested.rows} rows. The open books were not changed.` : "",
      error: tested.ok ? "" : (tested.error || "The safety copy did not open. The open books were not changed."),
    });
  }
  return finish(await restoreChosenNativeCopy({ admin: maint, connection: tools, companyDir, folder, companyId, name }));
}

function writeResult(file, out) {
  const body = JSON.stringify(publicResult(out));
  const part = `${file}.part`;
  fs.writeFileSync(part, body);
  fs.renameSync(part, file);
}

/**
 * Developer screen, Windows main PC. Asks for administrator, then tests or restores one named copy.
 * `run` is the PowerShell launcher (tests pass their own).
 */
export async function requestNativeMaintenance({ cmd, installDir, root, companyDir, companyId, name, platform = process.platform, run = runPs } = {}) {
  if (cmd !== "test-copy" && cmd !== "restore-copy") return publicResult({ ok: false, error: "Unknown action. Nothing was changed." });
  if (!validCopyName(name)) return publicResult({ ok: false, error: "That safety copy is not in the list. Nothing was changed." });
  if (platform !== "win32") return publicResult({ ok: false, error: "A PostgreSQL copy is tested from the Developer screen on the Windows main PC only. Nothing was changed." });
  fs.mkdirSync(resultFolder(root), { recursive: true });
  const dir = fs.mkdtempSync(path.join(resultFolder(root), "run-"));
  const resultFile = path.join(dir, "result.json");
  try {
    const r = await run(elevatedMaintenanceCommand(installDir, root, companyDir, companyId, name, resultFile, cmd));
    if (!fs.existsSync(resultFile)) {
      const denied = r?.code === 1223 || r?.code === 1;
      return publicResult({ ok: false, error: denied ? "Windows administrator permission was not given. Nothing was changed." : "The safety copy was not opened. Nothing was changed." });
    }
    try { return publicResult(JSON.parse(fs.readFileSync(resultFile, "utf8"))); } catch {
      return publicResult({ ok: false, error: "The safety copy was not opened. Nothing was changed." });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
