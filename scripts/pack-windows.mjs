#!/usr/bin/env node
import { shipChequeEngine } from "./cheque-engine-package.mjs";
import { createRequire } from "node:module";
import { listProgramFiles, programLockTargets, pruneChromiumLocales, prunePackedModules, writeInstallPlan } from "./installer-parts.mjs";
import { thirdPartyLicences } from "./third-party-licences.mjs";
import { assertElectronWindowReady, installElectronWindow, runPackagingStages, runtimeSpecifiers, stoppedPackagingError } from "./pack-electron.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, cpSync, copyFileSync, renameSync, rmSync, writeFileSync, statSync, readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { retainGeneratedPackages } from "./retain-release.mjs";
import { installerBuildNumber, installerBuiltLabel, installerStamp } from "./installer-stamp.mjs";

const nodeRequire = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FOLDER = "SJMR-Accounting-Windows";
const DIST_WIN = join(ROOT, "dist-win");
const OUT_DIR = join(DIST_WIN, FOLDER);
const ZIP_NAME = "SJMR-Accounting-Windows.zip";
const ZIP_PATH = join(ROOT, "artifacts", ZIP_NAME);
const PUBLIC_ZIP = join(ROOT, "public", "downloads", ZIP_NAME);
const SETUP_NAME = "SJMR-Accounting-Setup.exe";
const SETUP_PATH = join(ROOT, "artifacts", SETUP_NAME);
const PUBLIC_SETUP = join(ROOT, "public", "downloads", SETUP_NAME);
const MAKENSIS = process.env.MAKENSIS || join(ROOT, ".cache", "nsis", "bookworm", "usr", "bin", "makensis");
const NSISDIR = process.env.NSISDIR || join(ROOT, ".cache", "nsis", "bookworm", "usr", "share", "nsis");
const NODE_VER = process.env.SJMR_WIN_NODE || `v${readFileSync(join(ROOT, ".node-version"), "utf8").trim()}`;
const NODE_ZIP_NAME = `node-${NODE_VER}-win-x64.zip`;
const NODE_URL = `https://nodejs.org/dist/${NODE_VER}/${NODE_ZIP_NAME}`;
const CACHE = join(ROOT, ".cache");
const NODE_ZIP = join(CACHE, NODE_ZIP_NAME);
const ELECTRON_VER = process.env.SJMR_ELECTRON || "v45.8.2";
const ELECTRON_ZIP_NAME = `electron-${ELECTRON_VER}-win32-x64.zip`;
// SHA-256 of the official zip (SHASUMS256.txt of the GitHub release). A version that is not listed here is not checked.
const ELECTRON_SHA256S = {
  "v45.8.2": "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3",
  "v45.6.1": "e7677a96d51a3c6f4eb6b3d9fc68600f50720e31b9d9ce2f5afab1bbe091348d",
  "v45.4.1": "2ba6223afa9121f42831fefe92c434334907540165294fc56697449d12e7cfe9",
  "v45.2.3": "489cd061908e697394b004298bf5ffd345c935d10e8ca197ba819f019ab2dec0",
  "v33.4.0": "a64527daa29014f4541925b4db2b711ef1b16a767c257e621c7850372beb4521",
};
const ELECTRON_SHA256 = ELECTRON_SHA256S[ELECTRON_VER] || "";
const ELECTRON_URLS = [
  `https://github.com/electron/electron/releases/download/${ELECTRON_VER}/${ELECTRON_ZIP_NAME}`,
  `https://mirror.yandex.ru/mirrors/github/electron/electron/${ELECTRON_VER}/${ELECTRON_ZIP_NAME}`,
  `https://registry.npmmirror.com/-/binary/electron/${ELECTRON_VER}/${ELECTRON_ZIP_NAME}`,
];
const ELECTRON_ZIP = join(CACHE, ELECTRON_ZIP_NAME);

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${res.status})`);
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function download(url, dest) {
  const expected = dest.endsWith(ELECTRON_ZIP_NAME) ? ELECTRON_SHA256 : "";
  if (existsSync(dest) && statSync(dest).size > 1_000_000 && (!expected || sha256File(dest) === expected)) {
    console.log("[pack-windows] using cached", dest);
    return;
  }
  mkdirSync(dirname(dest), { recursive: true });
  const urls = Array.isArray(url) ? url : [url];
  let last = new Error(`download failed ${urls[0]}`);
  for (const one of urls) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      console.log("[pack-windows] downloading", one, attempt > 1 ? `(try ${attempt})` : "");
      const partial = `${dest}.partial`;
      try {
        const res = await fetch(one);
        if (!res.ok || !res.body) {
          last = new Error(`download failed ${res.status} ${one}`);
          rmSync(partial, { force: true });
          if (![429, 500, 502, 503, 504].includes(res.status) || attempt === 3) break;
          await new Promise((resolve) => setTimeout(resolve, attempt * 4000));
          continue;
        }
        await pipeline(res.body, createWriteStream(partial));
        if (!existsSync(partial) || statSync(partial).size < 1) {
          rmSync(partial, { force: true });
          last = new Error(`download empty ${one}`);
          break;
        }
        if (expected && sha256File(partial) !== expected) {
          rmSync(partial, { force: true });
          last = new Error(`download checksum mismatch ${one}`);
          break;
        }
        rmSync(dest, { force: true });
        renameSync(partial, dest);
        return;
      } catch (err) {
        rmSync(partial, { force: true });
        last = err instanceof Error ? err : new Error(String(err));
        if (attempt === 3) break;
        await new Promise((resolve) => setTimeout(resolve, attempt * 4000));
      }
    }
  }
  throw last;
}

function unzip(zip, dest) {
  mkdirSync(dest, { recursive: true });
  const py = spawnSync("python3", ["-c", "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", zip, dest], {
    stdio: "inherit",
  });
  if (py.status !== 0) throw new Error("unzip failed");
}

function dirSizeBytes(dir) {
  let total = 0;
  const walk = (p) => {
    for (const ent of readdirSync(p, { withFileTypes: true })) {
      const next = join(p, ent.name);
      if (ent.isDirectory()) walk(next);
      else {
        try {
          total += statSync(next).size;
        } catch {
          /* ignore */
        }
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return total;
}

function nsisFirstHeader(filePath) {
  const st = statSync(filePath);
  const fd = readFileSync(filePath);
  const idx = fd.indexOf(Buffer.from("NullsoftInst"));
  if (idx < 8) return { ok: false, reason: "NSIS signature missing", size: st.size };
  const start = idx - 8;
  const sig = fd.readUInt32LE(start + 4);
  const lengthOfHeader = fd.readUInt32LE(start + 20);
  const lengthFollowing = fd.readUInt32LE(start + 24);
  const expected = start + lengthFollowing;
  if (sig !== 0xdeadbeef) return { ok: false, reason: "NSIS magic missing", size: st.size };
  if (!lengthFollowing || expected !== st.size) {
    return {
      ok: false,
      reason: `truncated NSIS installer (header claims ${expected} bytes, file is ${st.size})`,
      size: st.size,
      expected,
      lengthFollowing,
      lengthOfHeader,
    };
  }
  return { ok: true, size: st.size, expected, lengthFollowing, lengthOfHeader };
}

function clearOldInstallers(dir) {
  if (!dir || !existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (/^SJMR-Accounting-Setup.*\.exe(?:\.partial)?$/i.test(name) || /^SJMR-Accounting-Build-.*\.txt$/i.test(name) || /^SJMR-PostgreSQL-Package-.*\.zip$/i.test(name)) {
      rmSync(join(dir, name), { force: true });
    }
  }
}

function copyRetained(src, dest) {
  try {
    copyFileSync(src, dest);
  } catch (err) {
    const py = spawnSync("python3", ["-c", "import shutil,sys; shutil.copy2(sys.argv[1], sys.argv[2])", src, dest], {
      stdio: "inherit",
    });
    if (py.status !== 0) throw err;
  }
}

/** Fix 367: the description of a build in release.json (and in the "new release" mail) = the commit message's first line when no notes were typed. */
export function commitSubject(cwd = ROOT) {
  try {
    const r = spawnSync("git", ["log", "-1", "--format=%s"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 });
    return r.status === 0 ? String(r.stdout || "").trim().slice(0, 600) : "";
  } catch {
    return "";
  }
}

function compileNsis(appSource, setupOut, nativeAddon = null) {
  if (!existsSync(MAKENSIS)) {
    throw new Error(`makensis not found at ${MAKENSIS}`);
  }
  const assetsDir = join(ROOT, "desktop", "installer");
  run("python3", [join(assetsDir, "make-assets.py")], { cwd: ROOT });
  const headerBmp = join(assetsDir, "header.bmp");
  const wizardBmp = join(assetsDir, "wizard.bmp");
  if (!existsSync(headerBmp) || !existsSync(wizardBmp)) {
    throw new Error("NSIS wizard bitmaps were not built");
  }
  const kb = Math.max(1, Math.round(dirSizeBytes(appSource) / 1024));
  const now = new Date();
  const { buildDate, buildTime } = installerBuildNumber(now);
  const productVersion = `${now.getUTCFullYear()}.${now.getUTCMonth() + 1}.${now.getUTCDate()}.0`;
  const displayVersion = `${now.getUTCFullYear()}.${String(now.getUTCMonth() + 1).padStart(2, "0")}.${String(now.getUTCDate()).padStart(2, "0")}`;
  const nsi = join(assetsDir, "sjmr-installer.nsi");
  const ico = join(ROOT, "desktop", "SJMR.ico");
  mkdirSync(dirname(setupOut), { recursive: true });
  const partial = `${setupOut}.partial`;
  if (existsSync(partial)) rmSync(partial);
  const planFile = join(dirname(setupOut), "install-plan.nsh");
  const plan = writeInstallPlan(appSource, planFile);
  const lockListFile = join(dirname(setupOut), "install-locks.txt");
  const nativeLocks = nativeAddon
    ? programLockTargets(listProgramFiles(nativeAddon.pgDir).map(({ rel }) => `pgsql\\${rel}`))
    : [];
  const replacedOutsidePlan = ["app-window\\electron.exe", "Uninstall.exe", "Install.bat", "Uninstall.bat", "Install-SJMR.ps1"];
  writeFileSync(lockListFile, [...new Set([...plan.lockTargets, ...nativeLocks, ...replacedOutsidePlan])].join("\r\n") + "\r\n");
  console.log("[pack-windows] install plan:", plan.files, "files,", plan.ticks, "progress steps");
  console.log("[pack-windows] makensis", productVersion, `${kb} KB`);
  run(
    MAKENSIS,
    [
      "-V2",
      `-DAPP_SOURCE=${appSource}`,
      `-DOUT_EXE=${partial}`,
      `-DPRODUCT_VERSION=${productVersion}`,
      `-DDISPLAY_VERSION=${displayVersion}`,
      `-DBUILD_DATE=${buildDate}`,
      `-DBUILD_TIME=${buildTime}`,
      `-DBUILD_LABEL=${installerBuiltLabel(now)}`,
      `-DICON_FILE=${ico}`,
      `-DASSETS=${assetsDir}`,
      `-DESTIMATED_SIZE=${kb}`,
      `-DPLAN_FILE=${planFile}`,
      `-DLOCK_LIST_FILE=${lockListFile}`,
      ...(nativeAddon ? [`-DPG_SOURCE=${nativeAddon.pgDir}`, `-DPG_PLAN=${nativeAddon.planFile}`, `-DVC_REDIST=${nativeAddon.vcRedist}`, `-DPG_KB=${Math.round(nativeAddon.manifest.bytes / 1024)}`] : []),
      nsi,
    ],
    { env: { ...process.env, NSISDIR } },
  );
  if (!existsSync(partial) || statSync(partial).size < 10_000_000) {
    throw new Error("SJMR-Accounting-Setup.exe was not built");
  }
  const hdr = nsisFirstHeader(partial);
  if (!hdr.ok) {
    throw new Error(`SJMR-Accounting-Setup.exe failed integrity check: ${hdr.reason}`);
  }
  copyRetained(partial, setupOut);
  rmSync(partial, { force: true });
  rmSync(planFile, { force: true });
  rmSync(lockListFile, { force: true });
  console.log("[pack-windows] NSIS installer complete", `${(hdr.size / (1024 * 1024)).toFixed(1)} MB`);
}


function localSpecifiers(text) {
  const specs = runtimeSpecifiers(text);
  const re = /path\.join\(\s*root\s*,\s*["']([^"']+\.mjs)["']\s*\)/g;
  let match;
  while ((match = re.exec(text))) specs.push(match[1].startsWith(".") ? match[1] : `./${match[1]}`);
  return specs;
}

/** Fail the installer if run.mjs or anything it loads is absent from the pack. */
function assertPackedRuntime(outDir) {
  const pending = [join(outDir, "run.mjs")];
  const seen = new Set();
  const missing = [];
  while (pending.length) {
    const file = pending.pop();
    const key = file.replaceAll("\\", "/");
    if (seen.has(key)) continue;
    seen.add(key);
    if (!existsSync(file)) {
      missing.push(file);
      continue;
    }
    if (!/\.(mjs|cjs|js)$/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const spec of localSpecifiers(text)) {
      let target = join(dirname(file), spec);
      if (!existsSync(target) && existsSync(`${target}.mjs`)) target = `${target}.mjs`;
      const rel = relative(outDir, target);
      if (rel.startsWith("..")) continue;
      pending.push(target);
    }
  }
  for (const name of [
    "run.mjs",
    "books-server.mjs",
    "server-fns-host.mjs",
    "server-fns-manifest.mjs",
    "server-fns/server-fns.mjs",
    "instance-lock.mjs",
    "books-protection.mjs",
    "books-rescue.mjs",
    "schema-heal.mjs",
    "books-flush.mjs",
    "books-worker.mjs",
    "books-engine-client.mjs",
    "books-engine-interface.mjs",
    "books-native-engine.mjs",
    "storage-descriptor.mjs",
    "native-backup.mjs",
    "native-cluster-config.mjs",
    "native-cluster-setup.mjs",
    "db-dev-status.mjs",
    "db-repair-restore.mjs",
    "native-company-db.mjs",
    "native-wait.mjs",
    "native-service-state.mjs",
    "native-service-restart.mjs",
    "elevate.mjs",
    "native-updater-plan.mjs",
    "native-cluster-cli.mjs",
    "native-maintenance.mjs",
    "native-copy-check.mjs",
    "native-add.mjs",
    "native-package-install.mjs",
    "native-binaries.mjs",
    "native-package-update.mjs",
    "native-cli-log.mjs",
    "native-preflight.mjs",
    "pg-package.mjs",
    "pc-check.mjs",
    "install-engine.mjs",
    "engine-limits.mjs",
    "native-test-mode.mjs",
    "books-lock.mjs",
    "db-dev-status.mjs",
    "db-repair-restore.mjs",
    "coh-access.mjs",
    "coh-layout.mjs",
    "cloud-backup.mjs",
    "feedback-send.mjs",
    "pintlint-check.mjs",
    "error-log.mjs",
    "update-client.mjs",
    "branding-store.mjs",
    "superadmin-security-store.mjs",
    "attempt-lock.mjs",
    "feature-schema.mjs",
    "vat-line-switch.mjs",
    "manufacturing-schema.mjs",
    "legacy-names.mjs",
    "save-requests.mjs",
    "cheque-engine.mjs",
    "cheque-core.mjs",
    "cheque-arabic.mjs",
    "year-end-schema.mjs",
    "year-end-backup.mjs",
    "backup-codec.mjs",
    "safety-copy-file.mjs",
    "books-snapshot.mjs",
    "company-delete.mjs",
    "year-end-validate.mjs",
    "licence-modules.mjs",
    "sign-in-memory.mjs",
    "pdf-delivery.mjs",
    "ro-pictures.mjs",
    "data-root.cjs",
  ]) {
    if (!existsSync(join(outDir, name))) missing.push(join(outDir, name));
  }
  const unique = [...new Set(missing)];
  if (unique.length) {
    throw new Error(`Packaged app is missing local runtime files: ${unique.map((file) => relative(outDir, file)).join(", ")}. The installer was not written.`);
  }
  const prove = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { pathToFileURL } from "node:url";
       import { join } from "node:path";
       const app = process.argv[1];
       const names = ["attempt-lock.mjs", "superadmin-security-store.mjs", "branding-store.mjs", "instance-lock.mjs", "books-protection.mjs", "books-rescue.mjs", "schema-heal.mjs", "books-lock.mjs", "cloud-backup.mjs", "feedback-send.mjs", "pintlint-check.mjs", "error-log.mjs", "update-client.mjs", "books-server.mjs", "server-fns-host.mjs"];
       for (const name of names) await import(pathToFileURL(join(app, name)).href);
       const fns = await import(pathToFileURL(join(app, "server-fns", "server-fns.mjs")).href);
       const count = fns.listServerFns().length;
       if (count < 250) throw new Error("the main PC books actions file has only " + count + " actions");`,
      outDir,
    ],
    { encoding: "utf8" },
  );
  if (prove.status !== 0) {
    throw new Error(`Packed desktop modules failed to load: ${(prove.stderr || prove.stdout || "").trim()}. The installer was not written.`);
  }
}

