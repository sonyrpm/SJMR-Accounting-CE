import assert from "node:assert/strict";
import test from "node:test";
import { auditAmount, checkAuditTables } from "./auditor-check.ts";
import { auditFindingTarget } from "./auditor-link.ts";

const cov = [{ name: "x", status: "checked" as const, rows: 1, detail: "" }];

test("audit messages show money rounded to 2 decimals, never float tails", () => {
  assert.equal(auditAmount(2525.0200000000004), "2525.02");
  assert.equal(auditAmount(-0.009999999999990905), "-0.01");
  assert.equal(auditAmount(1500), "1500.00");
  assert.equal(auditAmount(-0.001), "0.00");
  const r = checkAuditTables({
    customers: [{ id: "c1", customer_code: "CL007", balance: 2525.0200000000004 }],
    suppliers: [{ id: "s1", supplier_code: "S1", balance: -0.009999999999990905 }],
    vouchers: [], voucher_lines: [], accounts: [],
  }, cov);
  const party = r.findings.filter(f => f.check === "Party balance review");
  assert.match(party.find(f => f.id === "c1")!.detail, /^Stored balance 2525\.02; live journal balance 0\.00 /);
  assert.match(party.find(f => f.id === "s1")!.detail, /^Stored balance -0\.01; /);
  for (const f of party) assert.doesNotMatch(f.detail, /\d\.\d{3,}/);
});

test("untagged AR lines of an invoice journal count for the invoice's customer (Party balance review clears)", () => {
  const r = checkAuditTables({
    customers: [{ id: "c1", customer_code: "CH045", balance: 635 }],
    invoices: [{ id: "i1", customer_id: "c1", total_amount: 635, paid_amount: 0, credit_amount: 0, balance: 635 }],
    vouchers: [{ id: "v1", source_type: "Invoice", source_id: "i1" }],
    voucher_lines: [{ id: "l1", voucher_id: "v1", account_code: "2000", debit: 635, credit: 0 }, { id: "l2", voucher_id: "v1", account_code: "4000", debit: 0, credit: 635 }],
    accounts: [],
  }, cov);
  assert.ok(!r.findings.some(f => f.check === "Party balance review"));
});

test("finding Document links open in place: statements for parties, stock movements for items, journals and documents", () => {
  assert.deepEqual(auditFindingTarget({ check: "Party balance review", type: "customer", id: "c1" }), { mode: "drill", path: "/reports?tab=cust&customer=c1", windowKey: "sjmr_customer-c1", title: "Open customer statement" });
  assert.equal((auditFindingTarget({ check: "Party balance review", type: "supplier", id: "s1" }) as { path: string }).path, "/reports?tab=supp&supplier=s1");
  assert.equal((auditFindingTarget({ check: "Negative stock", type: "Item", id: "it1" }) as { path: string }).path, "/reports?tab=stk-moves&item=it1");
  assert.deepEqual(auditFindingTarget({ check: "Unbalanced journal", type: "Voucher", id: "v1" }), { mode: "doc", kind: "Journal" });
  assert.deepEqual(auditFindingTarget({ check: "Invoice balance mismatch", type: "Invoice", id: "i1" }), { mode: "doc", kind: "Invoice" });
  assert.deepEqual(auditFindingTarget({ check: "x", type: "customer", id: "" }), { mode: "none" });
});
