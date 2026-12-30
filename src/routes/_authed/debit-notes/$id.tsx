import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { deleteDebitNote, getDebitNote, saveDebitNote, supplierPurchases } from "@/lib/server/purchases";
import { useAuthoritativeQuery, storeCommittedDetail } from "@/lib/doc-refresh-client";
import { DOC_CHANGED_ELSEWHERE, draftKeepsLocalEdit, saveNotice } from "@/lib/doc-refresh";
import { formatCurrency } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { inclusiveVatPortion } from "@/lib/tax-options";
import { listPlaces, type PlaceRow } from "@/lib/server/places";
import { parsePrintOpts } from "@/lib/invoice-theme";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { DocMissingNotice } from "@/components/doc-ref-link";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { CompactNote, NotePartyRow, NoteTotals, useCompactForm } from "@/components/compact-note";
import { money } from "@/lib/money";
import { taxNameOf } from "@/lib/tax/meta";

export const Route = createFileRoute("/_authed/debit-notes/$id")({ component: Page });

function Page() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { can, settings } = useApp();
  const q = useAuthoritativeQuery(id, ["debit-note", id], () => getDebitNote({ data: { id } }));
  const d = q.data;
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [date, setDate] = useState("");
  const [purchaseId, setPurchaseId] = useState("");
  const [bills, setBills] = useState<Array<{ id: string; supplierInvNo?: string; total: number }>>([]);
  const [places, setPlaces] = useState<PlaceRow[]>([]);
  const [placeId, setPlaceId] = useState("");
  const [err, setErr] = useState("");
  const compact = useCompactForm();
  const savingRef = useRef(false);
  const acceptServer = useRef(false);
  const baseline = useRef("");
  const draftRef = useRef("");
  draftRef.current = JSON.stringify({ amount, reason, date, purchaseId, placeId });
  const [ok, setOk] = useState("");

  useEffect(() => {
    if (!d) return;
    const next = JSON.stringify({
      amount: String(d.amount),
      reason: d.reason,
      date: d.debitDate,
      purchaseId: d.purchaseId || "",
      placeId: d.placeOfSupplyId || "",
    });
    const keep = !acceptServer.current && draftKeepsLocalEdit({ baseline: baseline.current, current: draftRef.current, saving: false });
    acceptServer.current = false;
    if (keep) {
      setOk(DOC_CHANGED_ELSEWHERE);
      return;
    }
    setAmount(String(d.amount));
    setReason(d.reason);
    setDate(d.debitDate);
    setPurchaseId(d.purchaseId || "");
    setPlaceId(d.placeOfSupplyId || "");
    baseline.current = next;
    supplierPurchases({ data: { supplierId: d.supplierId } }).then(setBills).catch(() => {});
    listPlaces().then(setPlaces).catch(() => {});
  }, [d]);

  if (q.isError && !q.data) {
    return (
      <DocMissingNotice
        kind="DebitNote"
        message={q.error instanceof Error ? q.error.message : ""}
        backTo="/debit-notes"
        backLabel="Debit notes"
      />
    );
  }
  if (!q.editorReady || !d) return <div className="text-muted">Loading debit note…</div>;
  const showPlace = Boolean(settings?.place_of_supply) && parsePrintOpts(settings?.invoice_print_opts).showPlaceOfSupply === true;
  const typed = Number(amount) || 0;
  const storedPct = d.amount - d.vatAmount > 0.001 ? (d.vatAmount / (d.amount - d.vatAmount)) * 100 : 5;
  const vat = Math.abs(typed - d.amount) < 0.001
    ? d.vatAmount
    : inclusiveVatPortion(typed, Math.abs(storedPct - 5) < 0.05 ? 5 : storedPct);

  // Fix 858: each part is written once and used by the compact form of the PC and by the earlier form (Classic, phone)
  const save = async () => {
    if (savingRef.current) return;
    setErr("");
    const ok = await confirmTransactionSave("debit note");
    if (!ok) return;
    savingRef.current = true;
    try {
      const savedNote = await saveDebitNote({
        data: {
          id: d.id, debitNoteNo: d.debitNoteNo, supplierId: d.supplierId,
          purchaseId: purchaseId || null, amount: Number(amount) || 0, vatAmount: vat,
          debitDate: date, reason, chargeType: d.chargeType || "STOCK", ...(showPlace ? { placeOfSupplyId: placeId } : {}),
        },
      });
      acceptServer.current = true;
      const refreshed = await storeCommittedDetail(qc, {
        company: settings?.company_name || "",
        kind: "debit-note",
        id: d.id,
        load: () => getDebitNote({ data: { id: d.id } }),
      });
      setOk(saveNotice(`Debit note updated.${"vatNotice" in savedNote && savedNote.vatNotice ? ` ${savedNote.vatNotice}` : ""}`, !refreshed));
      setTimeout(() => nav({ to: "/debit-notes" }), 400);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
    finally { savingRef.current = false; }
  };
  const rowActions = <RowActions
          bindShortcuts
          printKind="debit-note"
          id={d.id}
          canEdit={false}
          canDelete={can("debitNotes", "delete")}
          onDelete={async () => {
            const pin = await confirmHiSecDelete(`Delete ${d.debitNoteNo}?`);
            if (!pin) return;
            await deleteDebitNote({ data: { id: d.id, hiSecPin: pin } });
            nav({ to: "/debit-notes" });
          }}
        />;
  const dateField = <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>;
  const billField = <Field label="Bill">
          <Select value={purchaseId} onChange={(e) => setPurchaseId(e.target.value)}>
            <option value="">Unallocated</option>
            {bills.map((i) => <option key={i.id} value={i.id}>{supplierBillLabel(i.supplierInvNo)}</option>)}
          </Select>
        </Field>;
  const reasonField = <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>;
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
  if (compact) return (
    <CompactNote title="Edit debit note" no={d.debitNoteNo} total={formatCurrency(typed)} actions={<><Button type="button" disabled={!can("debitNotes", "edit")} onClick={save}>Save</Button>{rowActions}</>}>
      {err && <Alert tone="danger">{err}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      <Card className="p-3 md:px-4 md:py-3" data-compact-head="">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,14rem)_10rem_minmax(0,16rem)] items-end gap-3">
          <Field label="Vendor"><Input readOnly value={`${d.supplierCode} · ${d.supplierName}`} /></Field>{billField}{dateField}{reasonField}
        </div>
        <NotePartyRow partyId={d.supplierId} vendor />
      </Card>
      <div className="grid items-start gap-4 md:grid-cols-2">
        <Card className="space-y-2 p-3 md:px-4 md:py-3"><Field label={`Amount (incl. ${taxNameOf()})`}><Input className="sm:max-w-xs" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>{placeField}</Card>
        <NoteTotals rows={[["Net amount", formatCurrency(money(typed - vat))], [taxNameOf(), formatCurrency(vat)]]} label="Debit total" total={formatCurrency(typed)} />
      </div>
    </CompactNote>
  );

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-2xl font-semibold">Edit debit note {d.debitNoteNo}</h1>
        {rowActions}
      </div>
      {err && <Alert tone="danger">{err}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      <Card className="grid gap-3 sm:grid-cols-2">
        <p className="sm:col-span-2 text-sm text-muted">{d.supplierCode} · {d.supplierName}</p>
        {dateField}
        {billField}
        <Field label="Amount (incl. VAT)"><Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        {reasonField}
        {placeField}
        <p className="sm:col-span-2 text-xs text-muted">VAT portion {formatCurrency(vat)}</p>
        <Button type="button" disabled={!can("debitNotes", "edit")} onClick={save}>Save</Button>
      </Card>
    </div>
  );
}
