import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { creditNoteReturnSource, customerInvoices, deleteCreditNote, getCreditNote, saveCreditNote } from "@/lib/server/sales";
import type { CreditReturnSource } from "@/lib/credit-note-entry";
import { inclusiveReturn, netUnitPrice } from "@/lib/incl-vat-split";
import { SearchSelect } from "@/components/search-select";
import { useAuthoritativeQuery, storeCommittedDetail } from "@/lib/doc-refresh-client";
import { DOC_CHANGED_ELSEWHERE, draftKeepsLocalEdit, saveNotice } from "@/lib/doc-refresh";
import { formatCurrency } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { inclusiveVatPortion } from "@/lib/tax-options";
import { listPlaces, type PlaceRow } from "@/lib/server/places";
import { parsePrintOpts } from "@/lib/invoice-theme";
import { askHiSecPin, confirmHiSecDelete } from "@/lib/hi-sec";
import { verifyHiSecPin } from "@/lib/server/hi-sec";
import { money } from "@/lib/money";
import { appendWhatsAppNote, queuePostedWhatsApp } from "@/lib/whatsapp-client";
import { DocMissingNotice } from "@/components/doc-ref-link";
import { EInvoicePanel } from "@/components/einvoice-button";
import { GstPortalBox } from "@/components/gst-portal-box";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { CompactNote, NotePartyRow, NoteTotals, useCompactForm } from "@/components/compact-note";

export const Route = createFileRoute("/_authed/credit-notes/$id")({ component: Page });

