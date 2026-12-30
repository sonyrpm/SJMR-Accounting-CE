import { ResizableListTable } from "@/components/list-column-resize";
import { Money } from "@/components/money";
import { createFileRoute } from "@tanstack/react-router";
import { balanceText, labelWithBalance, partyListsOn } from "@/lib/party-lists";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { deleteDebitNote, getPurchase, listDebitNotes, saveDebitNote, supplierPurchases } from "@/lib/server/purchases";
import { listSuppliers } from "@/lib/server/masters";
import { formatCurrency, formatDate, localTodayISO } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { taxNameOf } from "@/lib/tax/meta";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath } from "@/lib/doc-window";
import { money } from "@/lib/money";
import { inclusiveVatPortion } from "@/lib/tax-options";
import { noteDocPercent } from "@/lib/note-vat";
import { listTaxRates } from "@/lib/server/tax-rates";
import { listPlaces, type PlaceRow } from "@/lib/server/places";
import { NextDocHint, useNextDocNo } from "@/components/next-doc-hint";
import { CompactNote, NotePartyRow, NoteTotals, useCompactForm } from "@/components/compact-note";
import { SearchSelect } from "@/components/search-select";
import { openPrintPreview } from "@/lib/print-preview";
import { Printer } from "lucide-react";
import { parsePrintOpts } from "@/lib/invoice-theme";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { useSaveGate } from "@/lib/save-hold";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { JobSelect, useJobChoices } from "@/components/job-picker";
import { DataList, useListSort } from "@/components/data-list";
import { supplierBillLabel } from "@/lib/supplier-bill";

export const Route = createFileRoute("/_authed/debit-notes/")({ component: Page });

