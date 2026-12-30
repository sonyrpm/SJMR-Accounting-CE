/**
 * Builds `server-fns/server-fns.mjs` (+ a few chunk files beside it): the books actions in `src/lib/server/*.ts` as code the
 * main PC can load and run next to the database (Fix 117). Browser-only modules are replaced by `src/server-fns/stubs.ts`.
 * Run by `npm run build:server-fns` and by the installer pack. Uses rolldown (the bundler Vite 8 is built on).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stubs = path.join(root, "src/server-fns/stubs.ts");

/** Modules that need a window. The bundle gets the stand-ins from `stubs.ts` instead (ids are relative to `src/`). */
export const STUBBED_MODULES = [
  "lib/local-fn",
  "lib/auth/middleware",
  "lib/local-session",
  "lib/lan-sql",
  "lib/db",
  "lib/local-db",
  "lib/db-manage",
];

const EXTENSIONS = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts"];

/** One entry that loads the host file and every module in `src/lib/server/`. A namespace import keeps each module whole. */
function entrySource() {
  const dir = path.join(root, "src/lib/server");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).sort();
  return [
    `export { runRegisteredFn, listServerFns, setLicensedModules, setLicenceModuleOff, setLicenceModuleOn } from ${JSON.stringify(path.join(root, "src/server-fns/entry.ts"))};`,
    `export { restoreBooksTables } from ${JSON.stringify(path.join(root, "src/lib/local-backup.ts"))};`,
    ...files.map((f, i) => `import * as m${i} from ${JSON.stringify(path.join(dir, f))};`),
    `export const modules = [${files.map((_, i) => `m${i}`).join(", ")}];`,
  ].join("\n");
}

function stubPlugin() {
  const stubbed = new Set(STUBBED_MODULES);
  return {
    name: "sjmr-server-fns-resolve",
    resolveId(source) {
      if (!source.startsWith("@/")) return null;
      const rest = source.slice(2);
      if (stubbed.has(rest)) return stubs;
      for (const ext of EXTENSIONS) {
        const file = path.join(root, "src", rest + ext);
        try {
          if (fs.statSync(file).isFile()) return file;
        } catch {
          /* try the next extension */
        }
      }
      return null;
    },
  };
}

export async function buildServerFns({ outDir = path.join(root, "server-fns") } = {}) {
  const { rolldown } = await import(pathToFileURL(createRequire(path.join(root, "package.json")).resolve("rolldown")).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-server-fns-"));
  const entry = path.join(tmp, "entry.ts");
  fs.writeFileSync(entry, entrySource());
  fs.rmSync(outDir, { recursive: true, force: true });
  try {
    const bundle = await rolldown({
      input: entry,
      platform: "node",
      cwd: root,
      plugins: [stubPlugin()],
      external: [/^node:/],
      logLevel: "warn",
      onLog(level, log, handler) {
        if (log.code === "INEFFECTIVE_DYNAMIC_IMPORT") return;
        handler(level, log);
      },
    });
    await bundle.write({ dir: outDir, format: "esm", entryFileNames: "server-fns.mjs", chunkFileNames: "[name]-[hash].js" });
    await bundle.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return path.join(outDir, "server-fns.mjs");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = await buildServerFns();
  console.log("built", file);
}