function Page() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { can, settings } = useApp();
  const q = useAuthoritativeQuery(id, ["credit-note", id], () => getCreditNote({ data: { id } }));
  const d = q.data;
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [date, setDate] = useState("");
  const [invoiceId, setInvoiceId] = useState("");
  const [invoices, setInvoices] = useState<Array<{ id: string; invoiceNo: string; total: number }>>([]);
  const [places, setPlaces] = useState<PlaceRow[]>([]);
  const [placeId, setPlaceId] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [editing, setEditing] = useState(false);
  const compact = useCompactForm();
  const [returnSource, setReturnSource] = useState<CreditReturnSource | null>(null);
  const editPin = useRef("");
  const [items, setItems] = useState<NonNullable<typeof d>["items"]>([]);
  const [notes, setNotes] = useState("");
  const savingRef = useRef(false);
  const acceptServer = useRef(false);
  const baseline = useRef("");
  const draftRef = useRef("");
  draftRef.current = JSON.stringify({ amount, reason, date, invoiceId, placeId, items, notes });

  useEffect(() => { editPin.current = ""; setEditing(false); }, [id]);

  useEffect(() => {
    if (!d) return;
    const next = JSON.stringify({
      amount: String(d.amount),
      reason: d.reason,
      date: d.creditDate,
      invoiceId: d.invoiceId || "",
      placeId: d.placeOfSupplyId || "",
      items: d.items,
      notes: d.notes,
    });
    const keep = !acceptServer.current && draftKeepsLocalEdit({ baseline: baseline.current, current: draftRef.current, saving: false });
    acceptServer.current = false;
    if (keep) {
      setOk(DOC_CHANGED_ELSEWHERE);
      return;
    }
    setAmount(String(d.amount));
    setReason(d.reason);
    setDate(d.creditDate);
    setInvoiceId(d.invoiceId || "");
    setPlaceId(d.placeOfSupplyId || "");
    setItems(d.items);
    setNotes(d.notes);
    baseline.current = next;
    customerInvoices({ data: { customerId: d.customerId } }).then(setInvoices).catch(() => {});
    listPlaces().then(setPlaces).catch(() => {});
  }, [d]);

  if (q.isError && !q.data) {
    return (
      <DocMissingNotice
        kind="CreditNote"
        message={q.error instanceof Error ? q.error.message : ""}
        backTo="/credit-notes"
        backLabel="Credit notes"
      />
    );
  }
  if (!q.editorReady || !d) return <div className="text-muted">Loading credit note…</div>;
  const showPlace = Boolean(settings?.place_of_supply) && parsePrintOpts(settings?.invoice_print_opts).showPlaceOfSupply === true;
  const typed = Number(amount) || 0;
  const storedPct = d.amount - d.vatAmount > 0.001 ? (d.vatAmount / (d.amount - d.vatAmount)) * 100 : 5;
  const vat = Math.abs(typed - d.amount) < 0.001
    ? d.vatAmount
    : inclusiveVatPortion(typed, Math.abs(storedPct - 5) < 0.05 ? 5 : storedPct);
  const itemized = items.some((line) => line.itemId || line.invoiceItemId);
  const available = (line: typeof items[number]) => returnSource?.lines.find(source => source.id === line.invoiceItemId)?.availableQuantity ?? line.quantity;
  const invalidReturn = items.some(line => !Number.isFinite(line.quantity) || line.quantity < 0 || line.quantity > available(line) + 0.0000001);
  const exceedsCredit = Boolean(returnSource && typed > returnSource.availableCredit + 0.0000001);
  const shownVat = itemized ? money(items.reduce((sum, line) => sum + line.vatAmount, 0)) : vat;
  const changeItem = (index: number, quantity: number) => {
    const original = d.items[index];
    const source = returnSource?.lines.find((line) => line.id === original.invoiceItemId);
    const part = source?.inclusive && quantity !== original.quantity
      ? inclusiveReturn(source.amount, source.vatAmount, quantity, source.quantity, source.credited)
      : null;
    const next = items.map((line, i) => i === index ? {
      ...line, quantity,
      amount: part ? part.net : money(original.amount * quantity / original.quantity),
      vatAmount: part ? part.vat : money(original.vatAmount * quantity / original.quantity),
      unitPrice: part ? netUnitPrice(part.net, quantity) : original.unitPrice,
    } : line);
    setItems(next);
    const gross = money(next.reduce((sum, line) => sum + line.amount + line.vatAmount, 0));
    const originalGross = d.amount - d.roundOffAmount;
    const round = originalGross > 0 ? money(d.roundOffAmount * gross / originalGross) : 0;
    setAmount(String(money(gross + round)));
  };

  // Fix 858: each part is written once and used by the compact form of the PC and by the earlier form (Classic, phone)
  const save = async () => {
    if (savingRef.current) return;
    setErr("");
    const ok = await confirmTransactionSave("credit note");
    if (!ok) return;
    savingRef.current = true;
    try {
      const savedNote = await saveCreditNote({
        data: {
          id: d.id, creditNoteNo: d.creditNoteNo, customerId: d.customerId,
          invoiceId: invoiceId || null, amount: Number(amount) || 0, vatAmount: shownVat,
          ...(itemized ? { items: items.filter((line) => line.quantity > 0) } : {}),
          notes, hiSecPin: editPin.current,
          creditDate: date, reason, ...(showPlace ? { placeOfSupplyId: placeId } : {}),
        },
      });
      acceptServer.current = true;
      editPin.current = "";
      setEditing(false);
      const refreshed = await storeCommittedDetail(qc, {
        company: settings?.company_name || "",
        kind: "credit-note",
        id: d.id,
        load: () => getCreditNote({ data: { id: d.id } }),
      });
      setOk(saveNotice(`Credit note updated.${"vatNotice" in savedNote && savedNote.vatNotice ? ` ${savedNote.vatNotice}` : ""}`, !refreshed));
      void queuePostedWhatsApp({
        docType: "credit_note",
        id: d.id,
        docNo: d.creditNoteNo,
        partyName: d.customerName,
        event: "edited",
      }).then((extra) => {
        if (extra) setOk((prev) => appendWhatsAppNote(prev, extra));
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
      if (d.invoiceId) void creditNoteReturnSource({ data: { customerId: d.customerId, invoiceId: d.invoiceId, editId: d.id } }).then(setReturnSource).catch(() => {});
    }
    finally { savingRef.current = false; }
  };
  const startEdit = async () => {
    setErr("");
    const pin = await askHiSecPin(`Edit credit note ${d.creditNoteNo}`);
    if (!pin) return;
    try {
      await verifyHiSecPin({ data: { pin } });
      setReturnSource(d.invoiceId ? await creditNoteReturnSource({ data: { customerId: d.customerId, invoiceId: d.invoiceId, editId: d.id } }) : null);
      editPin.current = pin;
      setEditing(true);
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not unlock credit note"); }
  };
  const rowActions = <RowActions
          bindShortcuts
          explainUnsaved={editing && draftRef.current !== baseline.current}
          printKind="credit-note"
          id={d.id}
          pdfNo={d.creditNoteNo}
          pdfName={d.customerName}
          canEdit={false}
          canDelete={can("creditNotes", "delete")}
          onDelete={async () => {
            const pin = await confirmHiSecDelete(`Delete ${d.creditNoteNo}?`);
            if (!pin) return;
            await deleteCreditNote({ data: { id: d.id, hiSecPin: pin } });
            nav({ to: "/credit-notes" });
          }}
        />;
  const customerField = <Field label="Customer"><SearchSelect disabled items={[{ id: d.customerId, name: `${d.customerCode} · ${d.customerName}` }]} value={d.customerId} getLabel={c => c.name} onChange={() => {}} /></Field>;
  const dateField = <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>;
  const invoiceField = <Field label="Invoice">
          <Select value={invoiceId} disabled={itemized} onChange={(e) => setInvoiceId(e.target.value)}>
            <option value="">Unallocated</option>
            {invoices.map((i) => <option key={i.id} value={i.id}>{i.invoiceNo}</option>)}
          </Select>
        </Field>;
  const amountField = <Field label="Amount (incl. tax)"><Input type="number" value={amount} disabled={itemized} onChange={(e) => setAmount(e.target.value)} /></Field>;
  const reasonField = <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>;
  const notesField = <Field label="Notes"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>;
  const placeField = showPlace ? (
          <Field label="Place of Supply">
            <Select value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
              <option value="">—</option>
              {places.filter((p) => p.isActive || p.id === placeId).map((p) => (
                <option key={p.id} value={p.id}>{p.code ? `${p.name} (${p.code})` : p.name}</option>
              ))}
            </Select>
          </Field>
        ) : null;
  const itemsTable = <table className="sjmr-credit-table">
            <thead><tr><th>Description</th><th>Sold</th><th>Other returns</th><th>Available for this note</th><th>Return quantity</th><th>Rate</th><th>Amount</th></tr></thead>
            <tbody>{items.map((line, index) => <tr key={line.id}>
              <td>{line.description}{line.extraDesc ? <div className="text-xs text-muted">{line.extraDesc}</div> : null}</td>
              <td>{returnSource?.lines.find(source => source.id === line.invoiceItemId)?.quantity ?? "—"}</td>
              <td>{returnSource?.lines.find(source => source.id === line.invoiceItemId)?.returnedQuantity ?? "—"}</td>
              <td>{returnSource ? available(line) : "—"}</td>
              <td><Input aria-label={`Return quantity for ${line.description}`} type="number" min="0" max={available(line)} step="any" value={line.quantity} aria-invalid={line.quantity < 0 || line.quantity > available(line)} onChange={(e) => changeItem(index, Number(e.target.value))} /></td>
              <td className="text-right">{formatCurrency(line.unitPrice)}</td><td className="text-right">{formatCurrency(line.amount)}</td>
            </tr>)}</tbody>
          </table>;
  const returnAlerts = <>{invalidReturn && <Alert tone="danger">Return quantities cannot exceed the quantity available for this note.</Alert>}
        {exceedsCredit && <Alert tone="danger">This amount exceeds the invoice's available credit.</Alert>}</>;
  if (compact) return (
    <CompactNote title={editing ? "Edit credit note" : "Credit note"} no={d.creditNoteNo} total={formatCurrency(typed)} actions={<>
      {editing ? <Button type="button" disabled={!can("creditNotes", "edit") || invalidReturn || exceedsCredit} onClick={save}>Save</Button> : can("creditNotes", "edit") ? <Button type="button" onClick={startEdit}>Edit</Button> : null}
      {rowActions}
    </>}>
      {err && <Alert tone="danger">{err}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      {!editing ? <EInvoicePanel kind="credit-note" id={d.id} /> : null}
      {!editing ? <GstPortalBox kind="credit-note" id={d.id} /> : null}
      <fieldset disabled={!editing} className="min-w-0 space-y-3">
        <Card className="p-3 md:px-4 md:py-3" data-compact-head="">
          <div className="grid grid-cols-[minmax(0,1fr)_11rem_10rem_minmax(0,16rem)] items-end gap-3"><div className="min-w-0">{customerField}</div>{invoiceField}{dateField}{reasonField}</div>
          <NotePartyRow partyId={d.customerId} />
        </Card>
        {itemized ? <Card className="p-3 md:p-3"><div className="sjmr-credit-table-scroll">{itemsTable}</div></Card> : null}
        {returnAlerts}
        <div className="grid items-start gap-4 md:grid-cols-2">
          <Card className="space-y-2 p-3 md:px-4 md:py-3">{itemized ? null : amountField}{notesField}{placeField}</Card>
          <NoteTotals rows={[["Net amount", formatCurrency(money(typed - shownVat))], ["Tax", formatCurrency(shownVat)]]} label="Credit total" total={formatCurrency(typed)} />
        </div>
      </fieldset>
    </CompactNote>
  );

  return (
    <div className="sjmr-credit-note-form mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-2xl font-semibold">Edit credit note {d.creditNoteNo}</h1>
        {!editing && can("creditNotes", "edit") ? <Button type="button" onClick={startEdit}>Edit</Button> : null}
        {rowActions}
      </div>
      {err && <Alert tone="danger">{err}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      {!editing ? <EInvoicePanel kind="credit-note" id={d.id} /> : null}
      {!editing ? <GstPortalBox kind="credit-note" id={d.id} /> : null}
      <Card className="grid gap-3 sm:grid-cols-2">
        <fieldset disabled={!editing} className="contents">
        <div className="sm:col-span-2">{customerField}</div>
        {dateField}
        {invoiceField}
        {amountField}
        {reasonField}
        {itemized ? <div className="sm:col-span-2 sjmr-credit-table-scroll">
          {itemsTable}
        </div> : null}
        {returnAlerts}
        {notesField}
        {placeField}
        <p className="sm:col-span-2 text-xs text-muted">Tax portion {formatCurrency(shownVat)}</p>
        <Button type="button" disabled={!can("creditNotes", "edit") || invalidReturn || exceedsCredit} onClick={save}>Save</Button>
        </fieldset>
      </Card>
    </div>
  );
}

