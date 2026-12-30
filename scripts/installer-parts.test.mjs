import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FILE_COST_BYTES, buildInstallPlan, listProgramFiles, nsisQuote, pruneChromiumLocales, prunePackedModules } from "./installer-parts.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function tree(files) {
  const dir = mkdtempSync(join(tmpdir(), "sjmr-plan-"));
  for (const [rel, size] of Object.entries(files)) {
    const full = join(dir, ...rel.split("/"));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, Buffer.alloc(size, 1));
  }
  return dir;
}

describe("installer plan (Fix 91)", () => {
  it("lists lock checks only for packaged binaries", () => {
    const dir = tree({
      "app-window/sjmracc.exe": 1, "addon/module.node": 1, "winnet/wintun.dll": 1,
      "app-window/resources/app.asar": 1, "books/old.exe": 1,
    });
    try {
      const plan = buildInstallPlan(dir);
      assert.deepEqual(plan.lockTargets, ["addon\\module.node", "app-window\\sjmracc.exe", "winnet\\wintun.dll"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("lists every program file once and never books or the retired installers", () => {
    const dir = tree({ "run.mjs": 10, "books/pgdata/x": 10, "Install.bat": 5, "Install-SJMR.ps1": 5, "app-window/sjmracc.exe": 20, "node_modules/a/index.js": 3 });
    try {
      const rels = listProgramFiles(dir).map((f) => f.rel);
      assert.deepEqual(rels.sort(), ["app-window\\sjmracc.exe", "node_modules\\a\\index.js", "run.mjs"].sort());
      const plan = buildInstallPlan(dir);
      assert.equal(plan.files, 3);
      assert.doesNotMatch(plan.text, /books|Install\.bat/);
      assert.match(plan.text, /File "\$\{APP_SOURCE\}\\app-window\\sjmracc\.exe"/);
      assert.match(plan.text, /SetOutPath "\$INSTDIR\\app-window"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("moves the bar by work done (bytes + a cost per file), steadily to 1000", () => {
    const files = { "big.bin": 4_000_000 };
    for (let i = 0; i < 300; i++) files[`small/f${String(i).padStart(3, "0")}.js`] = 10;
    const dir = tree(files);
    try {
      const plan = buildInstallPlan(dir);
      assert.equal(plan.totalWork, 4_000_000 + 300 * 10 + 301 * FILE_COST_BYTES);
      const steps = [...plan.text.matchAll(/!insertmacro Progress (\d+)/g)].map((m) => Number(m[1]));
      assert.ok(steps.length > 50, "many small files must still move the bar");
      assert.deepEqual([...steps].sort((a, b) => a - b), steps, "never goes back");
      assert.equal(steps.at(-1), 1000);
      // the 300 small files are 300 x cost of 4.4 MB work: about 76% of the bar, not 0%
      const afterBig = plan.text.indexOf('File "${APP_SOURCE}\\big.bin"');
      const next = /!insertmacro Progress (\d+)/.exec(plan.text.slice(afterBig));
      assert.ok(Number(next[1]) < 250, `big file alone should be a small share, got ${next[1]}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes $ safely and refuses names it cannot write", () => {
    assert.equal(nsisQuote("a$b"), "a$$b");
    assert.throws(() => nsisQuote('a"b'));
  });

  it("trims typings, maps and docs but keeps code, package.json and licences", () => {
    const dir = tree({
      "m/index.js": 1, "m/index.d.ts": 1, "m/index.js.map": 1, "m/README.md": 1, "m/CHANGELOG.md": 1, "m/package.json": 1, "m/LICENSE": 1, "m/LICENSE.md": 1,
      "m/lib/a.cjs": 1, "m/lib/a.wasm": 1, "m/@types/x/index.d.ts": 1, "m/docs/a.html": 1, "m/test/t.js": 1, "m/.github/ci.yml": 1,
    });
    try {
      const out = prunePackedModules([dir]);
      assert.ok(out.files >= 7);
      for (const keep of ["m/index.js", "m/package.json", "m/LICENSE", "m/LICENSE.md", "m/lib/a.cjs", "m/lib/a.wasm", "m/test/t.js"]) assert.ok(existsSync(join(dir, keep)), keep);
      for (const gone of ["m/index.d.ts", "m/index.js.map", "m/README.md", "m/CHANGELOG.md", "m/@types", "m/docs", "m/.github"]) assert.equal(existsSync(join(dir, gone)), false, gone);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never removes program code named like a text file (Fix 105: Baileys lib/Utils/history.js)", () => {
    const dir = tree({
      "m/lib/history.js": 5, "m/lib/authors.mjs": 5, "m/lib/changelog.cjs": 5, "m/lib/contributors.json": 5,
      "m/history": 1, "m/HISTORY.txt": 1, "m/AUTHORS": 1, "m/CHANGELOG": 1, "m/Makefile": 1,
    });
    try {
      prunePackedModules([dir]);
      for (const keep of ["m/lib/history.js", "m/lib/authors.mjs", "m/lib/changelog.cjs", "m/lib/contributors.json"]) assert.ok(existsSync(join(dir, keep)), keep);
      for (const gone of ["m/history", "m/HISTORY.txt", "m/AUTHORS", "m/CHANGELOG", "m/Makefile"]) assert.equal(existsSync(join(dir, gone)), false, gone);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the WhatsApp libraries still load after the trim (copy of the real packages, same trim as the installer)", async (t) => {
    const names = ["@whiskeysockets/baileys", "qrcode"];
    if (!names.every((n) => existsSync(join(ROOT, "node_modules", ...n.split("/"), "package.json")))) return t.skip("packages not installed");
    const dir = mkdtempSync(join(tmpdir(), "sjmr-wa-"));
    try {
      // Same walk as pack-windows.mjs copyNpmTree: the package and everything it depends on.
      const seen = new Set();
      const copy = (name) => {
        if (seen.has(name)) return;
        seen.add(name);
        const src = join(ROOT, "node_modules", ...name.split("/"));
        if (!existsSync(src)) return;
        cpSync(src, join(dir, "node_modules", ...name.split("/")), { recursive: true });
        const pkg = JSON.parse(readFileSync(join(src, "package.json"), "utf8"));
        for (const dep of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) })) copy(dep);
        nested(join(dir, "node_modules", ...name.split("/")));
      };
      // pack-windows.mjs walkNestedPackageDeps: packages nested inside a package bring their own dependencies along
      const nested = (pkgDir) => {
        const inner = join(pkgDir, "node_modules");
        if (!existsSync(inner)) return;
        for (const ent of readdirSync(inner, { withFileTypes: true })) {
          if (!ent.isDirectory() || ent.name === ".bin") continue;
          const kids = ent.name.startsWith("@") ? readdirSync(join(inner, ent.name)).map((k) => `${ent.name}/${k}`) : [ent.name];
          for (const kid of kids) {
            const d = join(inner, ...kid.split("/"));
            try {
              const pkg = JSON.parse(readFileSync(join(d, "package.json"), "utf8"));
              for (const dep of Object.keys(pkg.dependencies || {})) copy(dep);
            } catch { /* not a package */ }
            nested(d);
          }
        }
      };
      names.forEach(copy);
      // Every program file of the two packages (not config, typings or examples) before the trim...
      const code = (root) => {
        const out = [];
        const walk = (d) => {
          for (const e of readdirSync(d, { withFileTypes: true })) {
            const f = join(d, e.name);
            if (e.isDirectory()) { if (!["example", "examples", "docs", "benchmarks", "@types", ".github", "__tests__"].includes(e.name)) walk(f); }
            else if (/\.(c?js|mjs|node|wasm)$/.test(e.name) && !/^\.eslintrc/.test(e.name)) out.push(f.slice(root.length));
          }
        };
        walk(root);
        return out.sort();
      };
      const nm = join(dir, "node_modules");
      const before = code(nm);
      prunePackedModules([nm]);
      const after = code(nm);
      assert.deepEqual(before.filter((f) => !after.includes(f)), [], "the trim removed program code");
      const baileys = await import(pathToFileURL(join(nm, "@whiskeysockets", "baileys", "lib", "index.js")).href);
      assert.equal(typeof (baileys.makeWASocket || baileys.default), "function");
      const qr = await import(pathToFileURL(join(nm, "qrcode", "lib", "index.js")).href);
      assert.equal(typeof (qr.toDataURL || qr.default?.toDataURL), "function");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps only the English and Arabic window languages", () => {
    const dir = tree({ "en-US.pak": 1, "ar.pak": 1, "fr.pak": 1, "zh-CN.pak": 1 });
    try {
      assert.equal(pruneChromiumLocales(dir).files, 2);
      assert.ok(existsSync(join(dir, "en-US.pak")) && existsSync(join(dir, "ar.pak")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("installer wiring (Fix 91)", () => {
  const nsi = readFileSync(join(ROOT, "desktop", "installer", "sjmr-installer.nsi"), "utf8");
  const pack = readFileSync(join(ROOT, "scripts", "pack-windows.mjs"), "utf8");

  it("hides the file list and drives its own bar from the plan", () => {
    assert.match(nsi, /ShowInstDetails nevershow/);
    assert.match(nsi, /!macro Progress/);
    assert.match(nsi, /MUI_PAGE_CUSTOMFUNCTION_SHOW InstShow/);
    assert.match(nsi, /SetDetailsPrint none\r?\n(?: {2}RMDir \/r "\$INSTDIR\\(?:static|functions)"\r?\n)* {2}!include "\$\{PLAN_FILE\}"/);
    assert.match(pack, /writeInstallPlan\(appSource, planFile\)/);
    assert.match(pack, /-DPLAN_FILE=/);
    assert.match(pack, /prunePackedModules\(/);
    assert.ok(pack.indexOf("prunePackedModules([") < pack.indexOf("const proveWa = spawnSync(", pack.indexOf("prunePackedModules([")), "trim before the load proof");
  });

  it("starts and shortcuts sjmracc.exe, removes the old electron.exe only once the new one is there", () => {
    assert.match(nsi, /!define APP_EXE "sjmracc\.exe"/);
    assert.doesNotMatch(nsi.replace(/!define OLD_APP_EXE "electron\.exe"/, ""), /app-window\\electron\.exe/);
    assert.match(nsi, /\$\{If\} \$\{FileExists\} "\$INSTDIR\\app-window\\\$\{APP_EXE\}"\r?\n {4}Delete "\$INSTDIR\\app-window\\\$\{OLD_APP_EXE\}"/);
    for (const f of ["Install-Shortcuts.ps1", "Start-SJMR.ps1"]) {
      const text = readFileSync(join(ROOT, "desktop", f), "utf8");
      assert.match(text, /sjmracc\.exe/, f);
      assert.match(text, /electron\.exe/, `${f} still handles copies installed before Fix 91`);
    }
    assert.match(readFileSync(join(ROOT, "desktop", "Install-Shortcuts.ps1"), "utf8"), /\(node\|sjmracc\|electron\)\\\.exe/);
  });
});
