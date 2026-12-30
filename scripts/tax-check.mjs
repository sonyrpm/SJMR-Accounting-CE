// Read-only tax check of a books backup file. Never writes anything.
// Run from the project folder:
//   node --experimental-strip-types --import ./scripts/test-alias.mjs scripts/tax-check.mjs <backup.json> [differences.csv]
import fs from "node:fs";
import { checkTaxTables, differencesToCsv } from "../src/lib/tax/check.ts";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node --experimental-strip-types --import ./scripts/test-alias.mjs scripts/tax-check.mjs <backup.json> [differences.csv]");
  process.exit(2);
}
const books = JSON.parse(fs.readFileSync(file, "utf8"));
if (!books || typeof books.tables !== "object") {
  console.error("This is not a books backup file.");
  process.exit(2);
}
const result = checkTaxTables(books.tables, { regime: books.tax_regime });
console.log(`Tax check (${result.regime}, pack v${result.packVersion}) — read only`);
for (const s of result.summary) {
  console.log(`${s.docType.padEnd(12)} checked ${String(s.checked).padStart(5)}  with differences ${String(s.withDifferences).padStart(5)}  skipped ${String(s.skipped).padStart(4)}  no journal ${String(s.noJournal).padStart(4)}`);
}
console.log(`Documents ${result.documents}, with differences ${result.documentsWithDifferences}, difference lines ${result.differences.length} (material: ${result.material}, fils only: ${result.differences.length - result.material})`);
if (process.argv[3]) {
  fs.writeFileSync(process.argv[3], differencesToCsv(result.differences));
  console.log(`Differences written to ${process.argv[3]}`);
}
// Gate G1: no material difference. Fils-only differences are listed so they can be explained.
process.exit(result.material ? 1 : 0);
