import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The explicit desktop/TypeScript list must cover every test, including files added after the last release. */
export function missingTests(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const list = pkg.scripts?.["test:parts"] || "";
  const listed = new Set([...list.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3]));
  const missing = [];
  function visit(folder) {
    for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
      const name = `${folder}/${entry.name}`;
      if (entry.isDirectory() && entry.name !== "node_modules") visit(name);
      else if (entry.isFile() && /\.test\.(?:ts|mjs)$/.test(name) && !listed.has(name)) missing.push(name);
    }
  }
  for (const folder of ["desktop", "src"]) if (fs.existsSync(path.join(root, folder))) visit(folder);
  return missing.sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const missing = missingTests(path.resolve(process.argv[2] || "."));
  if (missing.length) {
    console.error(`Tests missing from package.json test:parts:\n${missing.join("\n")}`);
    process.exitCode = 1;
  } else console.log("All desktop and TypeScript tests are registered.");
}
