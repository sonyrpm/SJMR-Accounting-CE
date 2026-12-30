/**
 * Delete a company with all its data (Fix 131). Developer (SuperAdmin) on the main PC only; the route checks that.
 * The open company and the only company are never deleted. The order keeps every step undoable until the registry is written:
 * 1) optional kept copy, 2) rename the books folder, 3) write the registry without the company, 4) remove the renamed folder.
 */
import { forgetProviderKey } from "./einvoice-provider.mjs";
import { forgetGstEinvoice } from "./gst-einvoice.mjs";
import fs from "node:fs";
import path from "node:path";

export const DELETED_FOLDER = "deleted-companies";

const SAFE_KEY = /^[A-Za-z0-9_-]+$/;

function inside(root, target) {
  const base = path.resolve(root) + path.sep;
  return path.resolve(target).startsWith(base);
}

function storedPath(root, stored) {
  const rel = String(stored || "");
  if (!rel) return path.join(root, "books", "pgdata");
  return path.isAbsolute(rel) ? rel : path.join(root, rel);
}

/** The books folder (pgdata) of a company and the folder that holds it (books/companies/<id> for companies made on the Companies screen). */
export function companyFolders(root, row) {
  const pgdata = storedPath(root, row?.path);
  const parent = path.dirname(pgdata);
  const own = path.basename(pgdata) === "pgdata" && path.basename(path.dirname(parent)) === "companies" && path.basename(parent) === String(row?.id || "");
  return { pgdata, folder: own ? parent : pgdata };
}

/** Throws a plain sentence when this company must not be deleted now. */
export function refuseCompanyDelete({ reg, id, pending }) {
  const rows = reg?.companies || [];
  const row = rows.find((item) => String(item.id) === String(id));
  if (!row) throw new Error("Unknown company");
  if (pending) throw new Error("A new company is being set up. Finish or cancel it first.");
  if (String(reg.active) === String(id)) throw new Error("This company is open. Open another company first, then delete it.");
  if (rows.length <= 1) throw new Error("The only company cannot be deleted.");
  return row;
}

function logLine(root, row) {
  try {
    const file = path.join(root, "books", "company-delete.log");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  } catch {
    /* the log is a convenience; the deletion itself is already recorded in the registry */
  }
}

function dirSize(dir) {
  let total = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      const st = fs.lstatSync(file);
      total += st.isDirectory() ? dirSize(file) : st.size;
    }
  } catch {
    /* unreadable part */
  }
  return total;
}

/**
 * @param {{root:string, reg:{active:string,companies:any[]}, id:string, keepCopy:boolean, actor:string, safetyDir:string,
 *   writeRegistry:(reg:any)=>void, forgetMarker:(pgdata:string)=>void, listCopies:(folder:string, id:string)=>{file:string}[], pending?:boolean}} input
 */
export function deleteCompanyData(input) {
  const { root, reg, id, keepCopy, actor, safetyDir, writeRegistry, forgetMarker, listCopies } = input;
  const row = refuseCompanyDelete({ reg, id, pending: input.pending });
  const { pgdata, folder } = companyFolders(root, row);
  if (!inside(root, folder) || path.resolve(folder) === path.resolve(root, "books") || path.resolve(folder) === path.resolve(root)) {
    throw new Error("This company's books are not inside the program's data folder. Nothing was deleted.");
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let keptAs = "";
  if (keepCopy && fs.existsSync(folder)) {
    const key = `${String(id).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60)}-${stamp}`;
    const dest = path.join(root, DELETED_FOLDER, key);
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(folder, path.join(dest, "books"), { recursive: true });
    const yearEnd = path.join(root, "books", "year-end-backups", String(id));
    if (fs.existsSync(yearEnd)) fs.cpSync(yearEnd, path.join(dest, "year-end-backups"), { recursive: true });
    fs.writeFileSync(
      path.join(dest, "info.json"),
      JSON.stringify({ id: String(id), name: String(row.name || ""), country: String(row.country || ""), path: String(row.path || ""), deletedAt: new Date().toISOString(), by: String(actor || "") }, null, 2),
    );
    keptAs = key;
  }
  // The books folder is renamed first: if Windows still holds a file, nothing else has changed yet.
  const doomed = `${folder}.deleting-${stamp}`;
  if (fs.existsSync(folder)) fs.renameSync(folder, doomed);
  try {
    writeRegistry({ ...reg, companies: reg.companies.filter((item) => String(item.id) !== String(id)) });
  } catch (err) {
    try {
      if (fs.existsSync(doomed)) fs.renameSync(doomed, folder);
    } catch {
      /* the folder stays under its new name */
    }
    if (keptAs) {
      try {
        fs.rmSync(path.join(root, DELETED_FOLDER, keptAs), { recursive: true, force: true });
      } catch {
        /* a leftover kept copy is harmless */
      }
    }
    throw err;
  }
  let warning = "";
  try {
    fs.rmSync(doomed, { recursive: true, force: true });
  } catch {
    warning = "The company was removed from the list, but some of its files could not be deleted yet. They are in a folder whose name ends with .deleting.";
  }
  try {
    forgetMarker(pgdata);
  } catch {
    /* the marker is only a guard */
  }
  // Everything that still holds this company's data: safety copies and year-end backups.
  for (const copy of listCopies(safetyDir, id)) {
    try {
      fs.rmSync(copy.file, { force: true });
    } catch {
      /* removed later by the next prune */
    }
  }
  try {
    fs.rmSync(path.join(root, "books", "year-end-backups", String(id)), { recursive: true, force: true });
  } catch {
    /* none */
  }
  forgetGstEinvoice(root, id); // Fix 362
  forgetProviderKey(root, id); // Fix 271: the e-invoicing provider key of this company goes with it
  logLine(root, { at: new Date().toISOString(), action: "DELETE_COMPANY", id: String(id), name: String(row.name || ""), country: String(row.country || ""), by: String(actor || ""), keptCopy: keptAs });
  return { keptAs, warning, row };
}

/** Kept copies of deleted companies, newest first. */
export function listDeletedCompanies(root) {
  const dir = path.join(root, DELETED_FOLDER);
  const out = [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const key of names) {
    if (!SAFE_KEY.test(key)) continue;
    try {
      const info = JSON.parse(fs.readFileSync(path.join(dir, key, "info.json"), "utf8"));
      out.push({ key, name: String(info.name || ""), country: String(info.country || ""), deletedAt: String(info.deletedAt || ""), by: String(info.by || ""), size: dirSize(path.join(dir, key)) });
    } catch {
      /* a folder without info.json is not ours */
    }
  }
  out.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));
  return out;
}

/** Removes one kept copy for good. Only a folder this module wrote (has info.json) is removed. */
export function purgeDeletedCompany(root, key, actor = "") {
  const clean = String(key || "");
  if (!SAFE_KEY.test(clean)) throw new Error("Unknown copy");
  const dir = path.join(root, DELETED_FOLDER, clean);
  if (!fs.existsSync(path.join(dir, "info.json"))) throw new Error("Unknown copy");
  fs.rmSync(dir, { recursive: true, force: true });
  logLine(root, { at: new Date().toISOString(), action: "PURGE_DELETED_COPY", key: clean, by: String(actor || "") });
  return true;
}
