import { createFileRoute } from "@tanstack/react-router";
import { InvoiceForm } from "@/components/invoice-form";
import { nid } from "@/lib/ids";
import { lineAmount } from "@/lib/money";
import { childSearchFlag } from "@/lib/ui-prefs";

type Search = {
  jobId?: string;
  jobNo?: string;
  customerId?: string;
  customerName?: string;
  billPct?: string;
  billAmount?: string;
  duplicate?: string;
  fromProforma?: string;
  fromQuotation?: string;
  child?: "1";
};

export const Route = createFileRoute("/_authed/invoices/new")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    jobId: s.jobId ? String(s.jobId) : undefined,
    jobNo: s.jobNo ? String(s.jobNo) : undefined,
    customerId: s.customerId ? String(s.customerId) : undefined,
    customerName: s.customerName ? String(s.customerName) : undefined,
    billPct: s.billPct ? String(s.billPct) : undefined,
    billAmount: s.billAmount ? String(s.billAmount) : undefined,
    duplicate: s.duplicate ? String(s.duplicate) : undefined,
    fromProforma: s.fromProforma ? String(s.fromProforma) : undefined,
    fromQuotation: s.fromQuotation ? String(s.fromQuotation) : undefined,
    child: childSearchFlag(s.child),
  }),
  component: NewInvoice,
});

function NewInvoice() {
  const s = Route.useSearch();
  const pct = Number(s.billPct) || 0;
  const amount = Number(s.billAmount) || 0;
  const calc = amount > 0 ? lineAmount(1, amount, false) : null;
  const desc = pct && s.jobNo ? `Progress billing ${pct}% — ${s.jobNo}` : "";
  return (
    <InvoiceForm
      kind="invoice"
      duplicateOf={s.duplicate}
      fromSource={s.fromProforma ? { kind: "proforma", id: s.fromProforma } : s.fromQuotation ? { kind: "quotation", id: s.fromQuotation } : undefined}
      initial={!s.duplicate && !s.fromProforma && !s.fromQuotation && s.jobId ? {
        customerId: s.customerId || "",
        customerName: s.customerName || "",
        headerJobId: s.jobId,
        billingJobId: pct ? s.jobId : "",
        billingPercent: pct,
        items: desc && calc ? [{
          id: nid(),
          description: desc,
          extraDesc: "",
          quantity: 1,
          unitPrice: amount,
          amount: calc.amount,
          vatAmount: calc.vatAmount,
          jobId: s.jobId,
        }] : undefined,
      } : undefined}
    />
  );
}

