// PSQL Phase 6 slice 2: prepares the native PostgreSQL add-on for the installer (only installed when PostgreSQL is chosen).
// Downloads (or takes SJMR_PG_ZIP / SJMR_VC_REDIST) the pinned official files, checks their SHA-256, extracts the trimmed set
// and writes its manifest. Output: <out>/pgsql (trimmed + manifest) and <out>/vc_redist.x64.exe.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as NB from "../desktop/native-binaries.mjs";

async function fetchTo(url, dest) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`download failed ${res.status} ${url}`);
  const tmp = `${dest}.part`;
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  fs.renameSync(tmp, dest);
}

async function pinned(cacheDir, name, url, sha, override) {
  const file = override || path.join(cacheDir, name);
  if (!fs.existsSync(file)) { fs.mkdirSync(cacheDir, { recursive: true }); console.log(`[pack-native] downloading ${url}`); await fetchTo(url, file); }
  const got = NB.sha256File(file);
  if (got !== sha) throw new Error(`${name} SHA-256 ${got} does not match the pinned ${sha}. Refusing to ship it.`);
  return file;
}

export async function prepareNativeAddon({ root, outDir }) {
  const cache = path.join(root, ".cache", "pgsql");
  const zip = await pinned(cache, NB.PG_ZIP_NAME, NB.PG_ZIP_URL, NB.PG_ZIP_SHA256, process.env.SJMR_PG_ZIP);
  const vc = await pinned(cache, NB.VC_REDIST_NAME, NB.VC_REDIST_URL, NB.VC_REDIST_SHA256, process.env.SJMR_VC_REDIST);
  fs.rmSync(outDir, { recursive: true, force: true });
  const stage = path.join(outDir, ".unzip");
  fs.mkdirSync(stage, { recursive: true });
  const r = spawnSync("unzip", ["-q", zip, "pgsql/bin/*", "pgsql/lib/*", "pgsql/share/*", "pgsql/server_license.txt", "pgsql/commandlinetools_3rd_party_licenses.txt", "-d", stage], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("unzip of the PostgreSQL zip failed");
  const pgDir = path.join(outDir, "pgsql");
  fs.renameSync(path.join(stage, "pgsql"), pgDir);
  fs.rmSync(stage, { recursive: true, force: true });
  const m = NB.writeManifest(pgDir);
  const check = NB.verifyPgBinaries(pgDir);
  if (!check.ok) throw new Error(`trimmed PostgreSQL set failed its own check: ${JSON.stringify({ ...check, missing: check.missing.slice(0, 5) })}`);
  fs.copyFileSync(vc, path.join(outDir, NB.VC_REDIST_NAME));
  console.log(`[pack-native] PostgreSQL ${m.version}: ${m.fileCount} files, ${(m.bytes / 1048576).toFixed(1)} MB; vc_redist ${(fs.statSync(vc).size / 1048576).toFixed(1)} MB`);
  // One File line per file (the installer contract: no File /r), under $INSTDIR\pgsql.
  const lines = [];
  const walk = (dir, rel) => {
    const ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    const files = ents.filter((e) => e.isFile());
    if (files.length) {
      lines.push(`  SetOutPath "$INSTDIR\\pgsql${rel ? "\\" + rel.split("/").join("\\") : ""}"`);
      for (const f of files) lines.push(`  File "${path.join(dir, f.name)}"`);
    }
    for (const e of ents) if (e.isDirectory()) walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name);
  };
  walk(pgDir, "");
  const planFile = path.join(outDir, "pg-plan.nsh");
  fs.writeFileSync(planFile, lines.join("\n") + "\n");
  return { pgDir, planFile, vcRedist: path.join(outDir, NB.VC_REDIST_NAME), manifest: { version: m.version, fileCount: m.fileCount, bytes: m.bytes } };
}
