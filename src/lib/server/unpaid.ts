import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { moneyHalfUnit } from "@/lib/money";
import { requireModule } from "@/lib/staff";
import { supplierBillLabel } from "@/lib/supplier-bill";

type UnpaidQuery = { page?: number; pageSize?: number; sort?: string; sortKey?: string; sortDir?: string };

const SORT_KEYS = new Set(["number", "date", "party", "total", "balance", "status"]);

function pageOf(data: UnpaidQuery | undefined) {
  const page = Math.max(1, Math.round(Number(data?.page) || 1));
  const rawSize = Math.round(Number(data?.pageSize) || 6);
  const pageSize = Math.max(1, Math.min(25, rawSize));
  const sort = data?.sort === "newest" ? "newest" : "oldest";
  const sortKey = SORT_KEYS.has(String(data?.sortKey || "")) ? String(data?.sortKey) : "";
  const sortDir = data?.sortDir === "desc" ? "desc" : "asc";
  return { page, pageSize, sort, sortKey, sortDir };
}

function orderBy(side: "sales" | "purchases", sort: string, sortKey: string, sortDir: string) {
  const dir = sortDir === "desc" ? "desc" : "asc";
  const id = side === "sales" ? "i.id" : "p.id";
  if (!sortKey) {
    const date = side === "sales" ? "i.invoice_date" : "p.purchase_date";
    return sort === "newest" ? `${date} desc, ${id} asc` : `${date} asc, ${id} asc`;
  }
  if (sortKey === "date") {
    const date = side === "sales" ? "i.invoice_date" : "p.purchase_date";
    return `${date} ${dir}, ${id} asc`;
  }
  if (sortKey === "party") return `${side === "sales" ? "c.name" : "s.name"} ${dir}, ${id} asc`;
  if (sortKey === "total") return `${side === "sales" ? "i.total_amount" : "p.total_amount"} ${dir}, ${id} asc`;
  if (sortKey === "balance") return `${side === "sales" ? "i.balance" : "p.balance"} ${dir}, ${id} asc`;
  if (sortKey === "status") {
    const col = side === "sales" ? "i.status" : "p.status";
    return `case ${col} when 'OVERDUE' then 1 when 'PARTIAL' then 2 when 'UNPAID' then 3 when 'OPEN' then 4 when 'PAID' then 5 else 9 end ${dir}, ${col} ${dir}, ${id} asc`;
  }
  const num = side === "sales" ? "i.invoice_no" : "coalesce(nullif(btrim(p.supplier_inv_no), ''), '')";
  return `regexp_replace(${num}, '[0-9]+$', '') ${dir}, coalesce(substring(${num} from '([0-9]+)$')::numeric, 0) ${dir}, ${num} ${dir}, ${id} asc`;
}

export type UnpaidRow = {
  id: string;
  partyId: string;
  number: string;
  date: string;
  dueDate?: string;
  party: string;
  total: number;
  balance: number;
  status: string;
};

export type UnpaidPage = {
  items: UnpaidRow[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

export const listUnpaidSales = createServerFn({ method: "GET", name: "unpaid.listUnpaidSales" })
  .middleware([authMiddleware])
  .validator((d?: UnpaidQuery) => pageOf(d))
  .handler(async ({ data, context }): Promise<UnpaidPage> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    const order = orderBy("sales", data.sort, data.sortKey, data.sortDir);
    const where = `i.balance > ${moneyHalfUnit()} and i.status not in ('CANCELLED', 'DRAFT', 'VOID')`;
    const count = await sql.query<{ n: number }>(`select count(*)::int as n from invoices i where ${where}`);
    const totalCount = asNum(count[0]?.n);
    const totalPages = Math.max(1, Math.ceil(totalCount / data.pageSize));
    const page = Math.min(data.page, totalPages);
    const rows = await sql.query<Record<string, unknown>>(
      `select i.id, i.invoice_no, i.invoice_date, to_jsonb(i)->>'due_date' as due_date, i.total_amount, i.balance, i.status, i.customer_id, c.name
       from invoices i join customers c on c.id = i.customer_id
       where ${where}
       order by ${order}
       limit $1 offset $2`,
      [data.pageSize, (page - 1) * data.pageSize],
    );
    return {
      items: rows.map((row) => ({
        id: asStr(row.id),
        partyId: asStr(row.customer_id),
        number: asStr(row.invoice_no),
        date: asStr(row.invoice_date).slice(0, 10),
        dueDate: asStr(row.due_date).slice(0, 10),
        party: asStr(row.name),
        total: asNum(row.total_amount),
        balance: asNum(row.balance),
        status: asStr(row.status),
      })),
      totalCount,
      page,
      pageSize: data.pageSize,
      totalPages,
    };
  });

export const listUnpaidPurchases = createServerFn({ method: "GET", name: "unpaid.listUnpaidPurchases" })
  .middleware([authMiddleware])
  .validator((d?: UnpaidQuery) => pageOf(d))
  .handler(async ({ data, context }): Promise<UnpaidPage> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "view");
    const order = orderBy("purchases", data.sort, data.sortKey, data.sortDir);
    const where = `p.balance > ${moneyHalfUnit()} and p.status not in ('CANCELLED', 'DRAFT', 'VOID')`;
    const count = await sql.query<{ n: number }>(`select count(*)::int as n from purchases p where ${where}`);
    const totalCount = asNum(count[0]?.n);
    const totalPages = Math.max(1, Math.ceil(totalCount / data.pageSize));
    const page = Math.min(data.page, totalPages);
    const rows = await sql.query<Record<string, unknown>>(
      `select p.id, p.supplier_inv_no, p.purchase_date, to_jsonb(p)->>'due_date' as due_date, p.total_amount, p.balance, p.status, p.supplier_id, s.name
       from purchases p join suppliers s on s.id = p.supplier_id
       where ${where}
       order by ${order}
       limit $1 offset $2`,
      [data.pageSize, (page - 1) * data.pageSize],
    );
    return {
      items: rows.map((row) => ({
        id: asStr(row.id),
        partyId: asStr(row.supplier_id),
        number: supplierBillLabel(row.supplier_inv_no),
        date: asStr(row.purchase_date).slice(0, 10),
        dueDate: asStr(row.due_date).slice(0, 10),
        party: asStr(row.name),
        total: asNum(row.total_amount),
        balance: asNum(row.balance),
        status: asStr(row.status),
      })),
      totalCount,
      page,
      pageSize: data.pageSize,
      totalPages,
    };
  });
