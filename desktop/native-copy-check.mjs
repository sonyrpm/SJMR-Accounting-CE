// Windows smoke test only (audit item 3): makes ONE safety copy of a PostgreSQL company with the program's own code (pg_dump as the
// app role) and then test-restores it into a scratch database with the program's own maintenance code (administrator role, the
// same steps as the Developer screen "Test this copy"). The scratch database is dropped again. The company is not changed.
//   node native-copy-check.mjs --root <data folder> --install <install folder> --company <id> --company-dir <company folder>
// Prints one JSON line {ok, copy, restore, error}. Exit 0 = the copy was made and restored, 1 = not. Needs administrator rights
// (reads maint.pass). No password is printed.
import fs from "node:fs";
import path from "node:path";
import * as SD from "./storage-descriptor.mjs";
import { readNativeConnection } from "./native-cluster-config.mjs";
import { safetyFolder, readProtection } from "./books-protection.mjs";
import { makeNativeSafetyCopy } from "./native-backup.mjs";
import { performNativeMaintenance, resultFolder } from "./native-maintenance.mjs";

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i]; const v = argv[i + 1];
    if (!/^--(root|install|company|company-dir)$/.test(k || "") || v == null) return { ok: false, bad: `bad argument ${String(k).slice(0, 40)}` };
    o[k === "--company-dir" ? "companyDir" : k.slice(2)] = String(v).replace(/"+$/, "").replace(/[\\/]+$/, "");
  }
  for (const need of ["root", "install", "company", "companyDir"]) if (!o[need]) return { ok: false, bad: `${need} is missing` };
  return { ok: true, ...o };
}

export async function main(argv, deps = {}) {
  const log = deps.log || ((l) => console.log(l));
  const a = parseArgs(argv);
  if (!a.ok) { log(JSON.stringify({ ok: false, error: a.bad })); return 1; }
  const makeCopy = deps.makeCopy || makeNativeSafetyCopy;
  const maintenance = deps.maintenance || performNativeMaintenance;
  try {
    const d = SD.readDescriptor(a.companyDir);
    if (!d || d.engine !== "native") throw new Error("this company is not on PostgreSQL");
    const connection = { ...(deps.connection || readNativeConnection(a.root)), pgBin: path.join(a.install, "pgsql", "bin") };
    const folder = safetyFolder(a.root, readProtection(a.root).config);
    const copy = await makeCopy({ connection, database: d.native.database, folder, companyId: a.company, encrypted: false });
    if (!copy.ok) { log(JSON.stringify({ ok: false, error: `safety copy failed: ${copy.error}` })); return 1; }
    fs.mkdirSync(resultFolder(a.root), { recursive: true });
    const restore = await maintenance({ cmd: "test-copy", root: a.root, companyDir: a.companyDir, companyId: a.company, name: copy.name, installDir: a.install, resultFile: path.join(resultFolder(a.root), "copy-check.json") });
    const ok = restore.ok === true && restore.tables > 0;
    log(JSON.stringify({ ok, copy: { name: copy.name, tables: copy.tables, size: copy.size }, restore: { ok: restore.ok, tables: restore.tables, rows: restore.rows, error: restore.error || "" } }));
    return ok ? 0 : 1;
  } catch (e) {
    log(JSON.stringify({ ok: false, error: String(e && e.message || e).replace(/password\S*/gi, "[hidden]").slice(0, 300) }));
    return 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("native-copy-check.mjs")) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.log(JSON.stringify({ ok: false, error: String(e && e.message).slice(0, 200) })); process.exit(1); });
}
