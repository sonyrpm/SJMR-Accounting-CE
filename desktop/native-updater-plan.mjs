// PSQL Phase 6 slice 1: the updater's dry run. Reads every company on this PC and says what the updater WOULD do, without
// changing anything (no descriptor, no database, no folder is written). Slice 3 executes this plan one company at a time.
// Rules (Plan v3 4.2, 9, 10, 13): legacy and "ready" PGlite companies are candidates; native companies are left alone;
// frozen/migrating/reversing/publishing companies are blocked (an earlier move did not finish: recover first); a damaged
// descriptor is blocked (never guessed). Conversion only on the books-host PC, only with enough free disk.
import fs from "node:fs";
import path from "node:path";
import { readDescriptor, UNFINISHED_STATES, migrationLockAlive } from "./storage-descriptor.mjs";

export const MIN_APP_VERSION_NATIVE = "5.0.0";
// Space needed per company: staging database + pg_dump safety copy + the kept PGlite folder; 3x the PGlite folder + 256 MB.
export const SPACE_FACTOR = 3;
export const SPACE_MARGIN = 256 * 1024 * 1024;

function readRegistry(root) {
  const file = path.join(root, "books", "companies.json");
  for (const f of [file, `${file}.bak`]) {
    try { const raw = JSON.parse(fs.readFileSync(f, "utf8")); if (raw && Array.isArray(raw.companies)) return raw; } catch { /* next */ }
  }
  return null;
}

function companyPgdata(root, stored) {
  const rel = String(stored || "");
  if (!rel) return path.join(root, "books", "pgdata");
  return path.isAbsolute(rel) ? rel : path.join(root, rel);
}

export function folderBytes(dir) {
  let n = 0;
  const walk = (d) => {
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (e.isFile()) { try { n += fs.statSync(p).size; } catch { /* gone */ } }
    }
  };
  walk(dir);
  return n;
}

/**
 * @param {string} root data root
 * @param {{ role?: string, freeBytes?: number|null, only?: string[], measure?: boolean }} opts role from install-role (books-host|client),
 *   measure = false skips the size of every company folder (the list on the Companies screen: walking all folders file by file blocked the books server for
 *   seconds to minutes on a real PC and froze every window; the size is measured for the one company that is moved),
 *   freeBytes of the data drive (null = unknown -> blocked), only = company ids chosen by the Administrator (default all).
 */
export function planNativeUpdate(root, { role = "books-host", freeBytes = null, only = null, measure = true } = {}) {
  const out = { ok: true, role, companies: [], convert: [], neededBytes: 0, freeBytes, blockers: [] };
  if (role !== "books-host") {
    out.ok = false;
    out.blockers.push({ code: "NOT_BOOKS_HOST", text: "Only the main PC (the one that keeps the books) gets the new database. Nothing to do here." });
    return out;
  }
  const reg = readRegistry(root);
  const list = reg?.companies?.length ? reg.companies.map((c) => ({ id: String(c.id), name: String(c.name || c.id), pgdata: path.resolve(companyPgdata(root, c.path)) }))
    : fs.existsSync(path.join(root, "books", "pgdata")) ? [{ id: "main", name: "Company", pgdata: path.resolve(path.join(root, "books", "pgdata")) }] : [];
  for (const c of list) {
    const row = { id: c.id, name: c.name, action: "convert", reason: "", bytes: 0 };
    let d;
    try { d = readDescriptor(path.dirname(c.pgdata)); } catch { row.action = "blocked"; row.reason = "storage file damaged"; out.companies.push(row); continue; }
    if (only && !only.includes(c.id)) { row.action = "skip"; row.reason = "not chosen"; }
    else if (d && d.engine === "native") { row.action = "skip"; row.reason = `already in the new database (${d.state})`; row.engine = "native"; row.state = d.state; row.canGoBack = d.state === "native-unwritten" && !d.firstNativeWriteAt; }
    else if (d && d.engine === "pglite" && UNFINISHED_STATES.includes(d.state) && !migrationLockAlive(path.dirname(c.pgdata)) && fs.existsSync(c.pgdata)) {
      row.reason = `an earlier move did not finish (${d.state}); it is undone first`; row.bytes = measure ? folderBytes(c.pgdata) : 0; out.neededBytes += row.bytes * SPACE_FACTOR + SPACE_MARGIN; out.convert.push(c.id);
    }
    else if (d && d.state !== "ready") { row.action = "blocked"; row.reason = `an earlier move did not finish (${d.state}); recover first`; }
    else if (!fs.existsSync(c.pgdata)) { row.action = "blocked"; row.reason = "books folder missing"; }
    else { row.bytes = measure ? folderBytes(c.pgdata) : 0; out.neededBytes += row.bytes * SPACE_FACTOR + SPACE_MARGIN; out.convert.push(c.id); }
    out.companies.push(row);
  }
  if (out.convert.length) {
    if (freeBytes == null) out.blockers.push({ code: "DISK_UNKNOWN", text: "Free disk space could not be read." });
    else if (freeBytes < out.neededBytes) out.blockers.push({ code: "DISK_LOW", text: `Not enough free disk: need ${Math.ceil(out.neededBytes / 1048576)} MB, have ${Math.floor(freeBytes / 1048576)} MB.` });
  }
  if (out.companies.some((r) => r.action === "blocked")) out.blockers.push({ code: "COMPANY_BLOCKED", text: "Some companies cannot be moved now (see the list). The others can." });
  out.ok = !out.blockers.some((b) => b.code !== "COMPANY_BLOCKED");
  return out;
}
