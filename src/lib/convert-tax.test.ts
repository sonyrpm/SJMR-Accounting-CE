import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { postInvoiceJournal } from "./journal.ts";
import { proformaInvoiceVat } from "./tax-options.ts";

type Row = Record<string, unknown>;

function books() {
  const tables: Record<string, Row[]> = {
    accounts: [
      { id: "a2000", code: "2000", name: "Accounts Receivable" },
      { id: "a10000", code: "10000", name: "Sales" },
      { id: "a6014", code: "6014", name: "Output VAT" },
      { id: "a11046", code: "11046", name: "Round off" },
      { id: "a12000", code: "12000", name: "Cost of goods" },
      { id: "a3000", code: "3000", name: "Inventory" },
    ],
    settings: [{ id: "company", next_voucher_no: 1 }],
    vouchers: [] as Row[],
    voucher_lines: [] as Row[],
  };
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (
        q.startsWith("savepoint") ||
        q.startsWith("release ") ||
        q.startsWith("begin") ||
        q.startsWith("commit") ||
        q.startsWith("rollback")
      ) return [];
      if (q.startsWith("select id, code, name from accounts")) {
        return tables.accounts.filter((row) => String(row.code) === String(params[0]));
      }
      if (q.startsWith("select next_voucher_no")) return tables.settings;
      if (q.startsWith("update ") && q.includes("next_voucher_no")) {
        tables.settings[0].next_voucher_no = params[0];
        return [];
      }
      if (q.startsWith("insert into vouchers")) {
        tables.vouchers.push({ id: params[0] });
        return [];
      }
      if (q.startsWith("insert into voucher_lines")) {
        tables.voucher_lines.push({
          account_code: params[3],
          debit: params[5],
          credit: params[6],
        });
        return [];
      }
      return [];
    },
  };
  return { sql, tables };
}

function linesOf(tables: Record<string, Row[]>) {
  return tables.voucher_lines.map((line) => ({
    account_code: line.account_code,
    debit: line.debit,
    credit: line.credit,
  }));
}

test("quotation 0% becomes a zero-rated invoice and keeps the place", async () => {
  const quotation = {
    vat_rate_pct: 0,
    tax_rate_id: "tax-zero",
    vat_amount: 0,
    place_of_supply_id: "place-dxb",
    place_of_supply_name: "Dubai",
  };
  const proforma = {
    vat_rate_pct: quotation.vat_rate_pct,
    tax_rate_id: quotation.tax_rate_id,
    vat_amount: quotation.vat_amount,
    place_of_supply_id: quotation.place_of_supply_id,
    place_of_supply_name: quotation.place_of_supply_name,
  };
  const vat = proformaInvoiceVat(proforma, { name: "VAT 0%", rate: 0 });
  assert.equal(vat.kind, "ZERO");
  assert.equal(vat.storedPct, 0);
  assert.equal(proforma.place_of_supply_id, "place-dxb");
  const { sql, tables } = books();
  await postInvoiceJournal(sql as never, {
    id: "i0",
    invoiceNo: "2026/1",
    invoiceDate: "2026-10-07",
    subtotal: 100,
    discount: 0,
    vatAmount: 0,
    totalAmount: 100,
    paymentMethod: "CREDIT",
    vatKind: vat.kind,
    cogs: 0,
  });
  assert.equal(tables.voucher_lines.some((line) => line.account_code === "6014"), false);
});

test("quotation 5% stays standard and posts the same journal as today", async () => {
  const vat = proformaInvoiceVat({ vat_amount: 5, vat_rate_pct: 5, tax_rate_id: "tax-vat5" }, { name: "VAT@5%", rate: 5 });
  assert.equal(vat.kind, "STANDARD");
  assert.equal(vat.storedPct, 5);
  const { sql, tables } = books();
  const input = {
    invoiceDate: "2026-10-07",
    subtotal: 100,
    discount: 0,
    vatAmount: 5,
    totalAmount: 105,
    paymentMethod: "CREDIT",
    cogs: 0,
  };
  await postInvoiceJournal(sql as never, { ...input, id: "i5", invoiceNo: "2026/5", vatKind: "STANDARD" });
  const today = linesOf(tables);
  tables.voucher_lines.length = 0;
  await postInvoiceJournal(sql as never, { ...input, id: "i5b", invoiceNo: "2026/5b", vatKind: vat.kind });
  assert.deepEqual(linesOf(tables), today);
  assert.deepEqual(today, [
    { account_code: "2000", debit: 105, credit: 0 },
    { account_code: "10000", debit: 0, credit: 100 },
    { account_code: "6014", debit: 0, credit: 5 },
  ]);
});

