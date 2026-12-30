import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Sql } from "../db.ts";
import { AC, postDebitNoteJournal, postPurchaseJournal } from "../journal.ts";
import { buildVat201, type Vat201Doc } from "../vat201.ts";
import { computeDocumentTax } from "./engine.ts";
import { setActiveRegime } from "./meta.ts";
import { supplyProblem } from "./packs/in/export-supply.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function journalBooks() {
  const codes = [AC.AP, AC.INVENTORY, AC.VAT_INPUT, AC.VAT_OUTPUT, "12000", "10000", "2000", "1001", "1002", "9000", "11000", "5010", "3010"];
  const accounts = codes.map((code) => ({ id: `a${code}`, code, name: `Account ${code}`, type: "ASSET" }));
  const lines: Array<{ code: string; debit: number; credit: number }> = [];
  let n = 1;
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (/^(savepoint|release|begin|commit|rollback)/.test(q)) return [];
      if (q.startsWith("select id, code, name from accounts")) return accounts.filter((r) => r.code === String(params[0]));
      if (q.startsWith("select next_voucher_no")) return [{ next_voucher_no: n }];
      if (q.startsWith("update ") && q.includes("next_voucher_no")) {
        n = Number(params[0]);
        return [];
      }
      if (q.startsWith("insert into voucher_lines")) lines.push({ code: String(params[3]), debit: Number(params[5]), credit: Number(params[6]) });
      return [];
    },
  } as unknown as Sql;
  return { sql, lines };
}
const net = (lines: Array<{ code: string; debit: number; credit: number }>, code: string) => Math.round(lines.filter((l) => l.code === code).reduce((a, l) => a + l.debit - l.credit, 0) * 100) / 100;
const sum = (lines: Array<{ debit: number; credit: number }>, k: "debit" | "credit") => Math.round(lines.reduce((a, l) => a + l[k], 0) * 100) / 100;

const rcBill = { id: "B1", purchaseNo: "B1", purchaseDate: "2026-10-11", paymentMethod: "CREDIT", vatKind: "REVERSE", chargeType: "EXPENSE", roundOffAmount: 0, subtotal: 1000, discount: 0, vatAmount: 50, totalAmount: 1000, totalBeforeRoundOff: 1000, items: [{ amount: 1000 }] };

test("a debit note on a reverse-charge bill takes back an input / output pair, the supplier gets net only", async () => {
  setActiveRegime("AE");
  try {
    const j = journalBooks();
    await postPurchaseJournal(j.sql, rcBill);
    assert.equal(net(j.lines, AC.VAT_INPUT), 50);
    assert.equal(net(j.lines, AC.VAT_OUTPUT), -50);
    await postDebitNoteJournal(j.sql, { id: "D1", debitNoteNo: "DN/1", debitDate: "2026-10-12", amount: 400, vatAmount: 0, chargeType: "EXPENSE", rcVatAmount: 20 });
    assert.equal(net(j.lines, AC.VAT_INPUT), 30);
    assert.equal(net(j.lines, AC.VAT_OUTPUT), -30);
    assert.equal(net(j.lines, AC.AP), -600, "supplier owed 1000 - 400");
    assert.equal(sum(j.lines, "debit"), sum(j.lines, "credit"));
    // switch off: no pair, as before
    const old = journalBooks();
    await postPurchaseJournal(old.sql, rcBill);
    await postDebitNoteJournal(old.sql, { id: "D1", debitNoteNo: "DN/1", debitDate: "2026-10-12", amount: 400, vatAmount: 0, chargeType: "EXPENSE" });
    assert.equal(net(old.lines, AC.VAT_INPUT), 50);
    assert.equal(net(old.lines, AC.VAT_OUTPUT), -50);
  } finally {
    setActiveRegime("");
  }
});

test("VAT 201: the pair lowers boxes 3 and 10 by the same amount; without it the note is left for review", () => {
  const bill: Vat201Doc = { id: "B1", docNo: "B1", date: "2026-10-11", party: "S", kind: "purchase", vatKind: "REVERSE", taxable: 1000, vat: 50 };
  const note: Vat201Doc = { id: "D1", docNo: "DN/1", date: "2026-10-12", party: "S", kind: "debit-note", vatKind: "REVERSE", taxable: 400, vat: 20 };
  const r = buildVat201([bill, note]);
  const box = (b: string) => r.boxes.find((x) => x.box === b)!;
  assert.deepEqual([box("3").amount, box("3").vat], [{ kind: "amount", value: 600 }, { kind: "amount", value: 30 }]);
  assert.deepEqual([box("10").amount, box("10").vat], [{ kind: "amount", value: 600 }, { kind: "amount", value: 30 }]);
  const plain = buildVat201([bill, { ...note, vatKind: "", vat: 0 }]);
  assert.equal(plain.review.length, 1);
});

test("SEZ with IGST in the company's own state: refused unless the switch is on", () => {
  const base = { type: "SEZ_IGST" as const, enabled: true, hadType: "" as const, kind: "STANDARD", taxTotal: 90, placeCode: "27", companyState: "27", buyerGstin: "27AAACH7409R1Z1" };
  assert.match(supplyProblem(base), /Settings/);
  assert.equal(supplyProblem({ ...base, sezSameState: true }), "");
  assert.equal(supplyProblem({ ...base, placeCode: "29", buyerGstin: "29AAACH7409R1Z0" }), "");
});

test("the engine charges IGST when the place is the foreign code, even from the company's own state", () => {
  setActiveRegime("IN");
  try {
    const ctx = { regime: "IN", docType: "invoice", role: "sale", date: "2026-10-12", kind: "STANDARD", discount: 0, lines: [{ amount: 500, ratePct: 18 }], originPlace: "27" } as const;
    const same = computeDocumentTax({ ...ctx, placeOfSupply: "27" } as never);
    assert.deepEqual(same.components.map((c) => c.component).sort(), ["CGST", "SGST"]);
    const forced = computeDocumentTax({ ...ctx, placeOfSupply: "96" } as never);
    assert.deepEqual(forced.components.map((c) => c.component), ["IGST"]);
    assert.equal(forced.taxTotal, 90);
  } finally {
    setActiveRegime("");
  }
});

test("wiring: switches, columns, journal pair, VAT 201 and SEZ forced-IGST paths", () => {
  assert.match(read("migrations/0070_sez_rc_options.sql"), /gst_sez_same_state/);
  assert.match(read("migrations/0070_sez_rc_options.sql"), /rc_debit_pair/);
  assert.match(read("migrations/0070_sez_rc_options.sql"), /rc_vat_amount/);
  const repair = read("src/lib/books-repair.ts");
  for (const c of ["gst_sez_same_state", "rc_debit_pair", "rc_vat_amount"]) assert.match(repair, new RegExp(c));
  assert.match(read("src/routes/_authed/settings.tsx"), /rc_debit_pair/);
  assert.match(read("src/routes/_authed/settings.tsx"), /gst_sez_same_state/);
  assert.match(read("src/lib/server/masters.ts"), /gst_sez_same_state/);
  assert.match(read("src/lib/server/masters.ts"), /rc_debit_pair/);
  assert.match(read("src/lib/server/purchases.ts"), /rcVatAmount: rcVat/);
  assert.match(read("src/lib/server/vat201.ts"), /rc_vat_amount/);
  assert.match(read("src/lib/gst-context.ts"), /invoiceForcesInter/);
  assert.match(read("src/lib/tax/document-tax.ts"), /invoiceForcesInter/);
  assert.match(read("src/lib/tax/gst-integrity-db.ts"), /SEZ_IGST/);
});
