// PSQL Phase 6 slice 2b: the database engine chosen at install time (<install>/database-engine.json, written by the installer).
// "pglite" = Standard (built-in, no server, the default); "native" = PostgreSQL (preview). It only sets the default for NEW
// companies; every existing company keeps its own storage.json. Until the Phase 7 gate shipped builds keep the native flag OFF,
// so new companies stay PGlite even when PostgreSQL was installed (Owner decision 30.1, 2026-10-31).
import fs from "node:fs";
import path from "node:path";
import { nativeFlagOn } from "./storage-descriptor.mjs";
import { REQUIRED_BINARIES } from "./native-binaries.mjs";

export const ENGINE_FILE = "database-engine.json";

// Seen on a real PC: a lone leftover postgres.exe (no initdb, pg_ctl, psql or file list) made the program think PostgreSQL was installed,
// so new companies tried to use it and the Move card was offered. PostgreSQL counts as installed only when the whole program file set is there.
const BIN_BASES = REQUIRED_BINARIES.map((rel) => path.basename(rel).replace(/\.exe$/i, ""));
export function pgFilesState(installDir) {
  const bin = path.join(installDir, "pgsql", "bin");
  const has = (base) => fs.existsSync(path.join(bin, `${base}.exe`)) || fs.existsSync(path.join(bin, base));
  const present = BIN_BASES.filter(has);
  return { complete: present.length === BIN_BASES.length, any: present.length > 0, missing: BIN_BASES.filter((b) => !present.includes(b)) };
}

export function readInstallEngine(installDir) {
  let raw = null;
  try {
    const text = fs.readFileSync(path.join(installDir, ENGINE_FILE), "utf8").replace(/^\uFEFF/, "");
    raw = JSON.parse(text);
  } catch { /* no file = Standard (older installs, client PCs) */ }
  const chosen = raw && raw.defaultEngine === "native" ? "native" : "pglite";
  const files = pgFilesState(installDir);
  // pgInstalled = the whole set; pgPartial = some files of an earlier test or preview are left (never counted as installed; the package install sets them aside)
  return { chosen, preview: chosen === "native", pgInstalled: files.complete, pgPartial: files.any && !files.complete };
}

/**
 * Engine for a company created now. Owner decision 2026-10-31 22:24 GST (overrides 30.1): native when PostgreSQL was chosen at
 * install AND its program files are there. The test flag (SJMR_NATIVE_ENGINE / nativeEngine) alone never makes a new company native.
 */
export function engineForNewCompany(installDir) {
  const e = readInstallEngine(installDir);
  return e.chosen === "native" && e.pgInstalled ? "native" : "pglite";
}

/** Native companies may be opened: the test flag, or PostgreSQL chosen at install with its files present. */
export function nativeEnabled(installDir, config = {}) {
  return nativeFlagOn(config) || engineForNewCompany(installDir) === "native";
}
