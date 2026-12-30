import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { cleanTrn, peppolId, tinOf, trnProblem, unitCodeFor } from "./tax/packs/ae/einvoice-data.ts";
import { buildReadiness, readinessVerdict, type ReadyInput } from "./einvoice-readiness.ts";
import { loadReadinessInput, readinessWindow } from "./einvoice-readiness-sql.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("TRN, TIN and Peppol address rules", () => {
  assert.equal(cleanTrn("TRN 100-2345-6789-0003"), "100234567890003");
  assert.equal(trnProblem("100234567890003"), "");
  assert.equal(trnProblem("1002 3456 7890 003"), "");
  assert.match(trnProblem("100234567890123"), /ending with 03/);
  assert.match(trnProblem(""), /No TRN/);
  assert.match(trnProblem("12345"), /15 digits/);
  assert.match(trnProblem("111111111111111"), /same digit/);
  assert.equal(tinOf("100234567890003"), "1002345678");
  assert.equal(tinOf("123"), "");
  assert.equal(peppolId("100234567890003"), "0235:1002345678");
  assert.equal(peppolId("bad"), "");
});

test("unit codes: common words match, unknown text falls back to C62 and says so", () => {
  assert.deepEqual(unitCodeFor("kg"), { code: "KGM", name: "Kilogram", known: true });
  assert.equal(unitCodeFor("Nos").code, "C62");
  assert.equal(unitCodeFor("sq.ft").code, "FTK");
  assert.deepEqual(unitCodeFor(""), { code: "C62", name: "One (piece)", known: true });
  assert.deepEqual(unitCodeFor("slab"), { code: "C62", name: "One (piece)", known: false });
});

const base = (): ReadyInput => ({
  company: { name: "Acme LLC", trn: "100234567890003", address: "Ajman", defaultPlace: "Ajman" },
  customers: [{ id: "c1", name: "Buyer One", trn: "100999999999903", address: "Dubai", invoices: 4 }],
  units: [{ text: "Nos", lines: 10 }],
  kinds: { invoices: 4, standard: 4, zero: 0, exempt: 0, reverse: 0 },
  notes: [{ id: "n1", no: "CN-1", invoiceId: "i1", reason: "Returned" }],
});

test("a clean set of books is ready", () => {
  const r = buildReadiness(base());
  assert.deepEqual(r.issues, []);
  assert.equal(readinessVerdict(r).tone, "good");
  assert.equal(r.summary.customersReady, 1);
  assert.equal(r.summary.toRegistered, 4);
});

test("company problems block; missing emirate is only a check", () => {
  const i = base();
  i.company = { name: "", trn: "12", address: "", defaultPlace: "" };
  const r = buildReadiness(i);
  const must = r.issues.filter((x) => x.severity === "must");
  assert.equal(must.length, 3);
  assert.equal(r.issues.filter((x) => x.severity === "check").length, 1);
  assert.equal(r.summary.companyReady, false);
  assert.equal(readinessVerdict(r).tone, "bad");
  assert.equal(r.issues[0].severity, "must", "must-fix items come first");
});

test("customers: bad TRN blocks, no address and shared TRN need a check, no TRN is information", () => {
  const i = base();
  i.customers = [
    { id: "a", name: "Bad TRN", trn: "12345", address: "x", invoices: 2 },
    { id: "b", name: "No Address", trn: "100111111111103", address: "", invoices: 1 },
    { id: "c", name: "Twin One", trn: "100222222222203", address: "x", invoices: 1 },
    { id: "d", name: "Twin Two", trn: "100-2222-2222-2203", address: "x", invoices: 1 },
    { id: "e", name: "Consumer", trn: "", address: "", invoices: 7 },
  ];
  const r = buildReadiness(i);
  const text = r.issues.map((x) => `${x.severity}:${x.text}`).join("\n");
  assert.match(text, /must:Bad TRN: A UAE TRN has 15 digits/);
  assert.match(text, /check:No Address: no address/);
  assert.match(text, /check:2 customers share one TRN \(Twin One, Twin Two\)/);
  assert.match(text, /info:1 customer without a TRN \(7 invoices\)/);
  assert.equal(r.summary.toUnregistered, 7);
  assert.equal(r.summary.customersWithTrn, 4);
  assert.equal(r.summary.customersToFix, 2);
});

