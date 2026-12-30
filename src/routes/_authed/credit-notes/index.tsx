import { Money } from "@/components/money";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { deleteCreditNote, listCreditNotes } from "@/lib/server/sales";
import { formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Button, Input } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath } from "@/lib/doc-window";
import { WhatsAppSendButton, WhatsAppSendMeButton, whatsappManualAllowed, whatsappSendMeAllowed } from "@/components/whatsapp-send";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { DataList, useListSort } from "@/components/data-list";

export const Route = createFileRoute("/_authed/credit-notes/")({ component: Page });

function Page() {
  const { can } = useApp();
  const [noteQ, setNoteQ] = useState("");
  const { sortKey, sortDir, onSort } = useListSort("credit-notes");
  const list = useQuery({ queryKey: ["credit-notes", noteQ, sortKey, sortDir], queryFn: () => listCreditNotes({ data: { q: noteQ, sortBy: sortKey, sortDir } }) });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Credit notes</h1>
        {can("creditNotes", "add") && (
          <TxnLink to="/credit-notes/new" href="/credit-notes/new" windowKey="sjmr_credit_note_new" title="New credit note">
            <Button type="button"><Plus className="h-4 w-4" /> New credit note</Button>
          </TxnLink>
        )}
      </div>
      <DataList
        listId="credit-notes"
        noun={{ one: "credit note", many: "credit notes" }}
        bar={(
          <div className="sjmr-list-search">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <Input className="pl-9" value={noteQ} onChange={(e) => setNoteQ(e.target.value)} placeholder="Number, name, city, address, phone, amount" />
          </div>
        )}
        below={(
          <>
            {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load credit notes"}</p> : null}
          </>
        )}
        query={noteQ}
        searchOf={(c) => `${c.creditNoteNo} ${c.creditDate} ${c.customerName} ${c.invoiceNo || ""} ${c.amount}`}
        phone={{
          date: (c) => c.creditDate,
          title: (c) => <TxnLink to="/credit-notes/$id" params={{ id: c.id }} href={`/credit-notes/${c.id}`} windowKey={docWindowKey("CreditNote", c.id)} title="Open" className="text-primary hover:underline">{c.creditNoteNo}</TxnLink>,
          amount: (c) => <Money value={c.amount} />,
          party: (c) => c.customerName,
          note: (c) => (c.invoiceNo ? `Against invoice ${c.invoiceNo}` : ""),
          chip: () => ({ text: "CREDIT NOTE", tone: "wait" }),
        }}
        rows={list.data || []}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading credit notes…" : "No credit notes yet."}
        limitNote={(list.data || []).length >= 200 ? "Showing 200 credit notes in this order. Search narrows the list. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "No",
            lock: true,
            pt: 110,
            minPt: 72,
            maxPt: 240,
            plain: (c) => c.creditNoteNo,
            sorts: [{ key: "doc", label: "No" }],
            render: (c) => (
              <TxnLink to="/credit-notes/$id" params={{ id: c.id }} href={`/credit-notes/${c.id}`} windowKey={docWindowKey("CreditNote", c.id)} title="Open credit note" className="font-medium text-primary hover:underline">{c.creditNoteNo}</TxnLink>
            ),
          },
          { key: "date", label: "Date", pt: 100, minPt: 72, maxPt: 240, plain: (c) => c.creditDate, sorts: [{ key: "date", label: "Date" }], render: (c) => formatDate(c.creditDate) },
          { key: "name", label: "Customer", flex: true, pt: 220, minPt: 140, plain: (c) => c.customerName, sorts: [{ key: "customer", label: "Customer" }], title: (c) => c.customerName, render: (c) => c.customerName },
          { key: "invoice", label: "Invoice", pt: 110, minPt: 72, maxPt: 240, plain: (c) => c.invoiceNo || "", sorts: [{ key: "invoice", label: "Invoice" }], render: (c) => c.invoiceNo || "—" },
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
              <CreditNoteActions
                id={c.id}
                no={c.creditNoteNo}
                customerId={c.customerId}
                customerName={c.customerName}
                invoiceId={c.invoiceId}
                invoiceNo={c.invoiceNo || ""}
                canDelete={can("creditNotes", "delete")}
                onDeleted={() => list.refetch()}
              />
            ),
          },
        ]}
      />
    </div>
  );
}

function CreditNoteActions({
  id, no, customerId, customerName, invoiceId, invoiceNo, canDelete, onDeleted,
}: {
  id: string;
  no: string;
  customerId: string;
  customerName: string;
  invoiceId: string | null;
  invoiceNo: string;
  canDelete: boolean;
  onDeleted: () => void;
}) {
  const { can, settings } = useApp();
  const [wa, setWa] = useState(0);
  const [me, setMe] = useState(0);
  const waOn = whatsappManualAllowed(settings, can("whatsapp", "add"), "credit_note");
  const meOn = whatsappSendMeAllowed(settings, can("whatsapp", "add"));
  return (
    <>
      <RowActions
        asMenu
        menuLabel={`Actions for credit note ${no}`}
        printKind="credit-note"
        id={id}
        pdfNo={no}
        pdfName={customerName}
        canDelete={canDelete}
        onDelete={async () => {
          const pin = await confirmHiSecDelete(`Delete ${no}?`);
          if (!pin) return;
          await deleteCreditNote({ data: { id, hiSecPin: pin } });
          onDeleted();
        }}
        extras={[
          invoiceId
            ? { key: "src", label: "Source invoice", onSelect: () => openAppPath(`/invoices/${invoiceId}`, docWindowKey("Invoice", invoiceId), invoiceNo || "Invoice", true) }
            : null,
          { key: "stmt", label: "Customer Statement", onSelect: () => openAppPath(`/reports?tab=cust&customer=${encodeURIComponent(customerId)}`, `sjmr_stmt_${customerId}`, "Customer statement", true) },
          waOn ? { key: "wa", label: "WhatsApp", onSelect: () => setWa((n) => n + 1) } : null,
          meOn ? { key: "me", label: "Send Me", onSelect: () => setMe((n) => n + 1) } : null,
        ]}
      />
      <WhatsAppSendButton hideTrigger openRequest={wa} docType="credit_note" screen="credit_note" docId={id} docNo={no} partyName={customerName} />
      <WhatsAppSendMeButton hideTrigger openRequest={me} docType="credit_note" docId={id} docNo={no} partyName={customerName} />
    </>
  );
}
