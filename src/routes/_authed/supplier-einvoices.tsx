import { ResizableListTable } from "@/components/list-column-resize";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Card, Input } from "@/components/ui";
import { fetchInbox, inboxPdf, listInbox, setInboxStatus, type InboxList, type InboxRow } from "@/lib/server/einvoice-inbox";
import { formatCurrency, formatDate, cn } from "@/lib/utils";
import { isWafeqProvider } from "@/lib/einvoice-provider";
import { useApp } from "@/lib/use-app";
import { isIphone, offerFile } from "@/lib/iphone";

export const Route = createFileRoute("/_authed/supplier-einvoices")({ component: Page });

/** Fix 468: an automatic check while this page is open. */
const AUTO_MS = 30 * 60 * 1000;
type Filter = "NEW" | "BILLED" | "IGNORED" | "ALL";

const CHIP: Record<InboxRow["status"], string> = {
  NEW: "bg-warn-bg text-warn",
  BILLED: "bg-success-bg text-success",
  IGNORED: "bg-sunken text-muted",
};
const WORD: Record<InboxRow["status"], string> = { NEW: "New", BILLED: "Bill made", IGNORED: "Ignored" };

function openPdf(base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const pdf = new Blob([bytes], { type: "application/pdf" });
  if (isIphone()) { offerFile(pdf, "Supplier e-invoice.pdf"); return; }
  const url = URL.createObjectURL(pdf);
  window.open(url, "_blank", "noopener");
  window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

function Page() {
  const { can } = useApp();
  const navigate = useNavigate();
  const [data, setData] = useState<InboxList | null>(null);
  const [filter, setFilter] = useState<Filter>("NEW");
  const [busy, setBusy] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const live = useRef(true);

  const load = useCallback(async () => {
    try {
      const r = await listInbox();
      if (live.current) setData(r);
      return r;
    } catch (e) {
      if (live.current) setMsg({ ok: false, text: e instanceof Error ? e.message : "The list could not be loaded." });
    }
  }, []);

  const check = useCallback(async (quiet = false, receivedId?: string) => {
    setBusy("fetch");
    if (!quiet) setMsg(null);
    try {
      const r = await fetchInbox({ data: receivedId ? { documentId: receivedId } : {} });
      if (receivedId) setDocumentId("");
      if (!quiet || r.added) setMsg({ ok: true, text: r.message });
      await load();
    } catch (e) {
      if (!quiet) setMsg({ ok: false, text: e instanceof Error ? e.message : "The provider could not be asked." });
    } finally {
      if (live.current) setBusy("");
    }
  }, [load]);

  useEffect(() => {
    live.current = true;
    let cancelled = false;
    let timer: number | undefined;
    void load().then(result => {
      if (cancelled || !result?.on) return;
      if (result.fetchByDocumentId) {
        timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 15_000);
        return;
      }
      if (!result.canFetch) return;
      void check(true);
      timer = window.setInterval(() => void check(true), AUTO_MS);
    });
    return () => { cancelled = true; live.current = false; window.clearInterval(timer); };
  }, [load, check]);

  const rows = useMemo(() => (data?.rows || []).filter((r) => filter === "ALL" || r.status === filter), [data, filter]);
  const counts = useMemo(() => {
    const c = { NEW: 0, BILLED: 0, IGNORED: 0, ALL: 0 } as Record<Filter, number>;
    for (const r of data?.rows || []) { c[r.status] += 1; c.ALL += 1; }
    return c;
  }, [data]);

  const pdf = async (row: InboxRow, lang: "en" | "ar") => {
    setBusy(`pdf:${row.id}`);
    setMsg(null);
    try {
      const r = await inboxPdf({ data: { id: row.id, lang } });
      if (r.ok && r.base64) openPdf(r.base64);
      else setMsg({ ok: false, text: r.error || "No PDF." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "The PDF could not be loaded." });
    } finally {
      setBusy("");
    }
  };
  const mark = async (row: InboxRow, status: "NEW" | "IGNORED") => {
    setBusy(`mark:${row.id}`);
    try {
      await setInboxStatus({ data: { id: row.id, status } });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not change it." });
    } finally {
      setBusy("");
    }
  };
  const makeBill = (row: InboxRow) => {
    void navigate({ to: "/purchases/new", search: { einvoice: row.id } as never });
  };

  const canAdd = can("purchases", "add");
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">Supplier e-invoices</h1>
          <p className="text-sm text-muted">Review supplier invoices before creating a purchase bill. {data?.fetchByDocumentId ? "Documents arrive automatically when a webhook is connected. You can also receive a document by ID." : `Checked every 30 minutes while this page is open${data?.since ? `; newest received ${formatDate(data.since.slice(0, 10))}` : ""}.`}</p>
        </div>
        {canAdd && data?.canFetch && data.on ? data.fetchByDocumentId ? (
          <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void check(false, documentId.trim()); }}>
            <label className="space-y-1 text-sm">
              <span className="block">Document ID</span>
              <Input value={documentId} onChange={event => setDocumentId(event.target.value)} placeholder="inv_…" maxLength={124} />
            </label>
            <Button variant="secondary" type="button" disabled={Boolean(busy)} onClick={() => void load()}>Refresh list</Button>
            <Button type="submit" disabled={Boolean(busy) || !documentId.trim()}>{busy === "fetch" ? "Receiving…" : "Receive invoice"}</Button>
          </form>
        ) : <Button type="button" disabled={busy === "fetch"} onClick={() => void check(false)}>{busy === "fetch" ? "Checking..." : "Check now"}</Button> : null}
      </div>
      {data && !data.on ? <Alert tone="warn">Receiving supplier e-invoices is switched off. Turn it on in <Link to="/settings" hash="einvoicing" className="font-semibold text-primary">Settings › E-invoicing</Link>.</Alert> : null}
      {msg ? <Alert tone={msg.ok ? "success" : "danger"}>{msg.text}</Alert> : null}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Show">
        {(["NEW", "BILLED", "IGNORED", "ALL"] as Filter[]).map((f) => (
          <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={cn("rounded-full border px-3 py-1 text-sm", filter === f ? "border-primary bg-primary text-primary-fg" : "border-border bg-surface hover:bg-sunken")}>
            {f === "ALL" ? "All" : WORD[f]} <span className="opacity-70">{counts[f]}</span>
          </button>
        ))}
      </div>
      <Card className="p-0">
        {!data ? <p className="p-4 text-sm text-muted">Loading...</p> : rows.length === 0 ? <p className="p-4 text-sm text-muted">{filter === "NEW" ? "No new supplier e-invoices." : "Nothing here."}</p> : (
          <div className="overflow-x-auto">
            <ResizableListTable listId="supplier-einvoices" className="w-full text-sm" data-einvoice-inbox="">
              <thead className="bg-sunken text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">Received</th>
                  <th className="px-3 py-2">Supplier</th>
                  <th className="px-3 py-2">Their number</th>
                  <th className="px-3 py-2 text-right">VAT</th>
                  <th className="px-3 py-2 text-right">Total</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-border align-top" data-row={r.id}>
                    <td className="px-3 py-2 whitespace-nowrap">{r.receivedAt ? formatDate(r.receivedAt.slice(0, 10)) : "-"}{r.environment === "test" ? <div className="text-xs text-muted">Test</div> : null}</td>
                    <td className="px-3 py-2">
                      <div className="font-medium">{r.supplierName || r.senderName || r.senderPeppolId}</div>
                      <div className="text-xs text-muted">{r.sellerTrn ? `TRN ${r.sellerTrn}` : r.senderPeppolId}{r.supplierId ? "" : " · not in Vendors"}</div>
                    </td>
                    <td className="px-3 py-2">{r.docNo || "-"}{r.kind === "credit-note" ? <div className="text-xs text-muted">Credit note</div> : null}{r.issueDate ? <div className="text-xs text-muted">{formatDate(r.issueDate)}</div> : null}</td>
                    <td className="px-3 py-2 text-right">{r.problem ? "" : formatCurrency(r.vat)}</td>
                    <td className="px-3 py-2 text-right font-medium">{r.problem ? "" : formatCurrency(r.total)}{r.currency && r.currency !== "AED" ? <div className="text-xs text-muted">{r.currency}</div> : null}</td>
                    <td className="px-3 py-2">
                      <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", CHIP[r.status])}>{WORD[r.status]}</span>
                      {r.purchaseId ? <div className="mt-1"><Link to="/purchases/$id" params={{ id: r.purchaseId }} className="text-xs font-semibold text-primary">{r.purchaseNo}</Link></div> : null}
                      {r.problem ? <div className="mt-1 text-xs text-danger">{r.problem}</div> : null}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap justify-end gap-1">
                        {canAdd && r.status === "NEW" && r.kind === "invoice" && !r.problem ? <Button type="button" onClick={() => makeBill(r)}>Create purchase bill</Button> : null}
                        {!isWafeqProvider(r.provider) ? <>
                          <Button type="button" variant="secondary" disabled={busy === `pdf:${r.id}`} onClick={() => void pdf(r, "en")}>PDF</Button>
                          <Button type="button" variant="secondary" disabled={busy === `pdf:${r.id}`} onClick={() => void pdf(r, "ar")} aria-label="Arabic PDF">PDF عربي</Button>
                        </> : null}
                        {canAdd && r.status === "NEW" ? <Button type="button" variant="secondary" disabled={busy === `mark:${r.id}`} onClick={() => void mark(r, "IGNORED")}>Ignore</Button> : null}
                        {canAdd && r.status === "IGNORED" ? <Button type="button" variant="secondary" disabled={busy === `mark:${r.id}`} onClick={() => void mark(r, "NEW")}>Show again</Button> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResizableListTable>
          </div>
        )}
      </Card>
      <p className="text-xs text-muted">A supplier credit note is not a bill: record it as a debit note against the bill. A bill is matched to its e-invoice by the supplier and their invoice number, so the same e-invoice never makes two bills.</p>
    </div>
  );
}