test("units, tax kinds and credit notes", () => {
  const i = base();
  i.units = [{ text: "Nos", lines: 5 }, { text: "slab", lines: 3 }];
  i.kinds = { invoices: 10, standard: 6, zero: 2, exempt: 1, reverse: 1 };
  i.notes = [
    { id: "n1", no: "CN-1", invoiceId: "", reason: "" },
    { id: "n2", no: "CN-2", invoiceId: "i2", reason: "Damaged" },
  ];
  const r = buildReadiness(i);
  assert.equal(r.units[0].text, "slab", "unmatched units are listed first");
  const text = r.issues.map((x) => `${x.severity}:${x.text}`).join("\n");
  assert.match(text, /check:1 unit could not be matched.*"slab" \(3\)/);
  assert.match(text, /info:2 zero-rated, 1 exempt and 1 reverse-charge invoices/);
  assert.match(text, /must:Credit note CN-1 is not linked to an invoice/);
  assert.match(text, /check:1 credit note without a reason/);
  assert.equal(r.summary.notesWithoutInvoice, 1);
});

test("the last twelve months", () => {
  assert.deepEqual(readinessWindow("2026-11-09"), { from: "2025-11-10", to: "2026-11-09" });
  assert.deepEqual(readinessWindow("2024-02-29"), { from: "2023-03-02", to: "2024-02-29" });
});

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
  return { db, sql };
}

test("the reader runs on a real database and the rules give the expected answer", async () => {
  const { db, sql } = await books();
  try {
    await db.exec(`insert into customers(id,customer_code,name,trn,address) values
        ('c1','C1','Buyer One','100999999999903','Dubai'),
        ('c2','C2','Walk-in','','');
      insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,vat_amount,total_amount,balance,status,vat_kind) values
        ('i1','A-1','2026-10-01','c1',100,5,105,105,'ISSUED','STANDARD'),
        ('i2','A-2','2026-10-02','c1',100,0,100,100,'ISSUED','ZERO'),
        ('i3','A-3','2026-10-03','c2',50,2.5,52.5,52.5,'ISSUED','STANDARD'),
        ('i4','A-4','2026-10-04','c1',10,0.5,10.5,10.5,'CANCELLED','STANDARD'),
        ('i5','A-5','2024-01-01','c1',10,0.5,10.5,10.5,'ISSUED','STANDARD');
      insert into invoice_items(id,invoice_id,description,quantity,unit_price,unit_label) values
        ('l1','i1','x',2,50,'kg'),('l2','i2','y',1,100,'slab'),('l3','i3','z',1,50,'');
      insert into credit_notes(id,credit_note_no,credit_date,customer_id,invoice_id,amount,reason) values
        ('n1','CN-1','2026-10-05','c1','i1',10,'Returned'),
        ('n2','CN-2','2026-10-06','c1',null,5,null);`);
    await db.exec(`insert into settings(id, company_name, vat_trn, address) values ('company', 'Acme LLC', '100234567890003', 'Ajman')
      on conflict (id) do update set company_name = excluded.company_name, vat_trn = excluded.vat_trn, address = excluded.address`);
    const input = await loadReadinessInput(sql, "2025-11-10", "2026-11-09");
    assert.equal(input.company.trn, "100234567890003");
    assert.equal(input.kinds.invoices, 3, "cancelled and out-of-window invoices are left out");
    assert.equal(input.kinds.zero, 1);
    assert.deepEqual(input.customers.map((c) => [c.name, c.invoices]).sort(), [["Buyer One", 2], ["Walk-in", 1]]);
    assert.deepEqual(input.units.map((u) => u.text).sort(), ["kg", "slab"]);
    assert.equal(input.notes.length, 2);
    const r = buildReadiness(input);
    const text = r.issues.map((x) => `${x.severity}:${x.text}`).join("\n");
    assert.match(text, /must:Credit note CN-2 is not linked/);
    assert.match(text, /check:1 unit could not be matched.*"slab"/);
    assert.match(text, /info:1 customer without a TRN \(1 invoice\)/);
  } finally {
    await db.close();
  }
});

test("wiring: reading action, manifest, UAE-only menu item, route", () => {
  const server = read("src/lib/server/ae-einvoice.ts");
  assert.match(server, /name: "ae-einvoice\.einvoiceReadiness"/);
  assert.match(server, /requireModule\(sql, context\.userId, "reports", "view"\)/);
  assert.match(server, /assertUaeBooks\(/);
  assert.match(read("desktop/server-fns-manifest.mjs"), /"ae-einvoice\.einvoiceReadiness"/);
  assert.match(read("src/components/app-shell.tsx"), /item\.href === "\/e-invoicing" && \(normalizeRegime\(settings\?\.tax_regime\) !== "AE" \|\| settings\?\.einvoice_enabled !== true\)/);
  assert.match(read("src/routes/_authed/e-invoicing.tsx"), /createFileRoute\("\/_authed\/e-invoicing"\)/);
  assert.match(read("src/routeTree.gen.ts"), /AuthedEInvoicingRoute/);
});
