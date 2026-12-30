import assert from "node:assert/strict";
import test from "node:test";
import { staffSqlGuard } from "./sql-guard.mjs";

test("the staff SQL guard lets the app write and clear tax rows for every role", () => {
  const statements = [
    "delete from document_tax where doc_type = $1 and doc_id = $2",
    "insert into document_tax (id, doc_type, doc_id, line_id, component, direction, rate, taxable, amount, kind, recoverable, pack_version) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11)",
    "create table if not exists document_tax (id text primary key, doc_type text not null)",
    "create index if not exists document_tax_doc_idx on document_tax (doc_type, doc_id)",
    "select id, amount, tax_rate_value from invoice_items where invoice_id = $1 order by sort_order, id",
  ];
  for (const role of ["ADMIN", "ACCOUNTANT", "SALES"]) {
    for (const text of statements) assert.equal(staffSqlGuard({ role, text }).ok, true, `${role}: ${text.slice(0, 40)}`);
  }
});