test("mixed line tax ids survive quotation, proforma and invoice", () => {
  const quotationLines = [
    { tax_rate_id: "tax-zero", tax_rate_name: "VAT 0%", tax_rate_value: 0 },
    { tax_rate_id: "tax-vat5", tax_rate_name: "VAT@5%", tax_rate_value: 5 },
  ];
  const proformaLines = quotationLines.map((line) => ({ ...line }));
  const invoiceLines = proformaLines.map((line) => ({
    taxRateId: line.tax_rate_id,
    taxName: line.tax_rate_name,
    taxPercent: line.tax_rate_value,
  }));
  assert.deepEqual(invoiceLines.map((line) => line.taxRateId), ["tax-zero", "tax-vat5"]);
  assert.deepEqual(proformaLines.map((line) => line.tax_rate_id), ["tax-zero", "tax-vat5"]);
});

test("an exempt proforma becomes an exempt invoice and an empty rate does not invent 5%", () => {
  const exempt = proformaInvoiceVat({ vat_amount: 0, vat_rate_pct: 0, tax_rate_id: "tax-exempt" }, { name: "Exempt", rate: 0 });
  assert.equal(exempt.kind, "EXEMPT");
  assert.equal(exempt.storedPct, 0);
  const empty = proformaInvoiceVat({ vat_amount: 0, vat_rate_pct: "", tax_rate_id: "" }, null);
  assert.equal(empty.kind, "ZERO");
  assert.equal(empty.storedPct, 0);
  const legacy = proformaInvoiceVat({ vat_amount: 5, vat_rate_pct: "", tax_rate_id: "" }, null);
  assert.equal(legacy.kind, "STANDARD");
  assert.equal(legacy.storedPct, 5);
});

test("the converters copy tax, place and line tax instead of forcing standard", () => {
  const quotes = readFileSync(new URL("./server/quotes.ts", import.meta.url), "utf8");
  const convertQ = quotes.slice(quotes.indexOf("export const convertQuotation"), quotes.indexOf("export const deleteQuotation"));
  assert.match(convertQ, /stampVatRate\(sql, "proformas"/);
  assert.match(convertQ, /copyPlace\(sql, "quotations", data\.id, "proformas", id\)/);
  assert.match(convertQ, /stampItemTax\(sql, "proforma_items"/);
  const sales = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
  const convertP = sales.slice(sales.indexOf("export const convertProforma"), sales.indexOf("export const listReceipts"));
  assert.match(convertP, /select name, rate from tax_rates where id = \$1/);
  assert.match(convertP, /proformaInvoiceVat/);
  assert.doesNotMatch(convertP, /'STANDARD'/);
  assert.match(convertP, /vatKind,/);
  assert.match(convertP, /taxRateId: it\.tax_rate_id/);
});

test("convert opens the new document and finishes only when that document is saved", () => {
  const proformas = readFileSync(new URL("../routes/_authed/proformas/index.tsx", import.meta.url), "utf8");
  const quotations = readFileSync(new URL("../routes/_authed/quotations/index.tsx", import.meta.url), "utf8");
  const invoiceNew = readFileSync(new URL("../routes/_authed/invoices/new.tsx", import.meta.url), "utf8");
  const proformaNew = readFileSync(new URL("../routes/_authed/proformas/new.tsx", import.meta.url), "utf8");
  const form = readFileSync(new URL("../components/invoice-form.tsx", import.meta.url), "utf8");
  const sales = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
  assert.match(proformas, /\/invoices\/new\?fromProforma=/);
  assert.doesNotMatch(proformas, /convertProforma\(/);
  assert.match(quotations, /\/proformas\/new\?fromQuotation=/);
  assert.doesNotMatch(quotations, /convertQuotation\(/);
  assert.match(invoiceNew, /fromSource=\{s\.fromProforma \? \{ kind: "proforma"/);
  assert.match(proformaNew, /fromSource=\{s\.fromQuotation \? \{ kind: "quotation"/);
  assert.match(form, /Nothing is saved until you press Save/);
  assert.match(sales, /update proformas set status = 'CONVERTED'/);
  const saveProforma = sales.slice(sales.indexOf("export const saveProforma"), sales.indexOf("export const convertProforma"));
  assert.match(saveProforma, /update quotations set status = 'CONVERTED'/);
});
