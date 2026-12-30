// Compatibility command: rebuild the complete public manual set.
import path from "node:path";
import fs from "node:fs";
import { buildManuals } from "./build-manuals.mjs";
const repo = path.resolve(process.argv[2] || ".");
await buildManuals(repo);
if (process.argv[3]) {
 const current = path.join(repo, "docs", "PDF Manuals", "SJMR-Accounting-User-Manual.pdf");
 const target = path.resolve(process.argv[3]);
 if (current !== target) { fs.mkdirSync(path.dirname(target), {recursive:true}); fs.copyFileSync(current, target); }
}
