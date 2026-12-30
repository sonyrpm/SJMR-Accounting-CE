import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { createPackage, getRawHeader } from "@electron/asar";
import { FuseState, FuseV1Options, FuseVersion, flipFuses, getCurrentFuseWire } from "@electron/fuses";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

const nodeRequire = createRequire(import.meta.url);

/** The program window's file name. Electron ships it as electron.exe; the installed program is sjmracc.exe (Fix 91). */
export const APP_EXE = "sjmracc.exe";
export const ELECTRON_EXE = "electron.exe";

/**
 * Electron is required. A failure here must stop installer creation.
 * The message keeps the original cause. An installer already on disk is not deleted.
 */
export function stoppedPackagingError(err) {
  const message = err instanceof Error ? err.message : String(err);
  return new Error(
    `Desktop window packaging failed: ${message}. Installer creation stopped. Any installer already present is from an earlier successful build.`,
    { cause: err },
  );
}

/** Local ESM and CommonJS specifiers. Node builtins and package names are ignored. */
export function runtimeSpecifiers(text) {
  const specs = [];
  const patterns = [
    /\bfrom\s+["'](\.[^"']+)["']/g,
    /\bimport\s*\(\s*["'](\.[^"']+)["']/g,
    /\bimport\s+["'](\.[^"']+)["']/g,
    /\brequire\(\s*["'](\.[^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(text))) specs.push(match[1]);
  }
  return specs;
}

function resolveLocal(fromFile, spec) {
  const target = join(dirname(fromFile), spec);
  if (existsSync(target)) return target;
  if (existsSync(`${target}.mjs`)) return `${target}.mjs`;
  if (existsSync(`${target}.cjs`)) return `${target}.cjs`;
  if (existsSync(`${target}.js`)) return `${target}.js`;
  return target;
}

export function assertElectronWindowReady(electronDir, readText = (file) => readFileSync(file, "utf8")) {
  const electronExe = join(electronDir, "electron.exe");
  if (!existsSync(electronExe)) throw new Error("electron.exe missing after extract");
  const appDir = join(electronDir, "resources", "app");
  for (const name of ["package.json", "main.cjs", "preload.cjs"]) {
    const file = join(appDir, name);
    if (!existsSync(file)) throw new Error(`Electron application file missing: ${name}`);
  }
  const packedMain = readText(join(appDir, "main.cjs"));
  if (!packedMain.includes("books-startup.log") || packedMain.includes('stdio: "ignore"')) {
    throw new Error("Electron window would discard books startup errors. The installer was not written.");
  }
  const roleFile = join(appDir, "window-role.cjs");
  if (!existsSync(roleFile)) throw new Error("Electron application file missing: window-role.cjs");
  const pending = ["main.cjs", "preload.cjs", "window-role.cjs"].map((name) => join(appDir, name));
  const seen = new Set();
  const missing = [];
  while (pending.length) {
    const file = pending.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) {
      missing.push(relative(appDir, file));
      continue;
    }
    if (!/\.(mjs|cjs|js)$/.test(file)) continue;
    const text = readText(file);
    for (const spec of runtimeSpecifiers(text)) {
      const target = resolveLocal(file, spec);
      const rel = relative(appDir, target);
      if (!rel || rel.startsWith("..")) continue;
      pending.push(target);
    }
  }
  if (missing.length) {
    throw new Error(`Electron application file missing: ${[...new Set(missing)].join(", ")}`);
  }
  let role;
  try {
    role = nodeRequire(roleFile);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Packaged window-role.cjs failed to load: ${message}`, { cause: err });
  }
  if (typeof role.windowRoleFromArgv !== "function" || typeof role.closeDecision !== "function") {
    throw new Error("Packaged window-role.cjs did not export window identity");
  }
}

const REQUIRED_ELECTRON_FUSES = [
  [FuseV1Options.RunAsNode, FuseState.DISABLE],
  [FuseV1Options.EnableCookieEncryption, FuseState.ENABLE],
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseState.DISABLE],
  [FuseV1Options.EnableNodeCliInspectArguments, FuseState.DISABLE],
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseState.ENABLE],
  [FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE],
];

/** Fail the build when a fuse was not written as required. */
export function assertElectronFuseWire(wire) {
  for (const [fuse, expected] of REQUIRED_ELECTRON_FUSES) {
    if (!wire || wire[fuse] !== expected) {
      throw new Error(`Electron fuse ${FuseV1Options[fuse]} is wrong. The installer was not written.`);
    }
  }
}

function asarHeaderHash(asarPath) {
  const { headerString } = getRawHeader(asarPath);
  return createHash("sha256").update(headerString).digest("hex");
}

/** Windows ElectronAsar resource: hash of the asar header, not encryption. */
export function embedElectronAsarIntegrity(exePath, asarPath) {
  const hash = asarHeaderHash(asarPath);
  const payload = Buffer.from(JSON.stringify([
    { file: "resources\\app.asar", alg: "SHA256", value: hash },
  ]), "utf8");
  const exe = NtExecutable.from(readFileSync(exePath), { ignoreCert: true });
  const res = NtExecutableResource.from(exe);
  let lang = 1033;
  let codepage = 1200;
  const versionInfo = Resource.VersionInfo.fromEntries(res.entries);
  if (versionInfo.length === 1) {
    const languageInfo = versionInfo[0].getAllLanguagesForStringValues();
    if (languageInfo.length >= 1) {
      lang = languageInfo[0].lang;
      codepage = languageInfo[0].codepage;
    }
  }
  res.entries.push({
    // Upper case: Windows FindResource looks up string names in upper case (same as electron-builder).
    type: "INTEGRITY",
    id: "ELECTRONASAR",
    bin: payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
    lang,
    codepage,
  });
  res.outputResource(exe);
  writeFileSync(exePath, Buffer.from(exe.generate()));
  return hash;
}

/**
 * Windows shows the name, description and icon stored inside the exe (Task Manager, taskbar, Apps list, firewall prompts).
 * Replaces the Electron strings and icon with SJMR's. The version numbers stay Electron's own.
 */
export function brandElectronExe(exePath, { icoPath, name = "SJMR Accounting", company = "sonyrpm", exeName = APP_EXE } = {}) {
  const exe = NtExecutable.from(readFileSync(exePath), { ignoreCert: true });
  const res = NtExecutableResource.from(exe);
  const infos = Resource.VersionInfo.fromEntries(res.entries);
  if (infos.length !== 1) throw new Error("The program window has no version information to rename");
  const info = infos[0];
  const languages = info.getAllLanguagesForStringValues();
  const language = languages[0] || { lang: 1033, codepage: 1200 };
  info.setStringValues(language, {
    CompanyName: company,
    FileDescription: name,
    InternalName: exeName,
    LegalCopyright: `Copyright (C) 2026 ${company}, GPL-3.0-only`,
    OriginalFilename: exeName,
    ProductName: name,
  });
  info.outputToResourceEntries(res.entries);
  if (icoPath && existsSync(icoPath)) {
    const groups = Resource.IconGroupEntry.fromEntries(res.entries);
    if (!groups.length) throw new Error("The program window has no icon to replace");
    const file = Data.IconFile.from(readFileSync(icoPath));
    for (const group of groups) {
      Resource.IconGroupEntry.replaceIconsForResource(res.entries, group.id, group.lang, file.icons.map((item) => item.data));
    }
  }
  res.outputResource(exe);
  writeFileSync(exePath, Buffer.from(exe.generate()));
}

/**
 * Pack resources/app into app.asar, embed the Windows integrity resource, and flip fuses.
 * Reads the fuses back and throws if any required value is wrong.
 */
export async function sealElectronWindow(electronDir, { icoPath } = {}) {
  const appDir = join(electronDir, "resources", "app");
  const asarPath = join(electronDir, "resources", "app.asar");
  const exePath = join(electronDir, ELECTRON_EXE);
  if (!existsSync(appDir)) throw new Error("Electron application folder missing before asar pack");
  if (!existsSync(exePath)) throw new Error("electron.exe missing after extract");
  await createPackage(appDir, asarPath);
  rmSync(appDir, { recursive: true, force: true });
  brandElectronExe(exePath, { icoPath });
  embedElectronAsarIntegrity(exePath, asarPath);
  await flipFuses(exePath, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  assertElectronFuseWire(await getCurrentFuseWire(exePath));
  // The window starts as sjmracc.exe. Fuses and the asar integrity resource live inside the file, so they travel with the rename.
  const appExe = join(electronDir, APP_EXE);
  rmSync(appExe, { force: true });
  renameSync(exePath, appExe);
  assertElectronFuseWire(await getCurrentFuseWire(appExe));
  return { asarPath, exePath: appExe };
}

/**
 * Download, extract and copy the desktop window into outDir/app-window.
 * Throws on download, extract, copy or validation failure. Does not write a ZIP or installer.
 */
export async function installElectronWindow({
  electronUrl,
  electronZip,
  extractDir,
  outDir,
  root,
  download,
  unzip,
  ico,
  beforeSeal,
  appFiles = [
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
    ["db-dev-status.mjs", "db-dev-status.mjs"],
    ["db-repair-restore.mjs", "db-repair-restore.mjs"],
    ["books-flush.mjs", "books-flush.mjs"],
    ["books-worker.mjs", "books-worker.mjs"],
    ["books-engine-client.mjs", "books-engine-client.mjs"],
    ["books-engine-interface.mjs", "books-engine-interface.mjs"],
    ["books-native-engine.mjs", "books-native-engine.mjs"],
    ["storage-descriptor.mjs", "storage-descriptor.mjs"],
    ["native-backup.mjs", "native-backup.mjs"],
    ["native-cluster-config.mjs", "native-cluster-config.mjs"],
    ["native-cluster-setup.mjs", "native-cluster-setup.mjs"],
    ["db-dev-status.mjs", "db-dev-status.mjs"],
    ["db-repair-restore.mjs", "db-repair-restore.mjs"],
    ["native-company-db.mjs", "native-company-db.mjs"],
    ["native-wait.mjs", "native-wait.mjs"],
    ["native-service-state.mjs", "native-service-state.mjs"],
    ["native-service-restart.mjs", "native-service-restart.mjs"],
    ["elevate.mjs", "elevate.mjs"],
    ["native-updater-plan.mjs", "native-updater-plan.mjs"],
    ["native-cluster-cli.mjs", "native-cluster-cli.mjs"],
    ["native-maintenance.mjs", "native-maintenance.mjs"],
    ["native-copy-check.mjs", "native-copy-check.mjs"],
    ["native-add.mjs", "native-add.mjs"],
    ["native-package-install.mjs", "native-package-install.mjs"],
    ["native-package-update.mjs", "native-package-update.mjs"],
    ["native-cli-log.mjs", "native-cli-log.mjs"],
    ["native-preflight.mjs", "native-preflight.mjs"],
    ["native-binaries.mjs", "native-binaries.mjs"],
    ["pg-package.mjs", "pg-package.mjs"],
    ["install-engine.mjs", "install-engine.mjs"],
    ["engine-limits.mjs", "engine-limits.mjs"],
    ["native-test-mode.mjs", "native-test-mode.mjs"],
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
}) {
  await download(electronUrl, electronZip);
  rmSync(extractDir, { recursive: true, force: true });
  unzip(electronZip, extractDir);
  const electronDir = join(outDir, "app-window");
  rmSync(electronDir, { recursive: true, force: true });
  cpSync(extractDir, electronDir, { recursive: true });
  const appDir = join(electronDir, "resources", "app");
  mkdirSync(appDir, { recursive: true });
  for (const [from, to] of appFiles) {
    copyFileSync(join(root, "desktop", from), join(appDir, to));
  }
  if (ico && existsSync(ico)) copyFileSync(ico, join(appDir, "icon.ico"));
  assertElectronWindowReady(electronDir);
  if (typeof beforeSeal === "function") await beforeSeal({ electronDir, appDir });
  await sealElectronWindow(electronDir, { icoPath: ico });
  return { electronDir, exeBytes: statSync(join(electronDir, APP_EXE)).size };
}

/** Zip and the installer run only after the desktop window stage resolves. */
export async function runPackagingStages({ prepareElectron, writeZip, compileInstaller }) {
  await prepareElectron();
  await writeZip();
  await compileInstaller();
}
