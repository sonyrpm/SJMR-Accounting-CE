import { NewDocButton } from "@/components/new-doc-button";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { creditNoteInvoices, creditNoteReturnSource, saveCreditNote } from "@/lib/server/sales";
import { listCustomers } from "@/lib/server/masters";
import { formatCurrency, formatDate, localTodayISO } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { RowActions } from "@/components/row-actions";
import { EInvoicePanel } from "@/components/einvoice-button";
import { GstPortalBox } from "@/components/gst-portal-box";
import { creditReturnAmounts } from "@/lib/credit-note-entry";
import { documentRatePercent, inclusiveVatPortion } from "@/lib/tax-options";
import { listTaxRates } from "@/lib/server/tax-rates";
import { listPlaces } from "@/lib/server/places";
import { NextDocHint, useNextDocNo } from "@/components/next-doc-hint";
import { CompactNote, NotePartyRow, NoteTotals, useCompactForm } from "@/components/compact-note";
import { openPrintPreview } from "@/lib/print-preview";
import { Printer } from "lucide-react";
import { parsePrintOpts } from "@/lib/invoice-theme";
import { appendWhatsAppNote, queuePostedWhatsApp } from "@/lib/whatsapp-client";
import { useSaveGate } from "@/lib/save-hold";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { JobSelect, useJobChoices } from "@/components/job-picker";
import { childSearchFlag, locationKeepingChild } from "@/lib/ui-prefs";
import { partyListsOn } from "@/lib/party-lists";

export const Route = createFileRoute("/_authed/credit-notes/new")({
  validateSearch: (s: Record<string, unknown>): { child?: "1" } => ({ child: childSearchFlag(s.child) }),
  component: Page,
});
const errorText = (e: unknown) => e instanceof Error ? e.message : "Could not load the credit note. Please try again.";

