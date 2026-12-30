// The PostgreSQL package (Owner 2026-11-03, option B): the PostgreSQL files are NOT in the Standard setup. They are one zip that a licence
// with the postgresEngine permission downloads from the licence server (or the customer picks as a file) and the program installs.
// Layout of the zip: pgsql/ (trimmed set + sjmr-pg-manifest.json with the SHA-256 of every file), vc_redist.x64.exe, sjmr-pg-package.json.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as NB from "../desktop/native-binaries.mjs";

export const PACKAGE_INFO_NAME = "sjmr-pg-package.json";

/** Carry the verified package as program data; never copy it over an installed pgsql directory. */
export function bundlePgPackage({ pkg, appSource }) {
  fs.mkdirSync(appSource, { recursive: true });
  const file = path.join(appSource, "postgresql-bundle.zip");
  fs.copyFileSync(pkg.file, file);
  const info = { format: 1, version: pkg.pgVersion, size: fs.statSync(file).size, sha256: NB.sha256File(file) };
  fs.writeFileSync(path.join(appSource, "postgresql-bundle.json"), `${JSON.stringify(info, null, 2)}\n`);
  return info;
}

/** prepared = the result of prepareNativeAddon (pgDir, vcRedist, manifest). Returns { file, pgVersion, fileCount, bytes }. */
export function buildPgPackage({ prepared, outFile, build = "" }) {
  if (!build) build = spawnSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).stdout?.trim() || "";
  const stage = path.dirname(prepared.pgDir);
  const info = {
    format: 1,
    pgVersion: prepared.manifest.version,
    fileCount: prepared.manifest.fileCount,
    bytes: prepared.manifest.bytes,
    build: String(build || ""),
    vcRedist: { file: NB.VC_REDIST_NAME, sha256: NB.sha256File(prepared.vcRedist) },
  };
  fs.writeFileSync(path.join(stage, PACKAGE_INFO_NAME), `${JSON.stringify(info, null, 2)}\n`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.rmSync(outFile, { force: true });
  const r = spawnSync("python3", ["-m", "zipfile", "-c", path.resolve(outFile), "pgsql", NB.VC_REDIST_NAME, PACKAGE_INFO_NAME], { cwd: stage, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`could not write the PostgreSQL package: ${(r.stderr || r.stdout || "").trim()}`);
  return { file: outFile, pgVersion: info.pgVersion, fileCount: info.fileCount, bytes: info.bytes };
}
