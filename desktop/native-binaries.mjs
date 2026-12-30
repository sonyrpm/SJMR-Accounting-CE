// PSQL Phase 6 slice 2 (Plan v3 12): the bundled native PostgreSQL binaries. Official EDB Windows x64 zip only, pinned by
// SHA-256; the installer ships a trimmed set (bin, lib, share + server/command-line licences: no pgAdmin, docs, headers or
// StackBuilder) with a manifest of every file's SHA-256, checked by the pack and before use.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const PG_VERSION = "18.7-1";
export const PG_ZIP_NAME = "postgresql-18.7-1-windows-x64-binaries.zip";
export const PG_ZIP_URL = `https://get.enterprisedb.com/postgresql/${PG_ZIP_NAME}`;
export const PG_ZIP_SHA256 = "ead0bbc27fb678fa24dcf86b738981323042abd073c744103bf7f3aed23f9a33";
// Microsoft Visual C++ 2015-2022 x64 redistributable (PostgreSQL zip needs it). aka.ms always serves the newest build: when
// Microsoft replaces it, the pack stops and this pin must be updated on purpose (with the new size and hash recorded).
export const VC_REDIST_NAME = "vc_redist.x64.exe";
export const VC_REDIST_URL = "https://aka.ms/vs/17/release/vc_redist.x64.exe";
export const VC_REDIST_SHA256 = "cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b";
export const MANIFEST_FILE = "sjmr-pg-manifest.json";
export const REQUIRED_BINARIES = ["bin/postgres.exe", "bin/initdb.exe", "bin/pg_ctl.exe", "bin/pg_dump.exe", "bin/pg_restore.exe", "bin/pg_controldata.exe", "bin/pg_amcheck.exe", "bin/psql.exe"];

/** Is this zip entry (path inside the zip, e.g. "pgsql/bin/postgres.exe") part of the trimmed set? Returns the path under pgsql/ or null. */
export function trimmedPath(entry) {
  const p = String(entry).replace(/\\/g, "/");
  if (!p.startsWith("pgsql/") || p.endsWith("/")) return null;
  const rel = p.slice(6);
  if (rel.includes("..")) return null;
  if (/^(bin|lib|share)\//.test(rel)) return rel;
  if (rel === "server_license.txt" || rel === "commandlinetools_3rd_party_licenses.txt") return rel;
  return null;
}

export function sha256File(file) {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try { const buf = Buffer.alloc(1 << 20); let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest("hex");
}

function listFiles(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(p, base, out);
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join("/"));
  }
  return out.sort();
}

/** Writes <pgDir>/sjmr-pg-manifest.json with the SHA-256 and size of every file. */
export function writeManifest(pgDir, { sourceSha256 = PG_ZIP_SHA256, version = PG_VERSION } = {}) {
  const files = {};
  let bytes = 0;
  for (const rel of listFiles(pgDir)) {
    if (rel === MANIFEST_FILE) continue;
    const size = fs.statSync(path.join(pgDir, rel)).size;
    bytes += size;
    files[rel] = { sha256: sha256File(path.join(pgDir, rel)), size };
  }
  const m = { schema: 1, product: "PostgreSQL", version, source: PG_ZIP_NAME, sourceSha256, fileCount: Object.keys(files).length, bytes, files };
  fs.writeFileSync(path.join(pgDir, MANIFEST_FILE), JSON.stringify(m, null, 1));
  return m;
}

/** Checks the installed set against its manifest. { ok, missing[], changed[], extra[], error? } — never repairs anything. */
export function verifyPgBinaries(pgDir, { full = true } = {}) {
  let m;
  try { m = JSON.parse(fs.readFileSync(path.join(pgDir, MANIFEST_FILE), "utf8")); } catch { return { ok: false, error: "The PostgreSQL file list is missing or damaged.", missing: [], changed: [], extra: [] }; }
  const missing = [], changed = [];
  for (const [rel, info] of Object.entries(m.files || {})) {
    const f = path.join(pgDir, ...rel.split("/"));
    if (!fs.existsSync(f)) { missing.push(rel); continue; }
    if (fs.statSync(f).size !== info.size || (full && sha256File(f) !== info.sha256)) changed.push(rel);
  }
  const extra = listFiles(pgDir).filter((rel) => rel !== MANIFEST_FILE && !(rel in (m.files || {})) && /\.(exe|dll)$/i.test(rel));
  const lacking = REQUIRED_BINARIES.filter((rel) => !(rel in (m.files || {})));
  const ok = !missing.length && !changed.length && !extra.length && !lacking.length;
  return { ok, version: m.version, fileCount: m.fileCount, missing, changed, extra, lacking, ...(ok ? {} : { error: "The PostgreSQL program files differ from the installed list. Reinstall SJMR Accounting." }) };
}
