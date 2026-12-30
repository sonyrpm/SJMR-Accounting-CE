import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FORM_CLASSIC_KEY, browserStore, filledCount, readFormClassic, writeFormClassic } from "./form-layout.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function memoryStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), map: m };
}

test("the new calmer form layout is the default; Classic is only on when it was chosen, per PC", () => {
  const store = memoryStore();
  assert.equal(readFormClassic(store), false);
  assert.equal(readFormClassic(null), false);
  writeFormClassic(store, true);
  assert.equal(store.map.get(FORM_CLASSIC_KEY), "1");
  assert.equal(readFormClassic(store), true);
  writeFormClassic(store, false);
  assert.equal(readFormClassic(store), false);
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(readFormClassic(broken), false);
  assert.doesNotThrow(() => writeFormClassic(broken, true));
});

test("blocked browser storage (the property itself throws) gives the default layout and no error", () => {
  const g = globalThis as unknown as { window?: unknown };
  const before = g.window;
  g.window = { get localStorage(): never { throw new Error("SecurityError"); } };
  try {
    assert.equal(browserStore(), null);
    assert.equal(readFormClassic(browserStore()), false);
  } finally {
    if (before === undefined) delete g.window; else g.window = before;
  }
});

test("the More details badge counts only fields that hold a value", () => {
  assert.equal(filledCount(["", " ", null, undefined]), 0);
  assert.equal(filledCount(["DO-1", "", "x"]), 2);
  assert.equal(filledCount([0, "0"]), 2);
});

test("the sales form keeps every old field and both layouts", () => {
  const src = read("src/components/invoice-form.tsx");
  for (const label of [
    "Invoice No (auto if empty)", "Quotation No", "Proforma No", "Date", "DO No", "PO No", "Sales person", "Valid until",
    "Payment terms", "Place of Supply", "Supply type", "Payment method", "Cash / bank", "Select Proforma", "Select Quotation",
    "Notes (saved, not printed)", "Customer",
  ]) assert.ok(src.includes(`label="${label}"`) || src.includes(`"${label}"`) || src.includes(`>${label}<`), `field "${label}" must still exist`);
  // classic layout keeps all five line cells in the row
  for (const cell of ["extra", "incl", "vat", "job", "income"]) assert.ok(src.includes(`data-cell="${cell}"`), `classic line cell ${cell}`);
  // new layout: More details, a Details link per line, the dashed Add line row, the total in the top bar
  for (const mark of ["data-more-details", "data-line-details", "data-add-line-row", "data-form-total", 'className={classic ? "doc-lines" : "doc-lines doc-new"}', "useFormClassic()"]) {
    assert.ok(src.includes(mark), `new layout marker ${mark}`);
  }
  // the five line fields moved into the Details row are the same JSX in both layouts (one definition each)
  for (const name of ["extraInput", "inclCheck", "vatCell", "jobCell", "incomeCell"]) {
    assert.equal((src.match(new RegExp(`const ${name} =`, "g")) || []).length, 1, `${name} defined once`);
  }
  // saving and validation code is untouched: the header total uses the same payable figure as the totals card
  assert.ok(src.includes('formatCurrency(kind === "invoice" ? payable : totals.totalAmount)'));
});

test("the new line Details row and the Classic switch are wired", () => {
  const css = read("src/styles.css");
  assert.ok(css.includes(".doc-lines.doc-new"), "desktop rules");
  assert.ok(css.includes("table.doc-lines > tbody > tr.doc-detail"), "phone rules for the Details row");
  assert.ok(css.includes('td[data-cell="details"]'), "phone Details link");
  assert.ok(read("src/components/display-settings.tsx").includes("<FormLayoutCard />"), "Settings > Display");
  assert.ok(read("src/components/form-layout-card.tsx").includes("writeFormClassic"), "card writes the choice");
});
