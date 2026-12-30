// Fix 290: phone cards for the other lists, phone-friendly forms, the AZDAN message shown once.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { statusChip, stockChip } from "./phone-list.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("document status chips use the same colours as the table badges", () => {
  assert.deepEqual(statusChip("ACCEPTED"), { text: "ACCEPTED", tone: "ok" });
  assert.deepEqual(statusChip("PARTIALLY_PAID"), { text: "PARTIALLY PAID", tone: "wait" });
  assert.deepEqual(statusChip("cancelled"), { text: "CANCELLED", tone: "bad" });
  assert.deepEqual(statusChip("Something new"), { text: "SOMETHING NEW", tone: "none" });
  assert.equal(statusChip(""), null);
});

test("stock chips: non-stock none, zero out of stock, at the minimum low, else the quantity", () => {
  assert.equal(stockChip(5, 0, "pcs", false), null);
  assert.deepEqual(stockChip(0, 2, "pcs", true), { text: "OUT OF STOCK", tone: "bad" });
  assert.deepEqual(stockChip(-3, 0, "pcs", true), { text: "OUT OF STOCK", tone: "bad" });
  assert.deepEqual(stockChip(2, 2, "box", true), { text: "LOW · 2 box", tone: "wait" });
  assert.deepEqual(stockChip(12.5, 2, "kg", true), { text: "12.5 kg", tone: "ok" });
});

test("wiring: every list passes its phone cards; the table stays for wide screens", () => {
  for (const r of ["quotations", "proformas", "delivery-notes", "purchase-orders", "credit-notes", "debit-notes"]) {
    const s = read(`src/routes/_authed/${r}/index.tsx`);
    assert.match(s, /phone=\{\{/, r);
    assert.match(s, /import \{ statusChip \}|chip: \(\) => \(\{ text: "(CREDIT|DEBIT) NOTE"/, r);
  }
  const inv = read("src/routes/_authed/inventory.tsx");
  assert.match(inv, /phoneSimple=\{\{/);
  assert.match(inv, /stockChip\(/);
  assert.match(read("src/components/master-list.tsx"), /<PhoneCards rows=\{simpleRows\}/);
});

test("wiring: the three form headers share the compact phone bar, allocation is cards on a phone", () => {
  for (const f of ["invoice-form", "purchase-form", "money-doc-frame"]) {
    const s = read(`src/components/${f}.tsx`);
    assert.match(s, /className="doc-head sticky top-0/, f);
    assert.match(s, /className="doc-head-actions flex/, f);
  }
  const css = read("src/styles.css");
  assert.match(css, /\.doc-head-actions \[data-sjmr-save\] \{\s*order: -1;/);
  assert.match(css, /html table\.doc-lines\.doc-new \.doc-rate-row \{\s*flex-direction: column;/);
  const alloc = read("src/components/alloc-list.tsx");
  assert.match(alloc, /useIsPhone\(\)/);
  assert.match(alloc, /data-alloc-cards/);
});

test("the AZDAN message is shown once: the saved note is hidden when the fresh refusal says the same", () => {
  const box = read("src/components/einvoice-provider-box.tsx");
  assert.match(box, /state\.message && !\(result && !result\.ok && result\.stage === "provider" && result\.error === state\.message\)/);
});
