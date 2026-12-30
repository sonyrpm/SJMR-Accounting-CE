import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asStr } from "@/lib/app-db";
import { hasPerm, type ModuleKey } from "@/lib/permissions";
import { requireActiveStaff } from "@/lib/staff";
import {
  DOC_LOOKUP,
  canonicalizeDocKind,
  guessDocKind,
  missingDocMessage,
  resolveDocKind,
  type DocKind,
} from "@/lib/doc-ref";

/** The module whose View right a document link needs (security fix: no cross-module lookups). */
export const DOC_MODULE: Record<DocKind, ModuleKey> = {
  Invoice: "invoices",
  Receipt: "receipts",
  Purchase: "purchases",
  VendorPayment: "vendorPayments",
  CreditNote: "creditNotes",
  DebitNote: "debitNotes",
  Journal: "journals",
  Quotation: "quotations",
  Proforma: "proformas",
  DeliveryNote: "deliveryNotes",
  PurchaseOrder: "purchaseOrders",
  PayrollRun: "payroll",
  EmployeePayment: "employeePayments",
  EmployeeAdvance: "advances",
};

export const resolveDocRef = createServerFn({ method: "GET", name: "doc-ref.resolveDocRef" })
  .middleware([authMiddleware])
  .validator((d: { kind?: string; id?: string; no?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireActiveStaff(sql, context.userId);
    const may = (module: ModuleKey) => hasPerm(staff.permissions, module, "view", staff.role);
    const id = String(data.id || "").trim();
    const no = String(data.no || "").trim();
    const kind = resolveDocKind(data.kind, no);
    if (!kind) {
      return { missing: true as const, message: missingDocMessage(data.kind, no || id) };
    }
    if (!may(DOC_MODULE[kind])) throw new Error("You do not have permission for this action");
    const hit = await findDoc(sql, kind, id, no, may("purchases"));
    if (!hit) {
      return { missing: true as const, message: missingDocMessage(kind, no || id) };
    }
    return { missing: false as const, kind, id: hit };
  });

async function findDoc(
  sql: Awaited<ReturnType<typeof appSql>>,
  kind: DocKind,
  id: string,
  no: string,
  mayPurchases = true,
): Promise<string | null> {
  const spec = DOC_LOOKUP[kind];
  if (id) {
    const byId = await sql.query<{ id: string }>(`select id from ${spec.table} where id = $1 limit 1`, [id]).catch(() => []);
    if (byId[0]) return asStr(byId[0].id);
  }
  if (no && spec.noCol !== "id") {
    const byNo = await sql
      .query<{ id: string }>(`select id from ${spec.table} where ${spec.noCol} = $1 limit 1`, [no])
      .catch(() => []);
    if (byNo[0]) return asStr(byNo[0].id);
  }
  if (kind === "Journal" && no) {
    const jv = await sql.query<{ id: string }>("select id from vouchers where jv_no = $1 limit 1", [no]).catch(() => []);
    if (jv[0]) return asStr(jv[0].id);
    const digits = no.replace(/^J(V)?[-/\s]*/i, "");
    if (/^\d+$/.test(digits)) {
      const entry = await sql
        .query<{ id: string }>("select id from vouchers where entry_no = $1 order by voucher_date desc limit 1", [Number(digits)])
        .catch(() => []);
      if (entry[0]) return asStr(entry[0].id);
    }
  }
  if (kind === "Invoice" && no && mayPurchases) {
    const bill = await sql.query<{ id: string }>("select id from purchases where purchase_no = $1 limit 1", [no]).catch(() => []);
    if (bill[0]) return asStr(bill[0].id);
  }
  return null;
}

export function parseAuditDocKind(entityType?: string | null, entityNo?: string | null) {
  return canonicalizeDocKind(entityType) || guessDocKind(entityNo);
}
