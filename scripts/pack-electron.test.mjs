import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { getRawHeader, listPackage } from "@electron/asar";
import { FuseState, FuseV1Options, getCurrentFuseWire } from "@electron/fuses";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";
import {
  assertElectronFuseWire,
  assertElectronWindowReady,
  installElectronWindow,
  runPackagingStages,
  runtimeSpecifiers,
  stoppedPackagingError,
} from "./pack-electron.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function tempPack() {
  return mkdtempSync(join(tmpdir(), "sjmr-pack-"));
}

const FUSE_SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";

function writeStubElectron(exePath) {
  const exe = NtExecutable.createEmpty();
  const wireLen = 8;
  const wire = Buffer.alloc(2 + wireLen);
  wire[0] = 1;
  wire[1] = wireLen;
  wire.fill(FuseState.DISABLE, 2);
  exe.setExtraData(Buffer.concat([Buffer.from(FUSE_SENTINEL), wire]));
  // Like the real Electron exe: version strings that say "Electron" and an icon.
  const res = NtExecutableResource.from(exe);
  const info = Resource.VersionInfo.createEmpty();
  info.setFileVersion(33, 4, 0, 0, 1033);
  info.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: "Electron", FileDescription: "Electron", InternalName: "electron.exe", OriginalFilename: "electron.exe" });
  info.outputToResourceEntries(res.entries);
  const ico = Data.IconFile.from(readFileSync(join(ROOT, "desktop", "SJMR.ico")));
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, ico.icons.slice(0, 1).map((item) => item.data));
  res.outputResource(exe);
  writeFileSync(exePath, Buffer.from(exe.generate()));
}

test("the pack script no longer continues after an Electron failure", () => {
  const pack = readFileSync(join(ROOT, "scripts/pack-windows.mjs"), "utf8");
  assert.doesNotMatch(pack, /electron window skipped/);
  assert.match(pack, /stoppedPackagingError/);
  assert.match(pack, /runPackagingStages/);
  assert.match(pack, /assertElectronWindowReady/);
  assert.match(pack, /assertPackedRuntime\(OUT_DIR\)/);
  assert.match(pack, /\["window-role\.cjs", "window-role\.cjs"\]/);
  assert.deepEqual(runtimeSpecifiers('const { closeDecision } = require("./window-role.cjs");'), ["./window-role.cjs"]);
  assert.match(readFileSync(join(ROOT, "scripts/pack-electron.mjs"), "utf8"), /books-startup\.log/);
  const main = readFileSync(join(ROOT, "desktop/electron-main.cjs"), "utf8");
  assert.match(main, /books-startup\.log/);
  assert.doesNotMatch(main, /stdio:\s*"ignore"/);
});

