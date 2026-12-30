import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { loadDueBillDocs, loadDueInvoiceDocs } from "@/lib/server/due-reports";
import { buildAgeing, type AgeBasis, type AgeSort, type AgeingReport } from "@/lib/ageing-report";
import { localTodayISO } from "@/lib/utils";

type AgeingFilter = { side: "customers" | "vendors"; basis?: AgeBasis; sort?: AgeSort; q?: string };

/**
 * Fix 756: Customer ageing (side customers, open invoices) and Vendor ageing (side vendors, open bills). Read only.
 * The rows are the same open documents as the due lists; the report runs as at today.
 */
export const ageingReport = createServerFn({ method: "GET", name: "ageing-report.ageingReport" })
  .middleware([authMiddleware])
  .validator((d: AgeingFilter) => ({
    side: d?.side === "vendors" ? ("vendors" as const) : ("customers" as const),
    basis: d?.basis === "document" ? ("document" as const) : ("due" as const),
    sort: d?.sort === "total" || d?.sort === "oldest" ? d.sort : ("name" as const),
    q: String(d?.q || "").slice(0, 100),
  }))
  .handler(async ({ data, context }): Promise<AgeingReport> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const docs = data.side === "vendors" ? await loadDueBillDocs(sql) : await loadDueInvoiceDocs(sql);
    return buildAgeing(docs, { asOf: localTodayISO(), basis: data.basis, sort: data.sort, q: data.q });
  });
