/** Where an Auditor finding's Document cell opens (in place, same as Reports & VAT drill links). */
import { canonicalizeDocKind, docWindowKey, reportDrillPath } from "./doc-ref.ts";

export type AuditFindingTarget =
  | { mode: "drill"; path: string; windowKey: string; title: string }
  | { mode: "doc"; kind: string }
  | { mode: "none" };

export function auditFindingTarget(f: { check: string; type: string; id: string }): AuditFindingTarget {
  const id = String(f.id || "").trim();
  if (!id) return { mode: "none" };
  if (f.type === "customer") return { mode: "drill", path: reportDrillPath({ tab: "cust", customer: id }), windowKey: docWindowKey("customer", id), title: "Open customer statement" };
  if (f.type === "supplier") return { mode: "drill", path: reportDrillPath({ tab: "supp", supplier: id }), windowKey: docWindowKey("supplier", id), title: "Open supplier statement" };
  if (f.type === "Item") return { mode: "drill", path: `/reports?${new URLSearchParams({ tab: "stk-moves", item: id })}`, windowKey: docWindowKey("item", id), title: "Open stock movements" };
  if (f.type === "Voucher") return { mode: "doc", kind: "Journal" };
  return canonicalizeDocKind(f.type) ? { mode: "doc", kind: f.type } : { mode: "none" };
}
