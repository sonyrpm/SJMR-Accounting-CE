/**
 * Installer helpers (Fix 91): trim files the program never loads, and write the install plan the Setup program follows.
 *
 * The plan lists every file of the packed program in order, with a progress tick whenever another small slice of the total
 * "work" is done. Work = the file's bytes plus a fixed cost per file, because thousands of small files take far longer to
 * write than their size suggests (disk, virus scan), while one big program file is quick. The Setup program moves its bar to
 * the work done so far, so the bar follows the real time from the first second to the last.
 */
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Extra work counted for every file, in bytes (a small file costs about as much as writing this many bytes). */
export const FILE_COST_BYTES = 48 * 1024;
/** Setup moves its bar this many times at most (permille steps). */
export const PROGRESS_STEPS = 1000;

/** Top-level names of the packed program that Setup never copies (books are never packed; the .bat/.ps1 are retired installers). */
export const NEVER_COPIED = new Set(["books", "Install.bat", "Uninstall.bat", "Install-SJMR.ps1"]);

const DROP_FILE = [
  /\.d\.[cm]?ts$/i,
  /\.map$/i,
  /\.(md|markdown)$/i,
  /\.ya?ml$/i,
  /^\.eslintrc/i,
  /^\.npmignore$/i,
  /^\.editorconfig$/i,
  /^\.babelrc/i,
  /^\.prettierrc/i,
  /^tsconfig.*\.json$/i,
  // Only text files: `history.js` of Baileys is program code (Fix 105: dropping it broke WhatsApp), so no code extension here.
  /^(changelog|history|authors|contributors)(\.(txt|rst|markdown))?$/i,
  /^makefile$/i,
];
/** Folders that only hold typings, docs, examples or CI files. `test` folders are NOT dropped: a few packages load code from them. */
const DROP_DIR = new Set(["@types", ".github", "docs", "example", "examples", "__tests__", "benchmark", "benchmarks"]);

/** Keep license texts (many licences require them to travel with the program). */
const KEEP_FILE = /^(license|licence|notice|copying)([-.].*)?$/i;

/**
 * Remove typings, source maps, docs and CI files from the packed node_modules folders. Returns what was removed.
 * Never touches package.json or any .js/.cjs/.mjs/.json/.wasm/.node file, except config files (tsconfig, eslintrc) and the
 * typings / docs / example folders listed above (the tests pin this: a file the program loads is never removed).
 */
export function prunePackedModules(roots) {
  let files = 0;
  let bytes = 0;
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (DROP_DIR.has(ent.name)) {
          const gone = measure(full);
          files += gone.files;
          bytes += gone.bytes;
          rmSync(full, { recursive: true, force: true });
        } else walk(full);
      } else if (!KEEP_FILE.test(ent.name) && DROP_FILE.some((re) => re.test(ent.name))) {
        bytes += statSync(full).size;
        files += 1;
        rmSync(full, { force: true });
      }
    }
  };
  for (const root of roots) if (existsSync(root)) walk(root);
  return { files, bytes };
}

function measure(dir) {
  let files = 0;
  let bytes = 0;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      const inner = measure(full);
      files += inner.files;
      bytes += inner.bytes;
    } else {
      files += 1;
      bytes += statSync(full).size;
    }
  }
  return { files, bytes };
}

/** Keep only these Chromium language files (the program is English and Arabic). Returns what was removed. */
export function pruneChromiumLocales(localesDir, keep = ["en-US.pak", "ar.pak"]) {
  let files = 0;
  let bytes = 0;
  if (!existsSync(localesDir)) return { files, bytes };
  for (const name of readdirSync(localesDir)) {
    if (!name.endsWith(".pak") || keep.includes(name)) continue;
    bytes += statSync(join(localesDir, name)).size;
    files += 1;
    rmSync(join(localesDir, name), { force: true });
  }
  return { files, bytes };
}

/** All files of the packed program that Setup copies, as { rel (with \\), size }, in install order. */
export function listProgramFiles(appSource) {
  const out = [];
  const walk = (dir) => {
    const names = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of names) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) out.push({ rel: relative(appSource, full).split(sep).join("\\"), size: statSync(full).size });
    }
  };
  for (const ent of readdirSync(appSource, { withFileTypes: true })) {
    if (NEVER_COPIED.has(ent.name)) continue;
    const full = join(appSource, ent.name);
    if (ent.isDirectory()) walk(full);
    else if (ent.isFile()) out.push({ rel: ent.name, size: statSync(full).size });
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel, "en", { sensitivity: "base" }));
}

/** NSIS string: $ is written $$ . A name that cannot be written safely stops the build. */
export function nsisQuote(text) {
  if (/["\r\n]/.test(text)) throw new Error(`A packed file name cannot be written into the installer: ${JSON.stringify(text)}`);
  return text.replaceAll("$", "$$$$");
}

/**
 * The install plan: { text, totalWork, files, ticks, lockTargets }. `text` is NSIS script: SetOutPath / File lines grouped by folder,
 * with `!insertmacro Progress <n>` (permille 1..1000) every time the work done passes the next step.
 */
export function buildInstallPlan(appSource, files = listProgramFiles(appSource)) {
  const work = (f) => f.size + FILE_COST_BYTES;
  const totalWork = files.reduce((a, f) => a + work(f), 0);
  const lines = ["; Generated by scripts/installer-parts.mjs. Do not edit.", `!define PLAN_FILES ${files.length}`, `!define PLAN_WORK ${totalWork}`];
  let done = 0;
  let lastStep = 0;
  let outDir = null;
  let ticks = 0;
  for (const f of files) {
    const slash = f.rel.lastIndexOf("\\");
    const dir = slash < 0 ? "" : f.rel.slice(0, slash);
    if (dir !== outDir) {
      lines.push(`SetOutPath "$INSTDIR${dir ? `\\${nsisQuote(dir)}` : ""}"`);
      outDir = dir;
    }
    lines.push(`File "${nsisQuote(`\${APP_SOURCE}\\${f.rel}`).replace("$${APP_SOURCE}", "${APP_SOURCE}")}"`);
    done += work(f);
    const step = Math.min(PROGRESS_STEPS, Math.floor((done * PROGRESS_STEPS) / totalWork));
    if (step > lastStep) {
      lines.push(`!insertmacro Progress ${step}`);
      lastStep = step;
      ticks += 1;
    }
  }
  if (lastStep < PROGRESS_STEPS) lines.push(`!insertmacro Progress ${PROGRESS_STEPS}`);
  lines.push("SetOutPath \"$INSTDIR\"", "");
  const lockTargets = programLockTargets(files.map((file) => file.rel));
  return { text: lines.join("\r\n"), totalWork, files: files.length, ticks, lockTargets };
}

export function programLockTargets(files) {
  return files.filter((file) => /\.(?:exe|dll|node)$/i.test(file));
}

export function writeInstallPlan(appSource, file) {
  const plan = buildInstallPlan(appSource);
  writeFileSync(file, plan.text);
  return plan;
}