/** Copy the desktop program files that run.mjs and the books server load into the program folder. */
function copyProgramFiles(outDir) {
  for (const name of [
    "START-HERE.txt",
    "run.mjs",
    "books-server.mjs",
    "server-fns-host.mjs",
    "server-fns-manifest.mjs",
    "license-core.mjs",
    "net-cmd.mjs",
    "client-mode.mjs",
    "bill-scanning.mjs",
    "einvoice-provider.mjs",
    "wafeq-inbound-webhook.mjs",
    "gst-einvoice.mjs",
    "books-sync.mjs",
    "dev-remote.mjs",
    "owner-net.mjs",
    "instance-lock.mjs",
    "books-protection.mjs",
    "books-rescue.mjs",
    "schema-heal.mjs",
    "books-flush.mjs",
    "books-worker.mjs",
    "books-engine-client.mjs",
    "books-engine-interface.mjs",
    "books-native-engine.mjs",
    "storage-descriptor.mjs",
    "native-backup.mjs",
    "native-cluster-config.mjs",
    "native-cluster-setup.mjs",
    "db-dev-status.mjs",
    "db-repair-restore.mjs",
    "native-company-db.mjs",
    "native-wait.mjs",
    "native-service-state.mjs",
    "native-service-restart.mjs",
    "elevate.mjs",
    "native-updater-plan.mjs",
    "native-cluster-cli.mjs",
    "native-maintenance.mjs",
    "native-copy-check.mjs",
    "native-add.mjs",
    "native-package-install.mjs",
    "native-binaries.mjs",
    "native-package-update.mjs",
    "native-cli-log.mjs",
    "native-preflight.mjs",
    "pg-package.mjs",
    "pc-check.mjs",
    "install-engine.mjs",
    "engine-limits.mjs",
    "native-test-mode.mjs",
    "books-lock.mjs",
    "db-dev-status.mjs",
    "db-repair-restore.mjs",
    "coh-access.mjs",
    "coh-layout.mjs",
    "Start-SJMR.ps1",
    "Start.bat",
    "Install-Shortcuts.ps1",
    "print-cheque.ps1",
    "print-pages.ps1",
    "print-office.mjs",
    "cloud-backup.mjs",
    "feedback-send.mjs",
    "pintlint-check.mjs",
    "error-log.mjs",
    "update-client.mjs",
    "vpn-proxy.mjs",
    "server-gate.mjs",
    "http-compress.mjs",
    "speed-test.mjs",
    "install-count.mjs",
    "free-register.mjs",
    "sql-guard.mjs",
    "lan-bind.mjs",
    "lane-permissions.mjs",
    "branding-store.mjs",
    "superadmin-security-store.mjs",
    "attempt-lock.mjs",
    "feature-schema.mjs",
    "vat-line-switch.mjs",
    "manufacturing-schema.mjs",
    "legacy-names.mjs",
    "save-requests.mjs",
    "cheque-engine.mjs",
    "cheque-core.mjs",
    "cheque-arabic.mjs",
    "year-end-schema.mjs",
    "year-end-backup.mjs",
    "backup-codec.mjs",
    "safety-copy-file.mjs",
    "books-snapshot.mjs",
    "company-delete.mjs",
    "year-end-validate.mjs",
    "licence-modules.mjs",
    "sign-in-memory.mjs",
    "pdf-delivery.mjs",
    "ro-pictures.mjs",
    "remote-access-manager.mjs",
    "remote-access-validation.mjs",
    "tailscale-access.mjs",
    "install-role.cjs",
    "secure-text.cjs",
    "client-session.cjs",
    "data-root.cjs",
    "pc-check.ps1",
    "README.txt",
    "SJMR.ico",
    "SJMR-icon-256.png",
  ]) {
    copyFileSync(join(ROOT, "desktop", name), join(outDir, name));
  }
  for (const notice of ["LICENSE", "NOTO-OFL.txt", "PRIVACY.md", "SECURITY.md", "TRADEMARK.md", "COPYRIGHT.md", "CLA.md", "THIRD-PARTY-NOTICES.md"]) {
    copyFileSync(join(ROOT, notice), join(outDir, notice));
  }
  writeFileSync(join(outDir, "THIRD-PARTY-LICENSES.txt"), thirdPartyLicences(ROOT).text); // CE Fix 16
  shipChequeEngine(join(ROOT, "desktop", "cheque-engine"), join(outDir, "cheque-engine"));
}