function Page() {
  const nav = useNavigate(), { can, settings } = useApp(), jobs = useJobChoices(), gate = useSaveGate();
  const [customerId, setCustomerId] = useState(""), [customerSearch, setCustomerSearch] = useState("");
  const [invoiceId, setInvoiceId] = useState(""), [invoiceSearch, setInvoiceSearch] = useState(""), [page, setPage] = useState(0);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [amount, setAmount] = useState(""), [reason, setReason] = useState(""), [date, setDate] = useState(localTodayISO);
  const [placeId, setPlaceId] = useState(""), [jobId, setJobId] = useState("");
  const [err, setErr] = useState(""), [ok, setOk] = useState(""), [busy, setBusy] = useState(false);
  const [listOpen, setListOpen] = useState(false), compact = useCompactForm();
  const [saved, setSaved] = useState<{ id: string; creditNoteNo: string } | null>(null), saving = useRef(false);
  const customers = useQuery({ queryKey: ["credit-note-customers"], queryFn: () => listCustomers({ data: { q: "" } }), retry: false });
  const invoices = useQuery({ queryKey: ["credit-note-invoices", customerId, invoiceSearch, page], queryFn: () => creditNoteInvoices({ data: { customerId, q: invoiceSearch, page } }), enabled: Boolean(customerId) && !saved, retry: false });
  const source = useQuery({ queryKey: ["credit-note-return-source", customerId, invoiceId], queryFn: () => creditNoteReturnSource({ data: { customerId, invoiceId } }), enabled: Boolean(customerId && invoiceId) && !saved, retry: false });
  const next = useNextDocNo(compact && !saved ? "creditNote" : null);
  const places = useQuery({ queryKey: ["places"], queryFn: () => listPlaces(), retry: false });
  const rates = useQuery({ queryKey: ["credit-note-tax-rates"], queryFn: () => listTaxRates(), retry: false });
  const sourceDoc = source.data, itemized = Boolean(invoiceId && sourceDoc?.lines.length);
  const result = creditReturnAmounts(sourceDoc || null, quantities);
  const defaultRate = rates.data?.find(r => r.isDefault && r.isActive) || rates.data?.find(r => r.isActive);
  const tax = itemized ? result.tax : inclusiveVatPortion(Number(amount) || 0, sourceDoc ? documentRatePercent(sourceDoc.vatKind, sourceDoc.vatRatePct) : defaultRate?.rate || 0);
  const total = itemized ? result.total : Number(amount) || 0;
  const customer = customers.data?.find(c => c.id === customerId);
  const fmt = (n: number) => settings?.currency ? formatCurrency(n, settings.currency) : formatCurrency(n);
  const terms = customerSearch.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const choices = (customers.data || []).filter(c => terms.every(term => `${c.customer_code} ${c.name} ${c.phone1 || ""} ${c.phone2 || ""} ${c.email || ""} ${c.trn || ""} ${c.city || ""} ${c.address || ""}`.toLowerCase().includes(term)));
  const showPlace = Boolean(settings?.place_of_supply) && parsePrintOpts(settings?.invoice_print_opts).showPlaceOfSupply === true;
  const sourceReady = !invoiceId || Boolean(sourceDoc && !source.isFetching && !source.error);
  const valid = Boolean(customerId && reason.trim() && date && Number.isFinite(total) && total > 0 && sourceReady && !customers.error
    && (itemized ? result.items.length && !result.invalidQuantity && !result.exceedsCredit : !rates.isPending && !rates.error)
    && (!invoiceId || !sourceDoc || total <= sourceDoc.availableCredit + 0.0000001));
  useEffect(() => {
    if (!sourceDoc) return;
    setPlaceId(sourceDoc.placeOfSupplyId); setJobId(sourceDoc.jobId);
  }, [sourceDoc]);
  function pickCustomer(id: string) {
    if (id === customerId) return;
    setCustomerId(id); setInvoiceId(""); setInvoiceSearch(""); setPage(0); setQuantities({}); setAmount(""); setPlaceId(""); setJobId(""); setErr("");
  }
  function pickInvoice(id: string) {
    setListOpen(false); setInvoiceId(id === invoiceId ? "" : id); setQuantities({}); setAmount(""); setPlaceId(""); setJobId(""); setErr("");
  }
  async function issue(print = false) {
    if (saving.current || busy || saved || !valid || gate.hold) return;
    saving.current = true; setErr("");
    try {
      if (!await confirmTransactionSave(print ? "credit note and open Print preview" : "credit note")) return;
      setBusy(true);
      const value = await saveCreditNote({ data: {
        customerId, invoiceId: invoiceId || null, creditDate: date, amount: total, vatAmount: tax, reason, jobId,
        ...(itemized ? { items: result.items } : {}), ...(showPlace ? { placeOfSupplyId: placeId } : {}),
      } });
      setSaved(value); setOk(`Credit note ${value.creditNoteNo} saved${"vatNotice" in value && value.vatNotice ? `. ${value.vatNotice}` : ""}`); gate.afterSuccess();
      if (print) openPrintPreview("credit-note", value.id);
      void queuePostedWhatsApp({ docType: "credit_note", id: value.id, docNo: value.creditNoteNo, partyName: customer?.name || "", event: "posted" })
        .then(extra => { if (extra) setOk(prev => appendWhatsAppNote(prev, extra)); })
        .catch(() => setOk(prev => `${prev}. Check WhatsApp delivery in the message log.`));
    } catch (e) {
      setErr(errorText(e)); gate.afterError();
      if (invoiceId) await Promise.allSettled([source.refetch(), invoices.refetch()]);
    }
    finally { saving.current = false; setBusy(false); }
  }
  // Fix 858: each part is written once and used by the compact form of the PC and by the earlier form (Classic, phone)
  const customerField = <Field label="Customer"><SearchSelect items={choices} value={customerId} displayValue={customer ? `${customer.customer_code} · ${customer.name}` : ""} onChange={pickCustomer}
            onSearch={setCustomerSearch} searching={customers.isPending} searchError={customers.error ? errorText(customers.error) : ""}
            placeholder="Search name, code, phone, city, address, email or tax number" getLabel={c => `${c.customer_code} · ${c.name}`} getHint={c => [c.phone1, c.email].filter(Boolean).join(" · ")}
            getMeta={partyListsOn(settings, can("partyLists", "view")) ? c => `Balance ${fmt(c.balance)}` : undefined} /></Field>;
  const dateField = <Field label="Credit note date"><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>;
  const reasonField = <Field label="Reason · required"><Input value={reason} placeholder="Goods returned / price correction" onChange={e => setReason(e.target.value)} /></Field>;
  const placeField = showPlace && <Field label="Place of Supply"><Select value={placeId} onChange={e => setPlaceId(e.target.value)}><option value="">—</option>{(places.data || []).filter(p => p.isActive || p.id === placeId).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>;
  const jobField = jobs.enabled && <Field label="Job"><JobSelect jobs={jobs.jobs} value={jobId} onChange={setJobId} /></Field>;
  const invoiceSearchBox = <Input aria-label="Search customer invoices" className="sm:max-w-xs" placeholder="Search invoice number, date or amount" disabled={!customerId} value={invoiceSearch} onChange={e => { setInvoiceSearch(e.target.value); setPage(0); }} />;
  const invoiceTable = <div className="sjmr-credit-table-scroll"><table className="sjmr-credit-table" aria-label="Customer invoices"><thead><tr><th>Select</th><th>Invoice</th><th>Date</th><th>Total</th><th>Already credited</th><th>Available credit</th></tr></thead><tbody>
          {(invoices.data?.rows || []).map(inv => <tr key={inv.id} className={invoiceId === inv.id ? "is-selected" : ""}><td><input type="checkbox" aria-label={`Select invoice ${inv.invoiceNo}`} checked={invoiceId === inv.id} disabled={inv.availableCredit <= 0 || invoices.isFetching} onChange={() => pickInvoice(inv.id)} /></td><td><button type="button" className="text-primary" disabled={inv.availableCredit <= 0 || invoices.isFetching} onClick={() => pickInvoice(inv.id)}>{inv.invoiceNo}</button></td><td>{formatDate(inv.date)}</td><td>{fmt(inv.total)}</td><td>{fmt(inv.credited)}</td><td>{fmt(inv.availableCredit)}</td></tr>)}
        </tbody></table></div>;
  const itemsTable = itemized && sourceDoc && <div className="sjmr-credit-table-scroll"><table className="sjmr-credit-table" aria-label="Invoice return quantities"><thead><tr><th>Select</th><th>Description</th><th>Sold</th><th>Already returned</th><th>Available</th><th>Return now</th><th>Rate</th><th>Net amount</th><th>Tax</th></tr></thead><tbody>
          {sourceDoc.lines.map(line => { const qty = quantities[line.id] ?? 0, chosen = result.items.find(l => l.invoiceItemId === line.id), invalid = !Number.isFinite(qty) || qty < 0 || qty > line.availableQuantity + 0.0000001; return <tr key={line.id} className={qty > 0 ? "is-selected" : ""}>
            <td><input type="checkbox" aria-label={`Return item ${line.description}`} checked={qty > 0} disabled={line.availableQuantity <= 0 || source.isFetching} onChange={e => setQuantities(q => ({ ...q, [line.id]: e.target.checked ? line.availableQuantity : 0 }))} /></td>
            <td><strong>{line.description}</strong>{line.extraDesc && <p className="text-xs text-muted">{line.extraDesc}</p>}{line.unit && <p className="text-xs text-muted">{line.unit}</p>}</td><td>{line.quantity}</td><td>{line.returnedQuantity}</td><td>{line.availableQuantity}</td>
            <td><Input aria-label={`Return quantity for ${line.description}`} type="number" inputMode="decimal" min="0" max={line.availableQuantity} step="any" value={qty || ""} disabled={line.availableQuantity <= 0 || source.isFetching} aria-invalid={invalid} onChange={e => setQuantities(q => ({ ...q, [line.id]: e.target.value === "" ? 0 : Number(e.target.value) }))} />{invalid && <span className="text-xs text-danger" role="alert">Maximum {line.availableQuantity}</span>}</td>
            <td>{fmt(line.unitPrice)}</td><td>{fmt(chosen?.amount || 0)}</td><td>{fmt(chosen?.vatAmount || 0)}</td></tr>; })}
        </tbody></table></div>;
  const customersError = <>{customers.error && <Alert tone="danger">{errorText(customers.error)} <Button onClick={() => void customers.refetch()}>Retry customers</Button></Alert>}</>;
  const setupErrors = <>{places.error && showPlace && <Alert tone="danger">{errorText(places.error)}</Alert>}{jobs.error && <Alert tone="danger">{jobs.error}</Alert>}</>;
  const invoicesError = <>{invoices.error && <Alert tone="danger">{errorText(invoices.error)} <Button onClick={() => void invoices.refetch()}>Retry invoices</Button></Alert>}</>;
  const sourceState = <>{invoiceId && source.error && <Alert tone="danger">{errorText(source.error)} <Button onClick={() => void source.refetch()}>Reload return quantities</Button></Alert>}
      {invoiceId && source.isFetching && <p role="status" className="text-sm text-muted">Checking previous returns…</p>}</>;
  const itemsErrors = <>{result.invalidQuantity && <Alert tone="danger">Return quantities must be between zero and the available quantity.</Alert>}
        {result.exceedsCredit && <Alert tone="danger">These returns exceed the invoice's available credit. Reduce the quantities. The invoice cannot be over-credited.</Alert>}</>;
  const quantityButtons = <><div className="flex gap-2"><Button variant="ghost" onClick={() => setQuantities(Object.fromEntries((sourceDoc?.lines || []).map(l => [l.id, l.availableQuantity])))}>Select available</Button><Button variant="ghost" onClick={() => setQuantities({})}>Clear quantities</Button></div></>;
  const pageButtons = <><Button variant="secondary" disabled={page === 0 || invoices.isFetching} onClick={() => setPage(p => p - 1)}>Previous</Button><Button variant="secondary" disabled={!invoices.data?.hasMore || invoices.isFetching} onClick={() => setPage(p => p + 1)}>Next</Button></>;
  const amountField = <><Field label="Amount (incl. tax)"><Input className="sm:max-w-xs" type="number" min="0" step="any" value={amount} onChange={e => setAmount(e.target.value)} /></Field>{rates.error && <Alert tone="danger">{errorText(rates.error)}</Alert>}</>;
  const savedPanels = <>
    {saved ? <EInvoicePanel kind="credit-note" id={saved.id} /> : null}
    {saved ? <GstPortalBox kind="credit-note" id={saved.id} /> : null}
  </>;
  const invoiceState = <>{!customerId ? <p className="text-sm text-muted">Select a customer first.</p> : invoices.isFetching ? <p className="text-sm text-muted" role="status">Loading invoices…</p> : !invoices.data?.rows.length && !invoices.error ? <p className="text-sm text-muted">No matching invoices.</p> : null}</>;
  if (compact) return <CompactNote title={saved ? "Credit note" : "New credit note"} no={saved?.creditNoteNo || next.no || "Auto"} total={fmt(total)} actions={<>
      <Button type="button" disabled={busy || gate.hold || Boolean(saved) || !valid || !can("creditNotes", "add")} onClick={() => void issue()}>{busy ? "Saving…" : saved ? "Saved" : "Issue credit note"}</Button>
      {saved ? <RowActions printKind="credit-note" id={saved.id} pdfNo={saved.creditNoteNo} pdfName={customer?.name || ""} bindShortcuts /> : <Button type="button" variant="secondary" data-save-print="" disabled={busy || gate.hold || !valid || !can("creditNotes", "add")} onClick={() => void issue(true)}><Printer className="h-4 w-4" /> Issue &amp; Print</Button>}
      <Button variant="secondary" disabled={busy} onClick={() => nav({ href: locationKeepingChild("/credit-notes") })}>List</Button>
      <NewDocButton to="/credit-notes/new" disabled={busy} />
    </>}>
    {err && <Alert tone="danger">{err}</Alert>}{ok && <Alert tone="success">{ok}</Alert>}
    {savedPanels}
    {customersError}
    <fieldset disabled={busy || Boolean(saved) || !can("creditNotes", "add")} className="min-w-0 space-y-3">
      <Card className="p-3 md:px-4 md:py-3" data-compact-head="">
        <div className="grid grid-cols-[minmax(0,1fr)_10rem_minmax(0,18rem)] items-end gap-3"><div className="min-w-0">{customerField}</div>{dateField}{reasonField}</div>
        <NotePartyRow partyId={customerId}><div className="ml-auto flex flex-wrap items-center gap-3" data-inline-fields="">{placeField}{jobField}</div></NotePartyRow>
        {setupErrors}
      </Card>
      <Card className="p-3 md:px-4 md:py-3">
        {invoiceId && sourceDoc && !listOpen ? <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-chosen-invoice="">
          <span className="text-muted">Against invoice</span><b className="font-semibold">{sourceDoc.invoiceNo}</b><span>{formatDate(sourceDoc.date)}</span><span>Total {fmt(sourceDoc.total)}</span>{sourceDoc.credited > 0 ? <span>Already credited {fmt(sourceDoc.credited)}</span> : null}
          <span className="rounded-lg bg-sunken/60 px-2 py-1 text-xs">Available credit <b className="font-semibold">{fmt(sourceDoc.availableCredit)}</b></span>
          <span className="ml-auto" /><button type="button" className="text-[13px] font-medium text-primary hover:underline" onClick={() => setListOpen(true)}>Change invoice</button><button type="button" className="text-[13px] font-medium text-primary hover:underline" onClick={() => pickInvoice(invoiceId)}>Clear invoice</button>
        </div> : !customerId ? <p className="text-sm text-muted">Choose the customer to see the invoices. Without an invoice the credit stays unallocated.</p> : <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3"><h2 className="text-sm font-semibold">Select invoice</h2><span className="text-xs text-muted">Optional. One invoice for each credit note.</span><span className="ml-auto" /><div className="w-72 max-w-full">{invoiceSearchBox}</div>{pageButtons}</div>
          {invoicesError}{invoiceTable}{invoiceState}
        </div>}
      </Card>
      {sourceState}
      {itemized && sourceDoc && <Card className="space-y-2 p-3 md:px-4 md:py-3"><div className="flex flex-wrap items-center gap-3"><h2 className="text-sm font-semibold">Items to return</h2><span className="text-xs text-muted">Tick an item or enter a quantity.</span><span className="ml-auto" />{quantityButtons}</div>{itemsTable}{itemsErrors}</Card>}
      <div className="grid items-start gap-4 md:grid-cols-2">
        {!itemized && sourceReady ? <Card className="p-3 md:px-4 md:py-3">{amountField}</Card> : <p className="px-1 text-xs text-muted">Saved amounts and remaining quantities are checked again before posting.</p>}
        <NoteTotals rows={[["Net amount", fmt(itemized ? result.net : total - tax)], ["Tax", fmt(tax)], ...(itemized && result.round !== 0 ? [["Round-off", fmt(result.round)] as [string, string]] : [])]} label="Credit total" total={fmt(total)} />
      </div>
    </fieldset>
  </CompactNote>;
  return <div className="sjmr-credit-note-form mx-auto space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="font-display text-2xl font-semibold">{saved ? `Credit note ${saved.creditNoteNo}` : "New credit note"}</h1><p className="text-sm text-muted">Select one invoice, then choose the quantities to return.</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={busy || gate.hold || Boolean(saved) || !valid || !can("creditNotes", "add")} onClick={() => void issue()}>{busy ? "Saving…" : saved ? "Saved" : "Issue credit note"}</Button>
        {saved ? <RowActions printKind="credit-note" id={saved.id} pdfNo={saved.creditNoteNo} pdfName={customer?.name || ""} bindShortcuts /> : <><Button variant="secondary" disabled>Print</Button><Button variant="secondary" disabled>PDF</Button></>}
        <Button variant="secondary" disabled={busy} onClick={() => nav({ href: locationKeepingChild("/credit-notes") })}>List</Button>
        <NewDocButton to="/credit-notes/new" disabled={busy} />
      </div>
    </header>
    {err && <Alert tone="danger">{err}</Alert>}{ok && <Alert tone="success">{ok}</Alert>}
    {savedPanels}
    {customersError}
    <fieldset disabled={busy || Boolean(saved) || !can("creditNotes", "add")} className="min-w-0 space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3"><h2 className="font-semibold">Customer</h2>
          {customerField}
          {customer ? <div className="rounded-md bg-surface-muted p-3 text-sm"><strong>{customer.name}</strong><p>{customer.customer_code}{customer.phone1 ? ` · ${customer.phone1}` : ""}</p>{customer.address && <p>{customer.address}</p>}</div> : <p className="text-sm text-muted">Choose a customer to see their invoices.</p>}
        </Card>
        <Card className="grid content-start gap-3 sm:grid-cols-2"><div className="sm:col-span-2"><NextDocHint kind="creditNote" label="Next credit note" /></div>
          {dateField}
          {reasonField}
          {placeField}
          {jobField}
          {setupErrors}
        </Card>
      </div>
      <Card className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">Select invoice</h2><p className="text-xs text-muted">One invoice per credit note. Available credit includes earlier credit notes, even when the invoice was paid.</p></div>
        {invoiceSearchBox}
      </div>
        {invoicesError}
        {invoiceTable}
        {invoiceState}
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm">{invoiceId ? sourceDoc ? `Selected: ${sourceDoc.invoiceNo} · Available credit ${fmt(sourceDoc.availableCredit)}` : "Loading selected invoice…" : "No invoice selected · unallocated credit"}</p><div className="flex gap-2"><Button variant="ghost" disabled={!invoiceId} onClick={() => pickInvoice(invoiceId)}>Clear invoice</Button>{pageButtons}</div></div>
      </Card>
      {sourceState}
      {itemized && sourceDoc && <Card className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-semibold">Items to return</h2><p className="text-xs text-muted">Tick an item or enter a quantity. Available = sold minus earlier returns.</p></div>{quantityButtons}</div>
        {itemsTable}
        {itemsErrors}
      </Card>}
      {!itemized && sourceReady && <Card className="space-y-3"><h2 className="font-semibold">Credit amount</h2>{amountField}</Card>}
      <Card><div className="sjmr-credit-totals"><div><span>Net amount</span><strong>{fmt(itemized ? result.net : total - tax)}</strong></div><div><span>Tax</span><strong>{fmt(tax)}</strong></div>{itemized && result.round !== 0 && <div><span>Round-off</span><strong>{fmt(result.round)}</strong></div>}<div className="text-lg"><span>Credit total</span><strong>{fmt(total)}</strong></div></div><p className="mt-3 text-xs text-muted">Saved amounts and remaining quantities are checked again before posting. Print and PDF become available after saving.</p></Card>
    </fieldset>
  </div>;
}
