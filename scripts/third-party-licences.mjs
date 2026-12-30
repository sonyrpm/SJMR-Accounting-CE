// CE Fix 16: THIRD-PARTY-LICENSES.txt for the installer. The program window is one bundle, so the licence files of the packages inside it
// (React and others) are no longer beside their code, and their licences ask that the text goes with every copy. This reads the installed
// packages that are not development-only and writes their licence texts into one file. Same texts are written once.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const LICENCE_FILE = /^(licen[cs]e|copying|notice|unlicense)([-._].*)?$/i;
const words = (value) => (typeof value === "string" ? value : value?.type || value?.name || value?.url || "");

/** @param {string} root folder with package-lock.json and node_modules @returns {{ text: string, packages: number, withoutText: string[] }} */
export function thirdPartyLicences(root) {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages;
  const texts = new Map(); // licence text -> the packages it is for
  const withoutText = [];
  const seen = new Set();
  for (const [path, entry] of Object.entries(lock)) {
    if (!path || entry.dev || entry.link) continue;
    const dir = join(root, path);
    if (!existsSync(join(dir, "package.json"))) continue; // a part for another system, not installed here
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const name = `${pkg.name || path.split("node_modules/").pop()} ${pkg.version || entry.version}`;
    if (seen.has(name)) continue;
    seen.add(name);
    const line = `${name} (${words(pkg.license) || (pkg.licenses || []).map(words).join(", ") || entry.license || "see below"})`;
    const found = readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && LICENCE_FILE.test(f.name) && !/\.(js|cjs|mjs|ts|json)$/i.test(f.name)).map((f) => f.name).sort();
    const body = found.map((f) => readFileSync(join(dir, f), "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim()).filter(Boolean).join("\n\n");
    if (!body) {
      const source = words(pkg.repository) && typeof pkg.repository === "object" ? pkg.repository.url : words(pkg.repository);
      withoutText.push(`${line}${words(pkg.author) ? `, by ${words(pkg.author)}` : ""}${source ? `, ${source}` : ""}`);
      continue;
    }
    if (!texts.has(body)) texts.set(body, []);
    texts.get(body).push(line);
  }
  const rule = "=".repeat(80);
  const parts = [
    "SJMR Accounting Community Edition: licence texts of the third-party packages inside the program",
    "The program itself is GPL-3.0-only, see LICENSE. The parts below keep their own licences and owners.\nSee THIRD-PARTY-NOTICES.md for PostgreSQL, Electron, Node.js and the fonts.",
  ];
  for (const [body, names] of [...texts].sort((a, b) => a[1][0].localeCompare(b[1][0]))) parts.push(`${rule}\n${names.sort().join("\n")}\n${rule}\n\n${body}`);
  if (withoutText.length) parts.push(`${rule}\nPackages that bring no licence file of their own (licence as named by the package)\n${rule}\n\n${withoutText.sort().join("\n")}`);
  return { text: `${parts.join("\n\n")}\n`, packages: seen.size, withoutText };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(thirdPartyLicences(process.cwd()).text);
