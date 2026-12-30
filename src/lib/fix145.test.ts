import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { statementDocumentHtml } from "./statement-layout.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("a statement leaves a zero debit or credit blank, only the side with an amount shows (Fix 145)", () => {
  const html = statementDocumentHtml({
    title: "Customer statement",
    company: { company_name: "Co", currency: "AED" },
    party: { code: "C1", name: "Ahmed" },
    from: "2026-01-01",
    to: "2026-12-31",
    currency: "AED",
    opening: 0,
    closing: 0,
    lines: [
      { date: "2026-04-01", kind: "Invoice", no: "2026/1", debit: 10000, credit: 0, balance: 10000 },
      { date: "2026-04-01", kind: "Journal", no: "9167", debit: 0, credit: 10000, balance: 0 },
    ],
  });
  const body = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
  const rows = body.split("<tr>").slice(1); // the opening row carries a class, so it is not split off here
  // The amount may carry the currency mark markup (a span before the number): compare the visible text only.
  const nums = (row: string) => [...row.matchAll(/<td class="num">(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]*>/g, "").trim());
  assert.match(nums(rows[0])[0], /10,000\.00/);
  assert.equal(nums(rows[0])[1], "");
  assert.equal(nums(rows[1])[0], "");
  assert.match(nums(rows[1])[1], /10,000\.00/);
  assert.match(nums(rows[1])[2], /0\.00/); // the balance column still shows 0.00
});

test("the article and Excel packs of a party statement leave zero amounts blank too (Fix 145)", () => {
  const src = readFileSync(join(ROOT, "src/routes/_authed/reports.tsx"), "utf8");
  const layout = readFileSync(join(ROOT, "src/lib/statement-layout.ts"), "utf8");
  assert.match(layout, /debit: line\.debit \|\| "",/);
  assert.match(layout, /credit: line\.credit \|\| "",/);
  assert.match(src, /id === "debit" \? l\.debit \|\| ""/);
  assert.doesNotMatch(src, /statementColumnNumeric\(id\) \? 0 : ""/);
});
