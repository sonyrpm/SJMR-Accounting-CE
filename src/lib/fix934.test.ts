// Fix 934: the pure rules of the credit limit, and that every place that needs them uses them.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { creditAskOf, creditKey, creditOkOf, creditOverdueDays, creditProblem, creditReasonOk, creditRefusal, creditRuleOf, creditUse, type CreditAsk } from "@/lib/credit-limit";
import { creditState } from "@/lib/sale-facts";
import { defaultsForRole, hasPerm, stringifyPermissions } from "@/lib/permissions";
import { POWERS } from "@/lib/access-levels";

const read = (f: string) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");

test("an unknown or empty setting is Only show, 60 days", () => {
  assert.deepEqual([null, "", "x", "warn", "STOP"].map(creditRuleOf), ["SHOW", "SHOW", "SHOW", "WARN", "STOP"]);
  assert.deepEqual([null, 0, 1000, 1.5, "30", 999].map(creditOverdueDays), [60, 60, 60, 60, 30, 999]);
});

test("when a save is questioned", () => {
  const base = { balance: 900, adds: 200, limit: 1000 };
  assert.deepEqual(creditProblem(base)?.figures, { balance: 900, cheques: 0, adds: 200, after: 1100, limit: 1000, over: 100 });
  assert.equal(creditProblem({ ...base, adds: 100 }), null, "exactly at the limit is allowed");
  assert.equal(creditProblem({ ...base, adds: 0 }), null, "paid at once");
  assert.equal(creditProblem({ ...base, prior: 200 }), null, "an edit to the same amount");
  assert.equal(creditProblem({ ...base, prior: 150 })?.figures?.over, 100);
  for (const limit of [null, undefined, 0]) assert.equal(creditProblem({ ...base, limit }), null, "no limit");
  assert.equal(creditProblem({ balance: 100, cheques: 850, adds: 100, limit: 1000 })?.figures?.after, 1050);
  const overdue = { amount: 50, count: 1, oldestDays: 70, allowedDays: 60 };
  assert.deepEqual(creditProblem({ balance: 50, adds: 10, limit: null, overdue }), { figures: null, overdue });
  assert.equal(creditProblem({ balance: 0, adds: 10, limit: null, overdue }), null, "an account that is settled has no late payment");
});

test("the question travels inside the refusal and the answer belongs to its figures", () => {
  const p = creditProblem({ balance: 900, adds: 200, limit: 1000 })!;
  const ask: CreditAsk = { key: creditKey("c1", p), rule: "STOP", may: true, customerId: "c1", name: "A: {x}", overLimit: true, receipts: true, ...p };
  assert.deepEqual(creditAskOf(new Error(creditRefusal(ask))), ask);
  assert.equal(creditAskOf(new Error("Something else")), null);
  assert.equal(creditAskOf(new Error("CREDIT_LIMIT: {broken")), null);
  assert.notEqual(creditKey("c1", creditProblem({ balance: 900, adds: 201, limit: 1000 })!), ask.key);
  assert.equal(creditOkOf({ creditLimitOk: true }), null);
  assert.deepEqual(creditOkOf({ creditLimitOk: { key: "k", reason: "  Cheque on Sunday " } }), { key: "k", reason: "Cheque on Sunday" });
  assert.equal(creditReasonOk("  ok  "), false); assert.equal(creditReasonOk("agreed"), true);
});

test("the bar and the row of the invoice", () => {
  assert.deepEqual(creditUse(4200, 10000), { pct: 42, tone: "ok", left: 5800, over: 0 });
  assert.equal(creditUse(9300, 10000)?.tone, "near");
  assert.deepEqual(creditUse(12450, 10000), { pct: 100, tone: "over", left: 0, over: 2450 });
  assert.equal(creditUse(-50, 10000)?.pct, 0);
  assert.equal(creditUse(100, null), null);
  const facts = { balance: 900, limit: 1000, overdue: 0, overdueCount: 0, oldestDays: 0 };
  assert.deepEqual(creditState(facts, 200), { limit: 1000, left: 100, over: 100 });
  assert.deepEqual(creditState({ ...facts, cheques: 300 }, 0), { limit: 1000, left: -200, over: 200 });
});

test("the right is off for everybody but the Administrator, also for people saved before", () => {
  for (const role of ["ACCOUNTANT", "SALES", "VIEWER"]) {
    assert.equal(hasPerm(stringifyPermissions(defaultsForRole(role)), "creditOver", "view", role), false, role);
    assert.equal(hasPerm(JSON.stringify({ invoices: { view: true, add: true, edit: true, delete: true } }), "creditOver", "view", role), false, `${role} saved before`);
  }
  assert.equal(hasPerm("{}", "creditOver", "view", "ADMIN"), true);
  assert.ok(POWERS.some((p) => p.key === "creditOver"));
});

test("wiring", () => {
  const sales = read("src/lib/server/sales.ts");
  assert.equal(sales.match(/await creditLimitGate\(/g)?.length, 2, "invoice and converted proforma");
  assert.equal(sales.match(/await auditCreditPass\(/g)?.length, 2);
  assert.match(read("src/lib/server/pos.ts"), /\[PAID_WITH_INVOICE\]: \(total: number\)/);
  const migration = read("migrations/0166_credit_limit_rule.sql"), repair = read("src/lib/books-repair.ts"), save = read("src/lib/server/masters.ts");
  for (const col of ["credit_limit_rule", "credit_overdue_on", "credit_overdue_days", "credit_count_cheques"]) for (const [name, text] of [["migration", migration], ["repair", repair], ["save", save]]) assert.ok(text.includes(col), `${col} in ${name}`);
  assert.match(read("src/components/app-shell.tsx"), /<CreditLimitDialog \/>/);
});
