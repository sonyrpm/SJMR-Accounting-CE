import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { buildAnalysis, monthName, type Analysis, type AnalysisBy, type AnalysisOrder, type AnalysisSide, type RawGroup } from "@/lib/analysis-report";

type Filter = { side: AnalysisSide; by: AnalysisBy; from: string; to: string; order?: AnalysisOrder; top?: number };
export type AnalysisAnswer = Analysis & { side: AnalysisSide; by: AnalysisBy; from: string; to: string; documentCount: number };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LIVE = "not in ('CANCELLED', 'DRAFT', 'VOID', 'REVERSED')";

/**
 * Fix 758: sales or purchases of a period grouped by customer / vendor, item, month or sales person, with the credit or debit notes of
 * the same period, the share of the total and an optional Top-N. Read only. The documents are the ones the sales and purchase
 * reports count (not cancelled, draft, void or reversed); amounts are without tax.
 */
export const analysisReport = createServerFn({ method: "GET", name: "analysis-report.analysisReport" })
  .middleware([authMiddleware])
  .validator((d: Filter) => {
    const side: AnalysisSide = d?.side === "purchases" ? "purchases" : "sales";
    let by: AnalysisBy = d?.by === "item" || d?.by === "month" || d?.by === "person" ? d.by : "party";
    if (side === "purchases" && by === "person") by = "party";
    if (!DAY.test(String(d?.from || "")) || !DAY.test(String(d?.to || "")) || d.from > d.to) throw new Error("Choose a From date that is not after the To date.");
    return { side, by, from: d.from, to: d.to, order: d?.order === "name" ? ("name" as const) : ("largest" as const), top: [0, 5, 10, 20, 50].includes(Number(d?.top)) ? Number(d.top) : 0 };
  })
  .handler(async ({ data, context }): Promise<AnalysisAnswer> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const sales = data.side === "sales";
    const doc = sales
      ? { t: "invoices", d: "invoice_date", p: "customer_id", pt: "customers", pc: "customer_code", it: "invoice_items", fk: "invoice_id", nt: "credit_notes", nd: "credit_date", np: "customer_id", status: "i.status" }
      : { t: "purchases", d: "purchase_date", p: "supplier_id", pt: "suppliers", pc: "supplier_code", it: "purchase_items", fk: "purchase_id", nt: "debit_notes", nd: "debit_date", np: "supplier_id", status: "i.status" };
    const params = [data.from, data.to];
    const live = `i.${doc.d} between $1 and $2 and ${doc.status} ${LIVE}`;
    const noteLive = `n.${doc.nd} between $1 and $2 and upper(coalesce(to_jsonb(n)->>'status', '')) ${LIVE}`;
    const net = "i.subtotal - coalesce(i.discount, 0)";
    const noteNet = "(n.amount - coalesce(n.vat_amount, 0))";
    const map = new Map<string, RawGroup>();
    const get = (key: string, code: string, name: string): RawGroup => {
      let g = map.get(key);
      if (!g) { g = { key, code, name, docs: 0, qty: 0, net: 0, tax: 0, total: 0, notes: 0 }; map.set(key, g); }
      return g;
    };
    let unallocated: { discount: number; notes: number } | undefined;
    const totalRow = (await sql.query<Record<string, unknown>>(`select count(*)::int as n from ${doc.t} i where ${live}`, params))[0];
    const documentCount = asNum(totalRow?.n);

    if (data.by === "item") {
      const rows = await sql.query<Record<string, unknown>>(
        `select coalesce(x.item_id, '') as k, coalesce(it.code, '') as code, coalesce(it.name, '') as name, count(distinct x.${doc.fk})::int as docs, sum(x.quantity)::float8 as qty, sum(x.amount)::float8 as net, sum(coalesce(x.vat_amount, 0))::float8 as tax
         from ${doc.it} x join ${doc.t} i on i.id = x.${doc.fk} left join items it on it.id = x.item_id where ${live} group by 1, 2, 3`,
        params,
      );
      for (const r of rows) {
        const k = asStr(r.k);
        const g = get(k || "typed", asStr(r.code), k ? asStr(r.name) : "Typed lines (no item)");
        g.docs += asNum(r.docs); g.qty += asNum(r.qty); g.net += asNum(r.net); g.tax += asNum(r.tax); g.total += asNum(r.net) + asNum(r.tax);
      }
      const disc = (await sql.query<Record<string, unknown>>(`select coalesce(sum(coalesce(i.discount, 0)), 0)::float8 as v from ${doc.t} i where ${live}`, params))[0];
      const notes = (await sql.query<Record<string, unknown>>(`select coalesce(sum(${noteNet}), 0)::float8 as v from ${doc.nt} n where ${noteLive}`, params))[0];
      unallocated = { discount: asNum(disc?.v), notes: asNum(notes?.v) };
    } else {
      const grp = data.by === "month"
        ? { k: `to_char(i.${doc.d}, 'YYYY-MM')`, code: "''", name: `to_char(i.${doc.d}, 'YYYY-MM')`, join: "", gb: "1, 2, 3" }
        : data.by === "person"
          ? { k: "coalesce(nullif(trim(i.sales_person), ''), '')", code: "''", name: "coalesce(nullif(trim(i.sales_person), ''), '')", join: "", gb: "1, 2, 3" }
          : { k: "p.id", code: `coalesce(p.${doc.pc}, '')`, name: "p.name", join: `join ${doc.pt} p on p.id = i.${doc.p}`, gb: "1, 2, 3" };
      const rows = await sql.query<Record<string, unknown>>(
        `select ${grp.k} as k, ${grp.code} as code, ${grp.name} as name, count(*)::int as docs, sum(${net})::float8 as net, sum(coalesce(i.vat_amount, 0))::float8 as tax, sum(coalesce(i.total_amount, 0))::float8 as total
         from ${doc.t} i ${grp.join} where ${live} group by ${grp.gb}`,
        params,
      );
      const label = (k: string, name: string) => (data.by === "month" ? monthName(k) : data.by === "person" ? (k ? k : "No sales person") : name);
      for (const r of rows) {
        const g = get(asStr(r.k), asStr(r.code), label(asStr(r.k), asStr(r.name)));
        g.docs += asNum(r.docs); g.net += asNum(r.net); g.tax += asNum(r.tax); g.total += asNum(r.total);
      }
      if (data.by !== "person") {
        const nk = data.by === "month" ? `to_char(n.${doc.nd}, 'YYYY-MM')` : `n.${doc.np}`;
        const nrows = await sql.query<Record<string, unknown>>(
          `select ${nk} as k, ${data.by === "month" ? "''" : `coalesce(p.${doc.pc}, '')`} as code, ${data.by === "month" ? nk : "p.name"} as name, sum(${noteNet})::float8 as v
           from ${doc.nt} n ${data.by === "month" ? "" : `join ${doc.pt} p on p.id = n.${doc.np}`} where ${noteLive} group by 1, 2, 3`,
          params,
        );
        for (const r of nrows) get(asStr(r.k), asStr(r.code), data.by === "month" ? monthName(asStr(r.k)) : asStr(r.name)).notes += asNum(r.v);
      } else {
        // notes carry no sales person of their own: they are kept in a row so the total still ties to the documents
        const notes = (await sql.query<Record<string, unknown>>(`select coalesce(sum(${noteNet}), 0)::float8 as v from ${doc.nt} n where ${noteLive}`, params))[0];
        if (Math.abs(asNum(notes?.v)) > 0.004) get("~notes-p", "", "Credit notes (no sales person)").notes += asNum(notes?.v);
      }
    }
    const result = buildAnalysis({ groups: [...map.values()], unallocated, order: data.order, top: data.top });
    return { ...result, side: data.side, by: data.by, from: data.from, to: data.to, documentCount };
  });
