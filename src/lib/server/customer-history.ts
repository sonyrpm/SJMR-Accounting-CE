import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr, asDate } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { searchTerms } from "@/lib/list-search";
import { sortRows, type SortKind } from "@/lib/list-order";
import { money } from "@/lib/money";

type HistoryQuery = {
  customerId?: string;
  q?: string;
  from?: string;
  to?: string;
  sortBy?: string;
  sortDir?: string;
};

const INVOICE_INACTIVE = new Set(["CANCELLED", "VOID", "REVERSED"]);
const RECEIPT_INACTIVE = new Set(["CANCELLED", "VOID", "REVERSED", "DRAFT", "BOUNCED"]);

function clean(data?: HistoryQuery) {
  return {
    customerId: String(data?.customerId || "").trim(),
    q: String(data?.q || "").trim(),
    from: String(data?.from || "").slice(0, 10),
    to: String(data?.to || "").slice(0, 10),
    sortBy: String(data?.sortBy || ""),
    sortDir: data?.sortDir === "asc" ? "asc" as const : "desc" as const,
  };
}

function inRange(date: string, from: string, to: string) {
  const day = String(date || "").slice(0, 10);
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

function matches(blob: string, q: string) {
  const terms = searchTerms(q);
  if (!terms.length) return true;
  const hay = blob.toLowerCase();
  return terms.every((term) => hay.includes(term.toLowerCase()));
}

async function customerOrThrow(sql: Awaited<ReturnType<typeof appSql>>, id: string, label: string) {
  if (!id) throw new Error(`Choose a customer. ${label} was not opened.`);
  const rows = await sql.query<Record<string, unknown>>("select id, name, customer_code from customers where id = $1", [id]);
  if (!rows[0]) throw new Error(`Customer not found. ${label} was not opened.`);
  return { id: asStr(rows[0].id), name: asStr(rows[0].name), code: asStr(rows[0].customer_code) };
}

function inactiveStatus(status: string, kind: "invoice" | "receipt") {
  const set = kind === "invoice" ? INVOICE_INACTIVE : RECEIPT_INACTIVE;
  return set.has(String(status || "").trim().toUpperCase());
}

export const listInvoiceHistory = createServerFn({ method: "GET", name: "customer-history.listInvoiceHistory" })
  .middleware([authMiddleware])
  .validator((d?: HistoryQuery) => clean(d))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    const customer = await customerOrThrow(sql, data.customerId, "Invoice history");
    const rows = await sql.query<Record<string, unknown>>(
      `select i.id, i.invoice_no, i.invoice_date, i.total_amount, i.paid_amount, i.balance, i.status
       from invoices i
       where i.customer_id = $1`,
      [customer.id],
    );
    let list = rows.map((row) => {
      const status = asStr(row.status);
      return {
        id: asStr(row.id),
        invoiceNo: asStr(row.invoice_no),
        invoiceDate: asDate(row.invoice_date).slice(0, 10),
        customerId: customer.id,
        customerCode: customer.code,
        customerName: customer.name,
        totalAmount: money(asNum(row.total_amount)),
        paidAmount: money(asNum(row.paid_amount)),
        balance: money(asNum(row.balance)),
        status,
        inactive: inactiveStatus(status, "invoice"),
      };
    });
    list = list.filter((row) => inRange(row.invoiceDate, data.from, data.to) && matches(`${row.invoiceNo} ${row.invoiceDate} ${row.customerName} ${row.customerCode} ${row.status} ${row.totalAmount} ${row.paidAmount} ${row.balance}`, data.q));
    const kinds: Record<string, SortKind> = {
      invoice: "doc",
      date: "date",
      customer: "text",
      total: "number",
      paid: "number",
      balance: "number",
      status: "status",
    };
    const read: Record<string, (row: (typeof list)[number]) => unknown> = {
      invoice: (row) => row.invoiceNo,
      date: (row) => row.invoiceDate,
      customer: (row) => row.customerName,
      total: (row) => row.totalAmount,
      paid: (row) => row.paidAmount,
      balance: (row) => row.balance,
      status: (row) => row.status,
    };
    const key = kinds[data.sortBy] ? data.sortBy : "date";
    list = sortRows(list, read[key], kinds[key], data.sortBy ? data.sortDir : "desc");
    const active = list.filter((row) => !row.inactive);
    return {
      customer,
      rows: list,
      count: list.length,
      activeCount: active.length,
      totals: {
        total: money(active.reduce((sum, row) => sum + row.totalAmount, 0)),
        paid: money(active.reduce((sum, row) => sum + row.paidAmount, 0)),
        balance: money(active.reduce((sum, row) => sum + row.balance, 0)),
      },
    };
  });

