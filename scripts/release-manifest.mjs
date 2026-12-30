import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

/** SHA-256 of a file, read in pieces (the installer is over 100 MB). */
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * The release record the licence Worker reads (`release.json` in the R2 bucket, Fix 168): which setup file, its size and SHA-256, and the
 * version / build / build time of the program inside it (from the `static/sjmr-desktop.json` the packer wrote), which the installed
 * program reports about itself, so the Worker can tell whether a PC is behind.
 */
export async function buildReleaseRecord({ setupPath, desktopJsonPath, notes = "", postgres = null }) {
  const desktop = JSON.parse(readFileSync(desktopJsonPath, "utf8"));
  const file = basename(setupPath);
  if (!/^SJMR-Accounting-Setup-[A-Za-z0-9._-]{1,80}\.exe$/.test(file)) throw new Error(`Unexpected setup file name: ${file}`);
  if (!desktop.built || !desktop.commit) throw new Error("sjmr-desktop.json has no build time or commit");
  return {
    version: String(desktop.version || ""),
    build: String(desktop.commit),
    built: String(desktop.built),
    file,
    size: statSync(setupPath).size,
    sha256: await sha256File(setupPath),
    notes: String(notes).slice(0, 600),
    ...(postgres ? { postgres: await buildPostgresBlock({ ...postgres, build: postgres.build || String(desktop.commit) }) } : {}),
  };
}

export const POSTGRES_PACKAGE_RE = /^SJMR-PostgreSQL-Package-[A-Za-z0-9._-]{1,80}\.zip$/;

/**
 * The PostgreSQL package (a separate file, downloaded by licences that have the postgresEngine permission): file name, size, SHA-256,
 * the PostgreSQL version inside it and the build of the program it was made with.
 */
export async function buildPostgresBlock({ packagePath, pgVersion, build }) {
  const file = basename(packagePath);
  if (!POSTGRES_PACKAGE_RE.test(file)) throw new Error(`Unexpected PostgreSQL package name: ${file}`);
  if (!pgVersion) throw new Error("The PostgreSQL package has no version");
  return { file, size: statSync(packagePath).size, sha256: await sha256File(packagePath), version: String(pgVersion), build: String(build || "") };
}

/** R2 replaces one installer key. Its ETag binds release.json to that exact upload while the objects are published. */
export async function buildPublishedReleaseRecord({ setupPath, releasePath, packagePath = "" }) {
  const record = JSON.parse(readFileSync(releasePath, "utf8"));
  if (!/^SJMR-Accounting-Setup-[A-Za-z0-9._-]{1,80}\.exe$/.test(record.file) || basename(setupPath) !== record.file) throw new Error("Unexpected source setup file name");
  if (statSync(setupPath).size !== record.size || await sha256File(setupPath) !== record.sha256) throw new Error("The installer does not match release.json");
  // Wrangler's single-object PUT uses the file MD5 as the R2 ETag; SHA-256 remains the installer integrity check.
  const md5Of = async (file) => {
    const md5 = createHash("md5");
    for await (const chunk of createReadStream(file)) md5.update(chunk);
    return md5.digest("hex");
  };
  const out = { ...record, file: "SjmrAccounting.exe", etag: await md5Of(setupPath) };
  if (record.postgres) {
    if (!packagePath || basename(packagePath) !== record.postgres.file) throw new Error("release.json names a PostgreSQL package that was not given");
    if (statSync(packagePath).size !== record.postgres.size || await sha256File(packagePath) !== record.postgres.sha256) throw new Error("The PostgreSQL package does not match release.json");
    out.postgres = { ...record.postgres, file: "SjmrPostgres.zip", etag: await md5Of(packagePath) };
  }
  return out;
}
