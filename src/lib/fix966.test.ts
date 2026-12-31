// CE Fix 7: on the screens the sales document is called "Invoice" in every country. The books keep the words they were saved with, and a printed
// invoice keeps its own title (TAX INVOICE where the tax rules ask for it).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (file: string) => readFileSync(root + file, "utf8");

test("menu, list, form and buttons say Invoice", () => {
  assert.match(read("src/components/app-shell.tsx"), /\{ name: "Invoices", href: "\/invoices", module: "invoices" \}/);
  assert.match(read("src/routes/_authed/invoices/index.tsx"), />Invoices<\/h1>/);
  assert.match(read("src/components/invoice-form.tsx"), /\? "Edit Invoice"\s+: "New Invoice"/);
  assert.match(read("src/lib/permissions.ts"), /\{ key: "invoices", label: "Invoices" \}/);
  assert.match(read("src/lib/price-load.ts"), /"Load to Invoice"/);
});

test("no screen says tax invoice, except where it means the supplier's paper or the printed form", () => {
  const allowed = ["adjustment-print.tsx", "expense-entry.tsx", "petty-workspace.tsx", "print-sheet.tsx"]; // the paper of a supplier, "this is not a tax invoice", the printed title
  const found: string[] = [];
  for (const folder of ["src/components", "src/routes"]) {
    for (const entry of readdirSync(root + folder, { recursive: true, withFileTypes: true })) {
      const file = `${entry.parentPath}/${entry.name}`;
      if (!entry.isFile() || !entry.name.endsWith(".tsx") || file.includes("/print/") || allowed.includes(entry.name)) continue;
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        const code = line.replace(/\{?\/\*.*?(\*\/\}?|$)/g, "").replace(/(^|\s)\/\/.*$/, "").replace(/^\s*\*.*$/, "");
        if (/tax invoice/i.test(code.replace(/"TAX INVOICE"/g, ""))) found.push(`${file.slice(root.length)}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(found, []);
});

test("the books keep their words", () => {
  assert.match(read("src/lib/server/sales.ts"), /sourceType: "Tax invoice"/);
  assert.match(read("src/lib/journal.ts"), /"Cash sale" : "Tax Invoice"/);
  assert.match(read("src/lib/doc-ref.ts"), /"tax invoice": "Invoice"/, "a search with the old words still finds the invoice");
});
