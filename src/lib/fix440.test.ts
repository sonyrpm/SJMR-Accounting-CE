import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { invoiceTableCols, orderTableCols, parsePrintOpts, TEXT_COLS } from "./invoice-theme.ts";
import { TAB_OPTS } from "./design-tools.ts";

const card = readFileSync("src/components/column-order-card.tsx", "utf8");

test("Fix 440: off by default; a saved order or source without its switch changes nothing", () => {
  const plain = parsePrintOpts("{}");
  const withValues = parsePrintOpts(JSON.stringify({ colOrder: ["vat", "amount"], extraColSource: "hs" }));
  assert.deepEqual(invoiceTableCols("tally", withValues), invoiceTableCols("tally", plain));
  assert.equal(plain.colOrderOn, undefined);
  assert.equal(plain.extraColOn, undefined);
});

test("Fix 440: the order moves columns only inside their group; text columns always come first", () => {
  const cols = ["sn", "desc", "extra", "qty", "unitPrice", "amount", "vat"] as const;
  assert.deepEqual(orderTableCols([...cols], ["vat", "desc", "qty", "sn"]), ["desc", "extra", "sn", "vat", "qty", "unitPrice", "amount"]);
  assert.deepEqual(orderTableCols([...cols], undefined), [...cols]);
  assert.deepEqual(orderTableCols([...cols], ["desc", "sn"]), ["desc", "extra", "sn", "qty", "unitPrice", "amount", "vat"], "extra not in the saved order goes after Description");
  const out = orderTableCols([...cols], ["amount", "vat", "qty", "unitPrice", "extra", "desc", "sn"]);
  const lastText = Math.max(...out.map((c, i) => (TEXT_COLS.includes(c) ? i : -1)));
  const firstFig = out.findIndex((c) => !TEXT_COLS.includes(c));
  assert.ok(lastText < firstFig, "a figure never moves before a text column");
  const parsed = parsePrintOpts(JSON.stringify({ colOrder: ["vat", "nope", "vat", "qty"] }));
  assert.deepEqual(parsed.colOrder, ["vat", "qty"], "unknown and repeated names are dropped");
});

test("Fix 440: the extra column sits after Description, never on receipts or delivery notes", () => {
  const o = parsePrintOpts(JSON.stringify({ extraColOn: true, extraColSource: "nameAr" }));
  const cols = invoiceTableCols("tally", o);
  assert.equal(cols[cols.indexOf("desc") + 1], "extra");
  assert.ok(!invoiceTableCols("tally", o, { voucher: true }).includes("extra"));
  assert.ok(!invoiceTableCols("tally", o, { deliveryNote: true }).includes("extra"));
  assert.equal(parsePrintOpts(JSON.stringify({ extraColSource: "bad" })).extraColSource, undefined);
});

test("Fix 440: card, print sheet, page plan and Reset are wired", () => {
  assert.match(card, /export function moveColumn/);
  assert.match(card, /export function dropColumn/);
  assert.match(card, /draggable/);
  const sheet = readFileSync("src/components/print-sheet.tsx", "utf8");
  assert.match(sheet, /const leadKeys: InvoiceTableCol\[\] = \["sn", "partNo", "desc", "extra"\];/);
  assert.match(sheet, /\|\| opts\.extraColOn === true;/, "the narrower Description is counted by the page plan");
  assert.match(sheet, /if \(extraSource === "hs"\) return String\(it\.hsnCode \|\| ""\)\.trim\(\);/);
  for (const k of ["colOrderOn", "colOrder", "extraColOn", "extraColSource"] as const) assert.ok(TAB_OPTS.table.includes(k), k);
  const design = readFileSync("src/routes/_authed/invoice-design.tsx", "utf8");
  assert.match(design, /<ColumnOrderCard layout=\{layout\} opts=\{opts\} onOpts=\{setOpts\} hsnForced=/);
  assert.match(readFileSync("src/lib/server/sales.ts", "utf8"), /to_jsonb\(it\)->>'hsn_code' as item_hsn/);
});