export const listReceiptHistory = createServerFn({ method: "GET", name: "customer-history.listReceiptHistory" })
  .middleware([authMiddleware])
  .validator((d?: HistoryQuery) => clean(d))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "receipts", "view");
    const customer = await customerOrThrow(sql, data.customerId, "Receipt history");
    let rows: Record<string, unknown>[];
    let withPdc = true;
    try {
      rows = await sql.query<Record<string, unknown>>(
        `select r.id, r.receipt_no, r.receipt_date, r.amount, r.payment_method, r.cash_account, r.cheque_no, r.description, r.invoice_id, r.pdc_status
         from receipts r where r.customer_id = $1`,
        [customer.id],
      );
    } catch {
      withPdc = false;
      rows = await sql.query<Record<string, unknown>>(
        `select r.id, r.receipt_no, r.receipt_date, r.amount, r.payment_method, r.cash_account, r.cheque_no, r.description, r.invoice_id
         from receipts r where r.customer_id = $1`,
        [customer.id],
      );
    }
    const allocs = new Map<string, Array<{ invoiceId: string; invoiceNo: string; amount: number }>>();
    try {
      const lines = await sql.query<Record<string, unknown>>(
        `select a.receipt_id, a.invoice_id, a.amount, i.invoice_no
         from receipt_allocations a
         join receipts r on r.id = a.receipt_id
         left join invoices i on i.id = a.invoice_id
         where r.customer_id = $1
         order by a.id`,
        [customer.id],
      );
      for (const line of lines) {
        const receiptId = asStr(line.receipt_id);
        const item = { invoiceId: asStr(line.invoice_id), invoiceNo: line.invoice_no ? asStr(line.invoice_no) : "", amount: money(asNum(line.amount)) };
        if (!item.invoiceId || !(item.amount > 0)) continue;
        const bucket = allocs.get(receiptId) || [];
        bucket.push(item);
        allocs.set(receiptId, bucket);
      }
    } catch {
      /* older books keep the single invoice on the receipt */
    }
    const invoiceNos = new Map<string, string>();
    if ([...rows].some((row) => row.invoice_id && !allocs.has(asStr(row.id)))) {
      const ids = [...new Set(rows.map((row) => (row.invoice_id ? asStr(row.invoice_id) : "")).filter(Boolean))];
      if (ids.length) {
        const found = await sql.query<Record<string, unknown>>(
          `select id, invoice_no from invoices where id in (${ids.map((_, index) => `$${index + 1}`).join(", ")})`,
          ids,
        );
        for (const row of found) invoiceNos.set(asStr(row.id), asStr(row.invoice_no));
      }
    }
    let list = rows.map((row) => {
      const id = asStr(row.id);
      const status = withPdc && row.pdc_status ? asStr(row.pdc_status) : "Posted";
      const reference = row.cheque_no ? asStr(row.cheque_no) : row.description ? asStr(row.description) : "";
      let allocations = allocs.get(id) || [];
      if (!allocations.length && row.invoice_id) {
        const invoiceId = asStr(row.invoice_id);
        allocations = [{ invoiceId, invoiceNo: invoiceNos.get(invoiceId) || "", amount: money(asNum(row.amount)) }];
      }
      return {
        id,
        receiptNo: asStr(row.receipt_no),
        receiptDate: asDate(row.receipt_date).slice(0, 10),
        customerId: customer.id,
        customerCode: customer.code,
        customerName: customer.name,
        amount: money(asNum(row.amount)),
        paymentMethod: asStr(row.payment_method),
        cashAccount: row.cash_account ? asStr(row.cash_account) : "",
        reference,
        status: status || "Posted",
        inactive: inactiveStatus(status || "Posted", "receipt"),
        allocations,
      };
    });
    list = list.filter((row) => inRange(row.receiptDate, data.from, data.to) && matches(`${row.receiptNo} ${row.receiptDate} ${row.customerName} ${row.customerCode} ${row.paymentMethod} ${row.cashAccount} ${row.reference} ${row.status} ${row.amount} ${row.allocations.map((line) => line.invoiceNo).join(" ")}`, data.q));
    const kinds: Record<string, SortKind> = {
      doc: "doc",
      date: "date",
      customer: "text",
      amount: "number",
      method: "text",
      account: "text",
      reference: "text",
      status: "status",
    };
    const read: Record<string, (row: (typeof list)[number]) => unknown> = {
      doc: (row) => row.receiptNo,
      date: (row) => row.receiptDate,
      customer: (row) => row.customerName,
      amount: (row) => row.amount,
      method: (row) => row.paymentMethod,
      account: (row) => row.cashAccount,
      reference: (row) => row.reference,
      status: (row) => row.status,
    };
    const key = kinds[data.sortBy] ? data.sortBy : "date";
    list = sortRows(list, read[key], kinds[key], data.sortBy ? data.sortDir : "desc");
    const active = list.filter((row) => !row.inactive);
    return {
      customer,
      rows: list,
      count: list.length,
      activeCount: active.length,
      totals: { amount: money(active.reduce((sum, row) => sum + row.amount, 0)) },
    };
  });