function Page() {
  const { can, settings } = useApp();
  const jobs = useJobChoices();
  const [noteQ, setNoteQ] = useState("");
  const { sortKey, sortDir, onSort } = useListSort("debit-notes");
  const list = useQuery({ queryKey: ["debit-notes", noteQ, sortKey, sortDir], queryFn: () => listDebitNotes({ data: { q: noteQ, sortBy: sortKey, sortDir } }) });
  const [supplierId, setSupplierId] = useState("");
  const [purchaseId, setPurchaseId] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [vendors, setVendors] = useState<Array<{ id: string; name: string; supplier_code: string; balance?: number }>>([]);
  const [bills, setBills] = useState<Array<{ id: string; supplierInvNo?: string; purchaseNo?: string; total: number }>>([]);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);
  const compact = useCompactForm(), next = useNextDocNo(compact ? "debitNote" : null), taxName = taxNameOf();
  const [date, setDate] = useState(localTodayISO);
  const gate = useSaveGate();
  const [billItems, setBillItems] = useState<Array<{ id: string; itemId: string | null; description: string; extraDesc: string; quantity: number; unitPrice: number; amount: number; vatAmount: number; retQty: number }>>([]);
  const [jobId, setJobId] = useState("");
  const [defaultPct, setDefaultPct] = useState(5);
  const [sourcePct, setSourcePct] = useState<number | null>(null);
  const [places, setPlaces] = useState<PlaceRow[]>([]);
  const [placeId, setPlaceId] = useState("");
  const showPlace = Boolean(settings?.place_of_supply) && parsePrintOpts(settings?.invoice_print_opts).showPlaceOfSupply === true;

  useEffect(() => {
    listSuppliers({ data: { q: "" } }).then(setVendors).catch(() => {});
    listTaxRates().then((rows) => {
      const def = rows.find((r) => r.isDefault && r.isActive) || rows.find((r) => r.isActive);
      if (def) setDefaultPct(def.rate);
    }).catch(() => {});
    listPlaces().then(setPlaces).catch(() => {});
  }, []);

  const vatPct = sourcePct == null ? defaultPct : sourcePct;
  // Fix 350: the returned bill lines. Stock leaves (and each line's own tax applies) only while the amount is exactly these lines;
  // an amount typed by hand is a price correction and moves no stock.
  const prorate = (x: { quantity: number; retQty: number }, v: number) => (x.quantity ? (v / x.quantity) * x.retQty : 0);
  const returnLines = billItems.filter((x) => x.itemId && x.retQty > 0).map((x) => ({
    itemId: x.itemId as string, description: x.description, quantity: x.retQty, unitPrice: x.unitPrice, amount: money(prorate(x, x.amount)), vatAmount: money(prorate(x, x.vatAmount)),
  }));
  const linesTotal = money(returnLines.reduce((s, l) => s + l.amount + l.vatAmount, 0));
  const byLines = returnLines.length > 0 && Math.abs((Number(amount) || 0) - linesTotal) < 0.01;
  const vat = byLines ? money(returnLines.reduce((s, l) => s + l.vatAmount, 0)) : inclusiveVatPortion(Number(amount) || 0, vatPct);

  // Fix 858: each part is written once and used by the compact form of the PC and by the earlier form (Classic, phone)
  const pickVendor = async (id: string) => {
    setSupplierId(id); setPurchaseId(""); setSourcePct(null); setPlaceId("");
    if (compact) { setBillItems([]); setAmount(""); setBills([]); }
    if (id) setBills(await supplierPurchases({ data: { supplierId: id } }));
  };
  const changeReturn = (id: string, retQty: number) => {
    const next = billItems.map((x) => x.id === id ? { ...x, retQty } : x);
    setBillItems(next);
    const sub = next.reduce((s, x) => s + (x.quantity ? (x.amount / x.quantity) * x.retQty : 0), 0);
    const vat = next.reduce((s, x) => s + (x.quantity ? (x.vatAmount / x.quantity) * x.retQty : 0), 0);
    setAmount(String(money(sub + vat)));
  };
  const billField = <Field label="Bill">
            <Select value={purchaseId} onChange={async (e) => {
              setPurchaseId(e.target.value);
              const inv = bills.find((i) => i.id === e.target.value);
              if (inv) setAmount(String(inv.total));
              if (e.target.value) {
                try {
                  const doc = await getPurchase({ data: { id: e.target.value } });
                  setBillItems(doc.items.map((it) => ({
                    id: it.id,
                    itemId: it.itemId || null,
                    description: it.description,
                    extraDesc: it.extraDesc || "",
                    quantity: it.quantity,
                    unitPrice: it.unitPrice,
                    amount: it.amount,
                    vatAmount: it.vatAmount,
                    retQty: it.quantity,
                  })));
                  const tagged = [...new Set(doc.items.map((it) => it.jobId).filter(Boolean))];
                  setJobId(tagged.length === 1 ? String(tagged[0]) : "");
                  setSourcePct(noteDocPercent({ vatKind: doc.vatKind, vatRatePct: doc.vatRatePct, net: money(doc.subtotal - doc.discount), vat: doc.vatAmount }));
                } catch {
                  setBillItems([]);
                }
              } else {
                setBillItems([]);
                setSourcePct(null);
              }
            }} disabled={!supplierId}>
              <option value="">Select bill</option>
              {bills.map((i) => <option key={i.id} value={i.id}>{supplierBillLabel(i.supplierInvNo)}</option>)}
            </Select>
          </Field>;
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
  const jobField = jobs.enabled ? (
            <Field label="Job">
              <JobSelect jobs={jobs.jobs} value={jobId} onChange={setJobId} />
            </Field>
          ) : null;
  const issue = async (print = false) => {
    if (busy) return;
    setErr("");
    if (!await confirmTransactionSave(print ? "debit note and open Print preview" : "debit note")) return;
    setBusy(true);
    try {
      const r = await saveDebitNote({ data: { supplierId, purchaseId: purchaseId || null, amount: Number(amount), vatAmount: vat, reason, chargeType: "STOCK", jobId, ...(byLines ? { items: returnLines } : {}), ...(showPlace ? { placeOfSupplyId: placeId } : {}), ...(compact ? { debitDate: date } : {}) } });
      setOk(`Debit note ${r.debitNoteNo} saved${"vatNotice" in r && r.vatNotice ? `. ${r.vatNotice}` : ""}`);
      gate.afterSuccess();
      setPurchaseId(""); setBillItems([]); setSourcePct(null); setAmount(""); setReason(""); setJobId(""); // ready for the next note, so a second press cannot issue the same one again; the vendor stays
      if (print) openPrintPreview("debit-note", r.id);
      void list.refetch();
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
    finally { setBusy(false); }
  };
  const entry = compact ? (
    <CompactNote wide title="New debit note" no={next.no || "Auto"} total={formatCurrency(Number(amount) || 0)} actions={<>
      <Button type="button" disabled={busy || gate.hold || !supplierId || !(Number(amount) > 0)} onClick={() => void issue()}>{busy ? "Saving…" : "Issue debit note"}</Button>
      <Button type="button" variant="secondary" data-save-print="" disabled={busy || gate.hold || !supplierId || !(Number(amount) > 0)} onClick={() => void issue(true)}><Printer className="h-4 w-4" /> Issue &amp; Print</Button>
    </>}>
      {err && <Alert tone="danger">{err}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      <Card className="p-3 md:px-4 md:py-3" data-compact-head="">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,14rem)_10rem_minmax(0,16rem)] items-end gap-3">
          <Field label="Vendor">
            <SearchSelect items={vendors} value={supplierId} onChange={(id) => void pickVendor(id)} placeholder="Search vendor name, code, phone, city or address" getLabel={(v) => `${v.supplier_code} · ${v.name}`} getMeta={partyListsOn(settings, can("partyLists", "view")) ? (v) => `Balance ${balanceText(v.balance)}` : undefined} />
          </Field>
          {billField}
          <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Reason"><Input value={reason} placeholder="Goods returned / price correction" onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
        <NotePartyRow partyId={supplierId} vendor><div className="ml-auto flex flex-wrap items-center gap-3" data-inline-fields="">{placeField}{jobField}</div></NotePartyRow>
      </Card>
      {billItems.length ? (
        <Card className="space-y-2 p-3 md:px-4 md:py-3">
          <h2 className="text-sm font-semibold">Items to return</h2>
          <div className="sjmr-credit-table-scroll"><table className="sjmr-credit-table" aria-label="Bill return quantities">
            <thead><tr><th>Item</th><th>Bought</th><th>Return now</th><th>Rate</th><th>Net amount</th><th>{taxName}</th></tr></thead>
            <tbody>{billItems.map((it) => (
              <tr key={it.id} className={it.retQty > 0 ? "is-selected" : ""}>
                <td><strong>{it.description}</strong>{it.extraDesc ? <span className="text-xs text-muted"> ({it.extraDesc})</span> : null}</td><td>{it.quantity}</td>
                <td><Input aria-label={`Return quantity for ${it.description}`} type="number" min={0} step="any" value={it.retQty} onChange={(e) => changeReturn(it.id, Number(e.target.value))} /></td>
                <td>{formatCurrency(it.unitPrice)}</td><td>{formatCurrency(money(prorate(it, it.amount)))}</td><td>{formatCurrency(money(prorate(it, it.vatAmount)))}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </Card>
      ) : null}
      <div className="grid items-start gap-4 md:grid-cols-2">
        <Card className="p-3 md:px-4 md:py-3">
          <Field label={`Amount (incl. ${taxName})`}><Input className="sm:max-w-xs" type="number" min={0} step="any" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          {billItems.length ? <p className="mt-2 text-xs text-muted">{byLines ? "The returned quantities above leave stock." : "The amount is not the returned items, so this is a price correction and no stock is moved."}</p> : null}
        </Card>
        <NoteTotals rows={[["Net amount", formatCurrency(money((Number(amount) || 0) - vat))], [taxName, formatCurrency(vat)]]} label="Debit total" total={formatCurrency(Number(amount) || 0)} />
      </div>
    </CompactNote>
  ) : null;

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-semibold">Debit notes</h1>
      <p className="text-sm text-muted">Purchase returns. Posts Dr Accounts Payable, Cr Inventory / purchases, Cr Input VAT.</p>
      {can("debitNotes", "add") && (entry ?? (
        <Card className="grid gap-3 md:grid-cols-2">
          {err && <div className="md:col-span-2"><Alert tone="danger">{err}</Alert></div>}
          {ok && <div className="md:col-span-2"><Alert tone="success">{ok}</Alert></div>}
          <div className="md:col-span-2"><NextDocHint kind="debitNote" label="Next debit note" /></div>
          <Field label="Vendor">
            <Select value={supplierId} onChange={(e) => void pickVendor(e.target.value)}>
              <option value="">Select vendor</option>
              {vendors.map((c) => <option key={c.id} value={c.id}>{labelWithBalance(`${c.supplier_code} · ${c.name}`, c.balance, partyListsOn(settings, can("partyLists", "view")))}</option>)}
            </Select>
          </Field>
          {billField}
          {billItems.length ? (
            <div className="md:col-span-2 overflow-x-auto rounded-md border border-border">
              <ResizableListTable listId="debit-note-bill-picker" className="w-full text-xs">
                <thead className="text-left uppercase text-muted"><tr><th className="px-2 py-1">Item</th><th>Bought</th><th>Return qty</th></tr></thead>
                <tbody>
                  {billItems.map((it) => (
                    <tr key={it.id} className="border-t border-border">
                      <td className="px-2 py-1">{it.description}{it.extraDesc ? ` (${it.extraDesc})` : ""}</td>
                      <td>{it.quantity}</td>
                      <td>
                        <Input
                          className="h-8 w-20"
                          type="number"
                          min={0}
                          value={it.retQty}
                          onChange={(e) => changeReturn(it.id, Number(e.target.value))}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </ResizableListTable>
            </div>
          ) : null}
          <Field label="Amount (incl. VAT)"><Input id="dn-amount" name="amount" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Reason"><Input id="dn-reason" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          {placeField}
          {jobField}
          <div className="md:col-span-2 text-xs text-muted">VAT portion {formatCurrency(vat)}{billItems.length ? (byLines ? ". The returned quantities above leave stock." : ". The amount is not the returned items, so this is a price correction and no stock is returned.") : ""}</div>
          <Button type="button" disabled={busy || gate.hold} onClick={() => void issue()}>{busy ? "Saving…" : "Issue debit note"}</Button>
        </Card>
      ))}
      <DataList
        listId="debit-notes"
        noun={{ one: "debit note", many: "debit notes" }}
        bar={(
          <div className="sjmr-list-search">
            <Input value={noteQ} onChange={(e) => setNoteQ(e.target.value)} placeholder="Number, name, city, address, phone, amount" />
          </div>
        )}
        below={(
          <>
            {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load debit notes"}</p> : null}
          </>
        )}
        query={noteQ}
        searchOf={(c) => `${c.debitNoteNo} ${c.debitDate} ${c.supplierName} ${c.supplierInvNo || ""} ${c.amount}`}
        phone={{
          date: (c) => c.debitDate,
          title: (c) => <TxnLink to="/debit-notes/$id" params={{ id: c.id }} href={`/debit-notes/${c.id}`} windowKey={docWindowKey("DebitNote", c.id)} title="Open" className="text-primary hover:underline">{c.debitNoteNo}</TxnLink>,
          amount: (c) => <Money value={c.amount} />,
          party: (c) => c.supplierName,
          note: (c) => (c.supplierInvNo ? `Against bill ${c.supplierInvNo}` : ""),
          chip: () => ({ text: "DEBIT NOTE", tone: "wait" }),
        }}
        rows={list.data || []}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading debit notes…" : "No debit notes yet. Issue one against a purchase bill to reverse AP and stock."}
        limitNote={(list.data || []).length >= 200 ? "Showing 200 debit notes in this order. Search narrows the list. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "No",
            lock: true,
            pt: 110,
            minPt: 72,
            maxPt: 240,
            plain: (c) => c.debitNoteNo,
            sorts: [{ key: "doc", label: "No" }],
            render: (c) => (
              <TxnLink to="/debit-notes/$id" params={{ id: c.id }} href={`/debit-notes/${c.id}`} windowKey={docWindowKey("DebitNote", c.id)} title="Open debit note" className="font-medium text-primary hover:underline">{c.debitNoteNo}</TxnLink>
            ),
          },
          { key: "date", label: "Date", pt: 100, minPt: 72, maxPt: 240, plain: (c) => c.debitDate, sorts: [{ key: "date", label: "Date" }], render: (c) => formatDate(c.debitDate) },
          { key: "name", label: "Vendor", flex: true, pt: 220, minPt: 140, plain: (c) => c.supplierName, sorts: [{ key: "vendor", label: "Vendor" }], title: (c) => c.supplierName, render: (c) => c.supplierName },
          { key: "bill", label: "Supplier invoice", pt: 110, minPt: 72, maxPt: 240, plain: (c) => c.supplierInvNo || "", sorts: [{ key: "bill", label: "Supplier invoice" }], render: (c) => c.supplierInvNo || "—" },
          { key: "amount", label: "Amount", align: "right", total: (c) => c.amount, pt: 120, minPt: 72, maxPt: 240, sorts: [{ key: "amount", label: "Amount" }], render: (c) => <Money value={c.amount} /> },
          {
            key: "actions",
            label: "Actions",
            align: "right",
            lock: true,
            pt: 140,
            minPt: 60,
            maxPt: 320,
            render: (c) => (
              <RowActions
                asMenu
                menuLabel={`Actions for debit note ${c.debitNoteNo}`}
                printKind="debit-note"
                id={c.id}
                pdfNo={c.debitNoteNo}
                pdfName={c.supplierName}
                canDelete={can("debitNotes", "delete")}
                onDelete={async () => {
                  const pin = await confirmHiSecDelete(`Delete ${c.debitNoteNo}?`);
                  if (!pin) return;
                  await deleteDebitNote({ data: { id: c.id, hiSecPin: pin } });
                  list.refetch();
                }}
                extras={[
                  c.purchaseId
                    ? { key: "bill", label: "Source bill", onSelect: () => openAppPath(`/purchases/${c.purchaseId}`, docWindowKey("Purchase", String(c.purchaseId)), "Purchase bill", true) }
                    : null,
                  { key: "stmt", label: "Vendor Statement", onSelect: () => openAppPath(`/reports?tab=supp&supplier=${encodeURIComponent(c.supplierId)}`, `sjmr_vstmt_${c.supplierId}`, "Vendor statement", true) },
                  { key: "hist", label: "Purchase History", onSelect: () => openAppPath(`/purchases?supplierId=${encodeURIComponent(c.supplierId)}`, `sjmr_phist_${c.supplierId}`, "Purchase history", true) },
                ]}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