/**
 * Fix 410: Linux-runnable proof of the installer's runtime check. Builds the main PC books actions and copies the program
 * files into a scratch folder inside the repo (so node_modules resolves), then runs the same assertPackedRuntime as the
 * installer build. Run: node scripts/pack-windows.mjs --check-runtime
 */
async function checkRuntimeOnly() {
  const outDir = join(ROOT, "dist-pack-check", FOLDER);
  rmSync(join(ROOT, "dist-pack-check"), { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  try {
    console.log("[pack-windows] --check-runtime: main PC books actions");
    const { buildServerFns } = await import(pathToFileURL(join(ROOT, "scripts", "build-server-fns.mjs")).href);
    await buildServerFns({ outDir: join(outDir, "server-fns") });
    copyProgramFiles(outDir);
    assertPackedRuntime(outDir);
    console.log("[pack-windows] --check-runtime: every local runtime file is packed and the packed modules load");
  } finally {
    rmSync(join(ROOT, "dist-pack-check"), { recursive: true, force: true });
  }
}

async function main() {
  console.log(`[pack-windows] build Node ${process.version}; bundled books-server Node ${NODE_VER}`);
  if (process.env.SJMR_PACK_SKIP_BUILD === "1") console.log("[pack-windows] using the existing build (SJMR_PACK_SKIP_BUILD=1)");
  else {
    console.log("[pack-windows] building current source");
    run("npm", ["run", "build"], { cwd: ROOT });
  }
  const vercel = join(ROOT, ".vercel", "output");
  if (!existsSync(join(vercel, "static")) || !existsSync(join(vercel, "functions", "__server.func", "index.mjs"))) {
    throw new Error("Run npm run build first");
  }

  console.log("[pack-windows] app icon");
  run("python3", [join(ROOT, "scripts", "make-app-icon.py")], { cwd: ROOT });
  const ico = join(ROOT, "desktop", "SJMR.ico");
  if (!existsSync(ico) || statSync(ico).size < 1000) {
    throw new Error("SJMR.ico was not built");
  }

  rmSync(DIST_WIN, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  console.log("[pack-windows] copying app");
  cpSync(join(vercel, "static"), join(OUT_DIR, "static"), { recursive: true });
  cpSync(join(vercel, "functions"), join(OUT_DIR, "functions"), { recursive: true });
  console.log("[pack-windows] main PC books actions");
  const { buildServerFns } = await import(pathToFileURL(join(ROOT, "scripts", "build-server-fns.mjs")).href);
  await buildServerFns({ outDir: join(OUT_DIR, "server-fns") });
  rmSync(join(OUT_DIR, "static", "downloads"), { recursive: true, force: true });
  const builtOn = new Date();
  const displayVersion = `${builtOn.getUTCFullYear()}.${String(builtOn.getUTCMonth() + 1).padStart(2, "0")}.${String(builtOn.getUTCDate()).padStart(2, "0")}`;
  const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout?.trim() || "";
  const built = builtOn.toISOString();
  writeFileSync(
    join(OUT_DIR, "static", "sjmr-desktop.json"),
    JSON.stringify({ installed: true, name: "SJMR Accounting", platform: "windows", lan: true, version: displayVersion, commit, built }, null, 2),
  );
  const assetDir = join(OUT_DIR, "static", "assets");
  let menuPacked = false;
  if (existsSync(assetDir)) {
    for (const name of readdirSync(assetDir)) {
      if (!name.endsWith(".js")) continue;
      const text = readFileSync(join(assetDir, name), "utf8");
      if (text.includes("sjmr-list-menu-v1")) {
        menuPacked = true;
        break;
      }
    }
  }
  if (!menuPacked) {
    throw new Error("Packaged app is missing the list menu. The installer was not written.");
  }
  writeFileSync(
    join(OUT_DIR, "VERSION.txt"),
    `SJMR Accounting Community
Windows 10/11 offline installer
Built: ${new Date().toISOString()}
Books stay on this PC. No internet required after install.
Desktop shortcut is a Windows .lnk with the SJ hex icon (not a VBS file).
Updating: run the newer setup file and choose the same folder. Existing books are kept.

SJMR Accounting Community Edition (GPL-3.0-only). No activation. One main PC and up to 5 office PCs or phones over the LAN.
Not in this edition: built-in VPN, WhatsApp, COH Excel, bill scanning, cloud backup.
`,
  );

  copyProgramFiles(OUT_DIR);
  assertPackedRuntime(OUT_DIR);
  cpSync(join(ROOT, "migrations"), join(OUT_DIR, "migrations"), { recursive: true });
  const pgliteSrc = join(ROOT, "node_modules", "@electric-sql", "pglite");
  const pgliteDest = join(OUT_DIR, "node_modules", "@electric-sql", "pglite");
  mkdirSync(pgliteDest, { recursive: true });
  cpSync(pgliteSrc, pgliteDest, { recursive: true });
  function copyNpmTree(name, seen = new Set()) {
    if (seen.has(name)) return;
    seen.add(name);
    const src = join(ROOT, "node_modules", name);
    if (!existsSync(src)) return;
    const dest = join(OUT_DIR, "node_modules", name);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest, { recursive: true });
    try {
      const pkg = JSON.parse(readFileSync(join(src, "package.json"), "utf8"));
      for (const dep of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) })) {
        copyNpmTree(dep, seen);
      }
    } catch {
      /* ignore */
    }
    walkNestedPackageDeps(dest, seen);
  }
  function walkNestedPackageDeps(pkgDir, seen) {
    const nested = join(pkgDir, "node_modules");
    if (!existsSync(nested)) return;
    for (const ent of readdirSync(nested, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name === ".bin") continue;
      const children = ent.name.startsWith("@")
        ? readdirSync(join(nested, ent.name), { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => `${ent.name}/${e.name}`)
        : [ent.name];
      for (const pkgName of children) {
        const dir = join(nested, ...pkgName.split("/"));
        const pkgFile = join(dir, "package.json");
        if (!existsSync(pkgFile)) continue;
        try {
          const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
          for (const dep of Object.keys(pkg.dependencies || {})) copyNpmTree(dep, seen);
        } catch {
          /* ignore */
        }
        walkNestedPackageDeps(dir, seen);
      }
    }
  }
  copyNpmTree("exceljs");
  copyNpmTree("jszip");
  copyNpmTree("@noble/ciphers");
  copyNpmTree("@noble/hashes");
  copyNpmTree("qrcode");
  // PSQL Phase 6: the native PostgreSQL driver for books-native-engine.mjs / native-backup.mjs (loaded only for native companies).
  copyNpmTree("pg");
  // Community Edition: saxon-js (not open source) and the PINT AE check that needs it are not shipped.
  const excelPacked = join(OUT_DIR, "node_modules", "exceljs", "excel.js");
  if (!existsSync(excelPacked)) {
    throw new Error("exceljs was not copied into the Windows pack (needed for Excel export and import)");
  }
  const excelBeside = join(OUT_DIR, "exceljs");
  rmSync(excelBeside, { recursive: true, force: true });
  cpSync(join(ROOT, "node_modules", "exceljs"), excelBeside, { recursive: true });
  if (!existsSync(join(excelBeside, "excel.js"))) {
    throw new Error("exceljs sidecar copy failed");
  }
  // Fix 91: typings, source maps and docs are never loaded; fewer files = a faster, steadier Setup. The load proof below runs after.
  const trimmed = prunePackedModules([join(OUT_DIR, "node_modules"), excelBeside]);
  console.log("[pack-windows] trimmed packed modules:", trimmed.files, "files,", (trimmed.bytes / (1024 * 1024)).toFixed(1), "MB");
  // PSQL Phase 6: the pg driver must load from the packed folder (books-native-engine.mjs imports it).
  const provePg = spawnSync(process.execPath, ["--input-type=module", "-e", `import { createRequire } from "node:module"; const r = createRequire(process.argv[1] + "/run.mjs"); const pg = r("pg"); if (typeof pg.Client !== "function" || typeof pg.Pool !== "function") throw new Error("pg did not load");`, OUT_DIR], { encoding: "utf8" });
  if (provePg.status !== 0) throw new Error(`PostgreSQL driver failed to load from the packed app folder: ${(provePg.stderr || provePg.stdout || "").trim()}`);
  // The QR code library must load from the packed folder (invoice QR codes).
  const proveWa = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { pathToFileURL } from "node:url";
       import { join } from "node:path";
       const app = process.argv[1];
       const qr = await import(pathToFileURL(join(app, "node_modules", "qrcode", "lib", "index.js")).href);
       if (typeof (qr.toDataURL || qr.default?.toDataURL) !== "function") throw new Error("qrcode did not load");`,
      OUT_DIR,
    ],
    { encoding: "utf8" },
  );
  if (proveWa.status !== 0) {
    throw new Error(`The QR code library failed to load from the packed app folder: ${(proveWa.stderr || proveWa.stdout || "").trim()}`);
  }
  for (const name of ["playwright", "playwright-core"]) {
    const src = join(ROOT, "node_modules", name);
    if (!existsSync(src)) continue;
    cpSync(src, join(OUT_DIR, "node_modules", name), { recursive: true });
  }
  copyFileSync(ico, join(OUT_DIR, "static", "favicon.ico"));
  for (const banned of [".env", "server.js", "backend.zip"]) {
    if (existsSync(join(OUT_DIR, banned))) throw new Error(`Refusing to pack ${banned}`);
  }
  if (existsSync(join(ROOT, "public", "logo.png"))) {
    copyFileSync(join(ROOT, "public", "logo.png"), join(OUT_DIR, "logo.png"));
  }

  const libs = join(OUT_DIR, "functions", "__server.func", "_libs");
  mkdirSync(libs, { recursive: true });
  for (const name of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
    const src = join(ROOT, "node_modules", "@electric-sql", "pglite", "dist", name);
    if (existsSync(src)) copyFileSync(src, join(libs, name));
  }

  await download(NODE_URL, NODE_ZIP);
  const extractTo = join(CACHE, `node-${NODE_VER}-win-x64-extract`);
  rmSync(extractTo, { recursive: true, force: true });
  unzip(NODE_ZIP, extractTo);
  const nodeExe = join(extractTo, `node-${NODE_VER}-win-x64`, "node.exe");
  if (!existsSync(nodeExe)) throw new Error("node.exe missing from Windows Node zip");
  copyFileSync(nodeExe, join(OUT_DIR, "node.exe"));
  copyFileSync(join(extractTo, `node-${NODE_VER}-win-x64`, "LICENSE"), join(OUT_DIR, "LICENSE-Node.txt")); // CE Fix 16
  const nodeSize = statSync(join(OUT_DIR, "node.exe")).size;
  if (nodeSize < 1_000_000) throw new Error(`node.exe looks too small (${nodeSize} bytes)`);

  console.log("[pack-windows] electron window");
  await runPackagingStages({
    prepareElectron: async () => {
      try {
        const packed = await installElectronWindow({
          electronUrl: ELECTRON_URLS,
          electronZip: ELECTRON_ZIP,
          extractDir: join(CACHE, `electron-${ELECTRON_VER}-win32-x64-extract`),
          outDir: OUT_DIR,
          root: ROOT,
          download,
          unzip,
          ico,
          appFiles: [
            ["electron-package.json", "package.json"],
            ["electron-main.cjs", "main.cjs"],
            ["preload.cjs", "preload.cjs"],
            ["window-role.cjs", "window-role.cjs"],
            ["install-role.cjs", "install-role.cjs"],
            ["secure-text.cjs", "secure-text.cjs"],
            ["client-session.cjs", "client-session.cjs"],
            ["client-setup.html", "client-setup.html"],
            ["splash.html", "splash.html"],
            ["print-cheque.ps1", "print-cheque.ps1"],
            ["print-pages.ps1", "print-pages.ps1"],
            ["splash-progress.mjs", "splash-progress.mjs"],
            ["native-service-state.mjs", "native-service-state.mjs"],
            ["elevate.mjs", "elevate.mjs"],
            ["splash.html", "splash.html"],
            ["window-trust.cjs", "window-trust.cjs"],
            ["lane-permissions.mjs", "lane-permissions.mjs"],
            ["attempt-lock.mjs", "attempt-lock.mjs"],
            ["books-protection.mjs", "books-protection.mjs"],
            ["books-rescue.mjs", "books-rescue.mjs"],
            ["schema-heal.mjs", "schema-heal.mjs"],
            ["books-flush.mjs", "books-flush.mjs"],
            ["books-worker.mjs", "books-worker.mjs"],
            ["books-engine-client.mjs", "books-engine-client.mjs"],
            ["books-engine-interface.mjs", "books-engine-interface.mjs"],
            ["books-native-engine.mjs", "books-native-engine.mjs"],
            ["storage-descriptor.mjs", "storage-descriptor.mjs"],
            ["superadmin-security-store.mjs", "superadmin-security-store.mjs"],
            ["pc-check.ps1", "pc-check.ps1"],
            ["pc-check.mjs", "pc-check.mjs"],
            ["license-core.mjs", "license-core.mjs"],
            ["net-cmd.mjs", "net-cmd.mjs"],
            ["client-mode.mjs", "client-mode.mjs"],
            ["bill-scanning.mjs", "bill-scanning.mjs"],
            ["einvoice-provider.mjs", "einvoice-provider.mjs"],
            ["wafeq-inbound-webhook.mjs", "wafeq-inbound-webhook.mjs"],
            ["gst-einvoice.mjs", "gst-einvoice.mjs"],
            ["books-sync.mjs", "books-sync.mjs"],
            ["dev-remote.mjs", "dev-remote.mjs"],
            ["owner-net.mjs", "owner-net.mjs"],
            ["data-root.cjs", "data-root.cjs"],
            ["server-manifest.cjs", "server-manifest.cjs"],
          ],
          beforeSeal: ({ electronDir, appDir }) => {
            assertElectronWindowReady(electronDir);
            const locales = pruneChromiumLocales(join(electronDir, "locales"));
            console.log("[pack-windows] window languages trimmed:", locales.files, "files");
            const { collectServerManifest } = nodeRequire(join(ROOT, "desktop", "server-manifest.cjs"));
            const body = JSON.stringify(collectServerManifest(OUT_DIR));
            writeFileSync(join(OUT_DIR, "server-manifest.json"), body);
            writeFileSync(join(appDir, "server-manifest.json"), body);
          },
        });
        console.log("[pack-windows] sjmracc.exe", (packed.exeBytes / (1024 * 1024)).toFixed(1), "MB");
      } catch (err) {
        throw stoppedPackagingError(err);
      }
    },
    writeZip: async () => {
      mkdirSync(join(ROOT, "artifacts"), { recursive: true });
      mkdirSync(join(ROOT, "public", "downloads"), { recursive: true });
      rmSync(ZIP_PATH, { force: true });
      console.log("[pack-windows] zipping");
      run("python3", ["-m", "zipfile", "-c", ZIP_PATH, FOLDER], { cwd: DIST_WIN });
      copyRetained(ZIP_PATH, PUBLIC_ZIP);
      const st = await readFile(ZIP_PATH);
      console.log(`[pack-windows] wrote ${ZIP_PATH} (${(st.length / (1024 * 1024)).toFixed(1)} MB)`);
    },
    compileInstaller: async () => {
      const built = new Date();
      const zone = process.env.SJMR_BUILD_TZ || "Asia/Dubai";
      const stamp = installerStamp(built, zone);
      const datedName = `SJMR-Accounting-Setup-${stamp}.exe`;
      const builtLabel = installerBuiltLabel(built, zone);
      const info = [
        "SJMR Accounting",
        `Built: ${builtLabel}`,
        `File: ${datedName}`,
        "Windows 10/11 x64 offline installer.",
      ].join("\n") + "\n";
      const roots = [join(ROOT, "artifacts"), join(ROOT, "public", "downloads")];
      for (const dir of roots) clearOldInstallers(dir);
      const datedPath = join(ROOT, "artifacts", datedName);
      const publicDated = join(ROOT, "public", "downloads", datedName);
      try {
        writeFileSync(join(OUT_DIR, "BUILD-INFO.txt"), info);
        // Owner 2026-11-04: one offline setup, licence first in the first-run wizard. Carry the package without starting PostgreSQL.
        // Keep the separate package for existing installations' explicit database updates and the Windows package smoke checks.
        // SJMR_PACK_NATIVE=0 omits it; SJMR_PACK_NATIVE_IN_SETUP=0 explicitly builds the older download-only setup.
        let pgPackage = null;
        const pgPackageName = `SJMR-PostgreSQL-Package-${stamp}.zip`;
        if (process.env.SJMR_PACK_NATIVE !== "0") {
          const { prepareNativeAddon } = await import(pathToFileURL(join(ROOT, "scripts", "pack-native.mjs")).href);
          const prepared = await prepareNativeAddon({ root: ROOT, outDir: join(DIST_WIN, "native-addon") });
          const { buildPgPackage, bundlePgPackage } = await import(pathToFileURL(join(ROOT, "scripts", "pack-pg-package.mjs")).href);
          pgPackage = buildPgPackage({ prepared, outFile: join(ROOT, "artifacts", pgPackageName) });
          if (process.env.SJMR_PACK_NATIVE_IN_SETUP !== "0") bundlePgPackage({ pkg: pgPackage, appSource: OUT_DIR });
          console.log(`[pack-windows] wrote ${pgPackage.file} (PostgreSQL ${pgPackage.pgVersion}, ${pgPackage.fileCount} files)`);
        }
        compileNsis(OUT_DIR, datedPath);
        mkdirSync(dirname(publicDated), { recursive: true });
        copyRetained(datedPath, publicDated);
        writeFileSync(join(ROOT, "artifacts", `SJMR-Accounting-Build-${stamp}.txt`), info);
        writeFileSync(join(ROOT, "public", "downloads", "latest.json"), `${JSON.stringify({ file: datedName, built: builtLabel }, null, 2)}\n`);
        // Fix 168: the record the licence Worker reads to offer this build as an update (uploaded by the installer workflow when asked to publish)
        const { buildReleaseRecord } = await import(pathToFileURL(join(ROOT, "scripts", "release-manifest.mjs")).href);
        const record = await buildReleaseRecord({ setupPath: datedPath, desktopJsonPath: join(OUT_DIR, "static", "sjmr-desktop.json"), notes: process.env.SJMR_RELEASE_NOTES || commitSubject(), postgres: pgPackage ? { packagePath: pgPackage.file, pgVersion: pgPackage.pgVersion, build: "" } : null });
        writeFileSync(join(ROOT, "artifacts", "release.json"), `${JSON.stringify(record, null, 2)}\n`);
        const setupSt = statSync(datedPath);
        console.log(`[pack-windows] wrote ${datedPath} (${(setupSt.size / (1024 * 1024)).toFixed(1)} MB)`);
        const removed = retainGeneratedPackages(
          roots,
          new Set([datedName, pgPackageName, "SJMR-Accounting-source.zip"]),
          { verified: true },
        );
        if (removed.length) console.log("[pack-windows] removed old packages", removed.map((row) => row.path).join(", "));
        if (existsSync(SETUP_PATH) || existsSync(PUBLIC_SETUP)) {
          throw new Error("The undated SJMR-Accounting-Setup.exe was left behind.");
        }
      } catch (err) {
        for (const dir of roots) clearOldInstallers(dir);
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`Installer build failed. No installer file was kept. ${message}`, { cause: err });
      }
    },
  });
}

(process.argv.includes("--check-runtime") ? checkRuntimeOnly() : main()).catch((err) => {
  console.error(err);
  process.exit(1);
});
