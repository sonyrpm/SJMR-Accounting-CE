import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const rel = specifier.slice(2);
    const base = join(root, "src", rel);
    const file = [`${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, base].find((item) => existsSync(item));
    if (!file) throw new Error(`Cannot resolve ${specifier}`);
    return nextResolve(pathToFileURL(file).href, context);
  }
  return nextResolve(specifier, context);
}