test("download rejection and extract failure stop before zip or NSIS", async () => {
  const dir = tempPack();
  try {
    let unzipped = false;
    await assert.rejects(
      () =>
        installElectronWindow({
          electronUrl: "https://example.invalid/electron.zip",
          electronZip: join(dir, "electron.zip"),
          extractDir: join(dir, "extract"),
          outDir: join(dir, "out"),
          root: ROOT,
          download: async () => {
            throw new Error("download failed 500 https://example.invalid/electron.zip");
          },
          unzip: () => {
            unzipped = true;
          },
          ico: "",
        }),
      /download failed 500/,
    );
    assert.equal(unzipped, false);

    await assert.rejects(
      () =>
        installElectronWindow({
          electronUrl: "https://example.invalid/electron.zip",
          electronZip: join(dir, "electron.zip"),
          extractDir: join(dir, "extract-2"),
          outDir: join(dir, "out"),
          root: ROOT,
          download: async () => {},
          unzip: () => {
            throw new Error("unzip failed");
          },
          ico: "",
        }),
      /unzip failed/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing Electron executable or application file fails closed", async () => {
  const dir = tempPack();
  try {
    await assert.rejects(
      () =>
        installElectronWindow({
          electronUrl: "https://example.invalid/electron.zip",
          electronZip: join(dir, "electron.zip"),
          extractDir: join(dir, "extract"),
          outDir: join(dir, "out"),
          root: ROOT,
          download: async () => {},
          unzip: (_zip, dest) => {
            mkdirSync(dest, { recursive: true });
          },
          ico: "",
        }),
      /electron\.exe missing after extract/,
    );

    const bare = join(dir, "bare-window");
    mkdirSync(join(bare, "resources", "app"), { recursive: true });
    writeFileSync(join(bare, "electron.exe"), "x");
    await assert.rejects(
      async () => assertElectronWindowReady(bare),
      (err) => err instanceof Error && /Electron application file missing: package\.json/.test(err.message),
    );

    const app = join(bare, "resources", "app");
    writeFileSync(join(app, "package.json"), "{}");
    writeFileSync(join(app, "preload.cjs"), "/* preload */");
    writeFileSync(join(app, "main.cjs"), 'stdio: "ignore"');
    await assert.rejects(
      async () => assertElectronWindowReady(bare),
      (err) => err instanceof Error && /discard books startup errors/.test(err.message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("packaging failure is a nonzero result and does not reach zip or NSIS", () => {
  const script = `
    import { runPackagingStages, stoppedPackagingError } from "./scripts/pack-electron.mjs";
    await runPackagingStages({
      prepareElectron: async () => { throw stoppedPackagingError(new Error("download failed 500")); },
      writeZip: async () => { console.log("ZIP_REACHED"); },
      compileInstaller: async () => { console.log("NSIS_REACHED"); },
    });
  `;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.notEqual(res.status, 0);
  assert.match(`${res.stderr}\n${res.stdout}`, /Installer creation stopped/);
  assert.match(`${res.stderr}\n${res.stdout}`, /earlier successful build/);
  assert.doesNotMatch(`${res.stdout}`, /ZIP_REACHED|NSIS_REACHED/);
});

test("a successful Electron stage can proceed to the packaging boundary", async () => {
  const dir = tempPack();
  const reached = [];
  try {
    await runPackagingStages({
      prepareElectron: async () => {
        const packed = await installElectronWindow({
          electronUrl: "https://example.invalid/electron.zip",
          electronZip: join(dir, "electron.zip"),
          extractDir: join(dir, "extract"),
          outDir: join(dir, "out"),
          root: ROOT,
          download: async () => {},
          unzip: (_zip, dest) => {
            mkdirSync(dest, { recursive: true });
            writeStubElectron(join(dest, "electron.exe"));
          },
          ico: join(ROOT, "desktop", "SJMR.ico"),
        });
        assert.ok(packed.exeBytes > 0);
        reached.push("electron");
      },
      writeZip: async () => {
        reached.push("zip");
      },
      compileInstaller: async () => {
        reached.push("nsis");
      },
    });
    assert.deepEqual(reached, ["electron", "zip", "nsis"]);
    const windowDir = join(dir, "out", "app-window");
    const asarPath = join(windowDir, "resources", "app.asar");
    assert.equal(existsSync(asarPath), true);
    assert.equal(existsSync(join(windowDir, "resources", "app")), false);
    const listed = listPackage(asarPath).map((name) => name.replaceAll("\\", "/"));
    for (const name of ["main.cjs", "preload.cjs", "license-core.mjs", "dev-remote.mjs", "data-root.cjs"]) {
      assert.equal(listed.some((file) => file.endsWith(`/${name}`) || file === name), true, name);
    }
    assert.equal(existsSync(join(windowDir, "electron.exe")), false, "the program window is renamed to sjmracc.exe");
    {
      const branded = NtExecutableResource.from(NtExecutable.from(readFileSync(join(windowDir, "sjmracc.exe")), { ignoreCert: true }));
      const [version] = Resource.VersionInfo.fromEntries(branded.entries);
      const strings = version.getAllLanguagesForStringValues().map((language) => version.getStringValues(language))[0];
      assert.equal(strings.ProductName, "SJMR Accounting");
      assert.equal(strings.FileDescription, "SJMR Accounting");
      assert.equal(strings.OriginalFilename, "sjmracc.exe");
      assert.doesNotMatch(JSON.stringify(strings), /Electron|electron/);
    }
    const wire = await getCurrentFuseWire(join(windowDir, "sjmracc.exe"));
    assert.equal(wire[FuseV1Options.RunAsNode], FuseState.DISABLE);
    assert.equal(wire[FuseV1Options.EnableCookieEncryption], FuseState.ENABLE);
    assert.equal(wire[FuseV1Options.EnableNodeOptionsEnvironmentVariable], FuseState.DISABLE);
    assert.equal(wire[FuseV1Options.EnableNodeCliInspectArguments], FuseState.DISABLE);
    assert.equal(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], FuseState.ENABLE);
    assert.equal(wire[FuseV1Options.OnlyLoadAppFromAsar], FuseState.ENABLE);
    const resource = NtExecutableResource.from(NtExecutable.from(readFileSync(join(windowDir, "sjmracc.exe")), { ignoreCert: true }));
    const integrity = resource.getResourceEntriesAsString("INTEGRITY", "ELECTRONASAR");
    assert.equal(integrity.length, 1);
    const parsed = JSON.parse(integrity[0][1]);
    assert.equal(parsed[0].file, "resources\\app.asar");
    assert.equal(parsed[0].alg, "SHA256");
    assert.equal(resource.entries.some((entry) => entry.type === "Integrity" || entry.id === "ElectronAsar"), false);
    const { headerString } = getRawHeader(asarPath);
    assert.equal(parsed[0].value, createHash("sha256").update(headerString).digest("hex"));
    assert.equal(resource.entries.some((entry) => entry.type === "Integrity" || entry.id === "ElectronAsar"), false);
    assert.equal(resource.getResourceEntriesAsString("Integrity", "ElectronAsar").length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed attempt keeps the earlier installer and does not delete books", async () => {
  const dir = tempPack();
  const previous = join(dir, "SJMR-Accounting-Setup.exe");
  const books = join(dir, "books", "pgdata", "base", "PG_VERSION");
  writeFileSync(previous, "earlier-successful-build");
  mkdirSync(dirname(books), { recursive: true });
  writeFileSync(books, "keep");
  try {
    await assert.rejects(
      () =>
        runPackagingStages({
          prepareElectron: async () => {
            throw stoppedPackagingError(new Error("extract failed"));
          },
          writeZip: async () => {
            rmSync(previous, { force: true });
            rmSync(join(dir, "books"), { recursive: true, force: true });
          },
          compileInstaller: async () => {
            throw new Error("nsis should not run");
          },
        }),
      /Installer creation stopped/,
    );
    assert.equal(readFileSync(previous, "utf8"), "earlier-successful-build");
    assert.equal(readFileSync(books, "utf8"), "keep");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function validMain(extra = "") {
  return `${extra}\nconst startupLog = "books-startup.log";\n`;
}

test("a packaged window missing window-role.cjs fails verification", async () => {
  const dir = tempPack();
  try {
    const bare = join(dir, "window");
    const app = join(bare, "resources", "app");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(bare, "electron.exe"), "x");
    writeFileSync(join(app, "package.json"), "{}");
    writeFileSync(join(app, "preload.cjs"), "/* preload */");
    writeFileSync(join(app, "main.cjs"), validMain('require("./window-role.cjs");'));
    await assert.rejects(
      async () => assertElectronWindowReady(bare),
      (err) => err instanceof Error && /window-role\.cjs/.test(err.message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a packaged window with a missing local require fails verification", async () => {
  const dir = tempPack();
  try {
    const bare = join(dir, "window");
    const app = join(bare, "resources", "app");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(bare, "electron.exe"), "x");
    writeFileSync(join(app, "package.json"), "{}");
    writeFileSync(join(app, "preload.cjs"), "/* preload */");
    writeFileSync(join(app, "window-role.cjs"), "module.exports = { windowRoleFromArgv() { return 'main'; }, closeDecision() { return { prevent: true }; } };");
    writeFileSync(join(app, "main.cjs"), validMain('require("./window-role.cjs");\nrequire("./gone.cjs");'));
    await assert.rejects(
      async () => assertElectronWindowReady(bare),
      (err) => err instanceof Error && /gone\.cjs/.test(err.message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a wrong fuse reading fails the build", () => {
  assert.throws(
    () => assertElectronFuseWire({
      [FuseV1Options.RunAsNode]: FuseState.ENABLE,
      [FuseV1Options.EnableCookieEncryption]: FuseState.ENABLE,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: FuseState.DISABLE,
      [FuseV1Options.EnableNodeCliInspectArguments]: FuseState.DISABLE,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: FuseState.ENABLE,
      [FuseV1Options.OnlyLoadAppFromAsar]: FuseState.ENABLE,
    }),
    /RunAsNode/,
  );
});

test("the program folder is the same from app.asar as from the loose app folder", () => {
  function roots(dirName) {
    const electronRoot = resolve(dirName, "../..");
    const appRoot = resolve(electronRoot, "..");
    return { electronRoot, appRoot };
  }
  const loose = roots("/SJMR Accounting/app-window/resources/app");
  const packed = roots("/SJMR Accounting/app-window/resources/app.asar");
  assert.equal(packed.appRoot, loose.appRoot);
  assert.equal(packed.electronRoot, loose.electronRoot);
  const main = readFileSync(join(ROOT, "desktop/electron-main.cjs"), "utf8");
  assert.match(main, /path\.join\(__dirname, "preload\.cjs"\)/);
  assert.match(main, /path\.join\(__dirname, "client-setup\.html"\)/);
  assert.match(main, /path\.join\(__dirname, "icon\.ico"\)/);
  assert.match(main, /path\.join\(appRoot, "print-cheque\.ps1"\)/);
  assert.doesNotMatch(main, /path\.join\(__dirname, "print-cheque\.ps1"\)/);
});
