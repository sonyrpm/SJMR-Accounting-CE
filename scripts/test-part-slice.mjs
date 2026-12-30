// Fix 458: run one slice of one test part from package.json "test:parts", so GitHub can run a long part on several
// machines side by side. Usage: node scripts/test-part-slice.mjs <part> <slice> <slices>   (example: 2 1 2)
// The test files of the part are dealt out in turn (1st to slice 1, 2nd to slice 2, ...); every file is in exactly one
// slice, and the node flags of the part are kept unchanged.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function partCommands(pkg) {
  return String(pkg.scripts?.["test:parts"] || "").split(" && ").map((p) => p.trim()).filter(Boolean);
}

export function sliceOf(command, slice, slices) {
  const argv = [...command.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  if (argv[0] !== "node") throw new Error(`This part does not start with node: ${command.slice(0, 60)}`);
  const isFile = (a) => /\.test\.(?:ts|mjs)$/.test(a) || a.includes("*");
  const flags = argv.slice(1).filter((a) => !isFile(a));
  const files = argv.slice(1).filter(isFile);
  if (!files.length) throw new Error("This part lists no test files.");
  return { flags, files: files.filter((_, i) => i % slices === slice - 1), all: files };
}

// `node --test` with no file list also loads scripts named test-*.mjs: with no arguments there, there is nothing to run.
const underTestRunner = Boolean(process.env.NODE_TEST_CONTEXT) && process.argv.length <= 2;
if (!underTestRunner && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [part, slice, slices] = process.argv.slice(2).map(Number);
  if (!(part >= 1) || !(slices >= 1) || !(slice >= 1 && slice <= slices)) { console.error("usage: test-part-slice.mjs <part> <slice> <slices>"); process.exit(2); }
  const cmd = partCommands(JSON.parse(fs.readFileSync("package.json", "utf8")))[part - 1];
  if (!cmd) { console.error(`package.json test:parts has no part ${part}`); process.exit(2); }
  const { flags, files, all } = sliceOf(cmd, slice, slices);
  console.log(`==== test part ${part}, slice ${slice} of ${slices}: ${files.length} of ${all.length} test files`);
  const r = spawnSync(process.execPath, [...flags, ...files], { stdio: "inherit", env: process.env });
  process.exit(r.status ?? 1);
}
