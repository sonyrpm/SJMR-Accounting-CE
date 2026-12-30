import { ResizableListTable } from "@/components/list-column-resize";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { balanceText, partyListsOn } from "@/lib/party-lists";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, useEffect, useRef } from "react";
import { foundNote } from "@/lib/list-search";
import { usePausedValue } from "@/lib/use-paused";
import { createManualPdc, deletePdc, discardDraftPdc, listPdc, pdcDraftJournal, pdcManualOptions, pdcOpenDraftJournal } from "@/lib/server/pdc";
import { stashJvPrefill } from "@/lib/jv-prefill";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { pdcListPack } from "@/lib/list-packs";
import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { activeCurrency } from "@/lib/amount-format";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { deleteButtonsHidden } from "@/lib/delete-visibility";
import { moneyOptions, useMoneyAccounts } from "@/components/money-accounts";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { DocRefLink, TxnLink } from "@/components/doc-ref-link";
import { RowMenu } from "@/components/row-menu";
import { openChequePrint } from "@/lib/cheque-print";
import { isChequeMethod } from "@/lib/cheque-desc";
import { openAppPath } from "@/lib/doc-window";
import { SortTh, useListSort } from "@/components/data-list";
import { childSearchFlag } from "@/lib/ui-prefs";

export const Route = createFileRoute("/_authed/pdc")({
  validateSearch: (s: Record<string, unknown>): { kind?: "receivable" | "payable"; child?: "1" } => ({
    kind: s.kind === "payable" ? "payable" : s.kind === "receivable" ? "receivable" : undefined,
    child: childSearchFlag(s.child),
  }),
  component: Page,
});

type Kind = "receivable" | "payable";
type View = "pending" | "dueSoon" | "overdue" | "cleared" | "bounced" | "unposted" | "all";

function Page() {
  const { can, settings, staff } = useApp();
  const canDeletePdc = can("pdc", "delete") && can("hiSec", "delete") && !deleteButtonsHidden(settings, staff?.role);
  const navigate = useNavigate();
  const search = Route.useSearch();
  const money = useMoneyAccounts();
  const bankRows = moneyOptions(money.data, "BANK_TRANSFER");
  const banks = bankRows.map((row) => row.code);
  const [kind, setKind] = useState<Kind>(search.kind || "receivable");
  useEffect(() => {
    if (search.kind) setKind(search.kind);
  }, [search.kind]);
  const [view, setView] = useState<View>("pending");
  const [q, setQ] = useState("");
  const pausedQ = usePausedValue(q);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [bank, setBank] = useState("");
  const { sortKey, sortDir, onSort } = useListSort("pdc");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [clearFor, setClearFor] = useState<{ id: string; account: string; chequeNo: string; amount: number } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const outputBusy = useRef(false);
  const canPost = can("pdc", "add");
  const list = useQuery({
    queryKey: ["pdc", kind, view, pausedQ, from, to, bank, sortKey, sortDir],
    queryFn: () => listPdc({ data: { kind, view, q: pausedQ, from, to, bank, sortBy: sortKey, sortDir } }),
  });
  const rows = useMemo(() => list.data?.rows || [], [list.data]);
  const dueSoon = useMemo(() => rows.filter((r) => r.status === "PENDING"), [rows]);

  async function openDraft(id: string, action: "CLEARED" | "BOUNCED" | "CANCELLED", clearAccount?: string) {
    setErr("");
    setOk("");
    try {
      const draft = await pdcDraftJournal({ data: { kind, id, action, clearAccount } });
      stashJvPrefill(draft);
      setClearFor(null);
      await navigate({ to: "/journals" });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not prepare journal");
    }
  }

  async function openUnposted(id: string) {
    setErr("");
    setOk("");
    try {
      const draft = await pdcOpenDraftJournal({ data: { kind, id } });
      stashJvPrefill(draft);
      await navigate({ to: "/journals" });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not prepare journal");
    }
  }

  async function discardUnposted(id: string) {
    setErr("");
    setOk("");
    try {
      const pin = await confirmHiSecDelete("Delete this unposted cheque? No journal will be reversed because none was posted.");
      if (!pin) return;
      await discardDraftPdc({ data: { kind, id, hiSecPin: pin } });
      setOk("Unposted cheque deleted. No journal was posted.");
      list.refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not delete");
    }
  }

  async function removePdc(id: string, status: string) {
    setErr("");
    setOk("");
    try {
      const pin = await confirmHiSecDelete(
        status === "DRAFT"
          ? "Delete this unposted cheque? No journal will be reversed because none was posted."
          : "Delete this PDC? The opening journal will be reversed. This cannot be undone.",
      );
      if (!pin) return;
      await deletePdc({ data: { kind, id, hiSecPin: pin } });
      setOk("PDC deleted.");
      list.refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not delete");
    }
  }

  async function output(how: "print" | "pdf" | "excel") {
    if (!rows.length || outputBusy.current) return;
    outputBusy.current = true;
    setErr("");
    try {
      const pack = pdcListPack(rows, {
        kind,
        view,
        from,
        to,
        bank,
        currency: activeCurrency(),
        company: { company_name: settings?.company_name || "", address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url },
      });
      if (how === "excel") { await downloadExcel(pack.file, pack.sheets); return; }
      const blocked = printSizeVerdict(pack.fullHtml) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      if (how === "print") printHtml(pack.title, pack.fullHtml, { onError: setErr });
      else {
        const result = await saveReportPdf({ filename: `${pack.file}.pdf`, html: pack.fullHtml, module: "Report" });
        if (!result.ok) throw new Error(result.error || "Could not save PDF.");
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not export the list.");
    } finally { outputBusy.current = false; }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">PDC Management</h1>
          <p className="text-sm text-muted">
            Tracking only. Cheques are entered on Receipts and Payments (Method PDC), or Add Cheque below. Clearing, bounce, or a manual add always opens a Manual JV — nothing posts by itself.
            Holding accounts stay 1005 P.D.C Receivable and 6003 P.D.C Payable.
          </p>
        </div>
        <div className="flex gap-2">
          {canPost ? (
            <Button type="button" onClick={() => { setAddOpen(true); setErr(""); setOk(""); }}>Add Cheque</Button>
          ) : null}
          <TxnLink to="/receipts/new" href="/receipts/new" windowKey="sjmr_receipt_new" title="New receipt"><Button type="button" variant="secondary">New receipt</Button></TxnLink>
          <TxnLink to="/vendor-payments/new" href="/vendor-payments/new" windowKey="sjmr_payment_new" title="New payment"><Button type="button" variant="secondary">New payment</Button></TxnLink>
          <Link to="/print-cheque"><Button type="button" variant="secondary">Print Cheque</Button></Link>
          {kind === "payable" ? <Link to="/cheque-templates"><Button type="button" variant="secondary">Cheque templates</Button></Link> : null}
        </div>
      </div>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {ok ? <Alert tone="success">{ok}</Alert> : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={kind === "receivable" ? "primary" : "secondary"} onClick={() => setKind("receivable")}>
          PDC Receivable · 1005
        </Button>
        <Button type="button" variant={kind === "payable" ? "primary" : "secondary"} onClick={() => setKind("payable")}>
          PDC Payable · 6003
        </Button>
      </div>

      <Card className="flex flex-wrap items-end gap-2">
        <Field label="View">
          <Select value={view} onChange={(e) => setView(e.target.value as View)}>
            <option value="pending">Pending</option>
            <option value="dueSoon">Due soon</option>
            <option value="overdue">Overdue</option>
            <option value="cleared">Cleared</option>
            <option value="bounced">Bounced / cancelled</option>
            <option value="unposted">Unposted (manual)</option>
            <option value="all">All</option>
          </Select>
        </Field>
        <Field label="Search"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cheque, name, city, address, amount" /></Field>
        <Field label="Cheque from"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Cheque to"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Bank / cash">
          <Select value={bank} onChange={(e) => setBank(e.target.value)}>
            <option value="">All</option>
            {bankRows.map((row) => <option key={row.code} value={row.code}>{row.code} {row.name}</option>)}
          </Select>
        </Field>
        <div className="flex gap-2 self-end">
          <Button type="button" variant="secondary" disabled={!rows.length} onClick={() => void output("print")}>Print</Button>
          <Button type="button" variant="secondary" disabled={!rows.length} onClick={() => void output("pdf")}>PDF</Button>
          <Button type="button" variant="secondary" disabled={!rows.length} onClick={() => void output("excel")}>Excel</Button>
        </div>
      </Card>

      <div className="sjmr-list rounded-xl border border-border bg-surface">
        <ResizableListTable listId="post-dated-cheques" className="w-full text-sm">
          <colgroup>
            <col style={{ width: "8rem" }} />
            <col style={{ width: "8rem" }} />
            <col />
            <col style={{ width: "8.5rem" }} />
            <col style={{ width: "8rem" }} />
            <col style={{ width: "8rem" }} />
            <col style={{ width: "7.5rem" }} />
            <col style={{ width: "14rem" }} />
          </colgroup>
          <thead className="text-left text-xs uppercase text-muted">
            <tr>
              <SortTh label="Cheque date" col="date" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Cheque no" col="cheque" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Party" col="party" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Amount" col="amount" sortKey={sortKey} sortDir={sortDir} onSort={onSort} align="right" />
              <SortTh label="Cash / Bank" col="bank" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Source" col="source" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Status" col="status" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <th className="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const where = foundNote(pausedQ, `${r.partyName} ${r.docNo} ${r.chequeNo} ${r.chequeDate} ${r.amount} ${r.cashAccount} ${r.sourceNo}`, r.found);
              return (
              <tr key={r.id} className="border-t border-border">
                <td data-label="Cheque date">{r.chequeDate ? formatDate(r.chequeDate) : "—"}</td>
                <td data-label="Cheque no" className="font-mono">{r.chequeNo || "—"}</td>
                <td data-label="Party" className="is-name" title={r.partyName}>
                  <div className="font-medium">{r.partyName}</div>
                  <div className="text-[11px] text-muted">
                    <DocRefLink kind={kind === "receivable" ? "Receipt" : "VendorPayment"} id={r.id} no={r.docNo} />
                  </div>
                  {where ? <div className="text-[11px] text-muted" data-found="">{where}</div> : null}
                </td>
                <td data-label="Amount" className="is-money text-right">{formatCurrency(r.amount)}</td>
                <td data-label="Cash / Bank">{r.cashAccount || "—"}</td>
                <td data-label="Source">
                  <DocRefLink
                    kind={kind === "receivable" ? "Invoice" : "Purchase"}
                    id={r.sourceId}
                    no={r.sourceNo}
                  />
                </td>
                <td data-label="Status">
                  {r.status === "DRAFT" ? "Unposted" : r.status}
                  {kind === "payable" && r.chequePrintedAt ? (
                    <div className="text-[11px] text-muted">Printed</div>
                  ) : null}
                </td>
                <td data-label="Actions" className="is-actions">
                  <RowMenu
                    label={`Actions for cheque ${r.chequeNo || r.docNo || r.id}`}
                    items={r.status === "DRAFT"
                      ? [
                          canPost ? { key: "post", label: "Post journal", onSelect: () => void openUnposted(r.id) } : null,
                          canPost && canDeletePdc ? { key: "del", label: "Delete", destructive: true, onSelect: () => void discardUnposted(r.id) } : null,
                        ]
                      : [
                          {
                            key: "open",
                            label: "Open",
                            onSelect: () => openAppPath(
                              kind === "receivable" ? `/receipts/${r.id}` : `/vendor-payments/${r.id}`,
                              kind === "receivable" ? `sjmr_rcpt_${r.id}` : `sjmr_vp_${r.id}`,
                              r.docNo || "Cheque",
                              true,
                            ),
                          },
                          kind === "payable" && isChequeMethod("PDC") && (can("vendorPayments", "add") || can("vendorPayments", "edit"))
                            ? { key: "print", label: "Print Cheque", onSelect: () => openChequePrint({ paymentId: r.id }) }
                            : null,
                          r.status === "PENDING" && canPost ? { key: "clear", label: "Cleared", onSelect: () => setClearFor({ id: r.id, chequeNo: r.chequeNo, amount: r.amount, account: banks[0] || r.cashAccount || "" }) } : null,
                          r.status === "PENDING" && canPost ? { key: "bounce", label: "Bounced", onSelect: () => void openDraft(r.id, "BOUNCED") } : null,
                          r.status === "PENDING" && canPost ? { key: "cancel", label: "Cancelled", onSelect: () => void openDraft(r.id, "CANCELLED") } : null,
                          r.status === "PENDING" && canDeletePdc ? { key: "del", label: "Delete", destructive: true, onSelect: () => void removePdc(r.id, r.status) } : null,
                        ]}
                  />
                </td>
              </tr>
              );
            })}
            {!rows.length ? (
              <tr><td className="is-span text-sm text-muted" colSpan={8} data-label="">{list.isLoading ? "Loading cheques…" : "No PDC cheques in this view."}</td></tr>
            ) : null}
          </tbody>
        </ResizableListTable>
      </div>
      {rows.length >= 400 ? <p className="text-xs text-muted">Showing 400 cheques in this order. Filters are applied before this limit. Until you choose a column, cheques stay in cheque-date order.</p> : null}
      {dueSoon.length && view === "pending" ? (
        <p className="text-xs text-muted">{dueSoon.length} pending in this list. Due-soon window is {list.data?.alertDays ?? 3} day(s) (Settings → Excel workbook). Unposted manual cheques stay out of this view until their journal is posted.</p>
      ) : null}

      {clearFor ? (
        <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <Card className="w-full max-w-md space-y-3">
            <h2 className="font-semibold">Clear PDC to bank</h2>
            <p>Cheque {clearFor.chequeNo} · {formatCurrency(clearFor.amount)}</p>
            <p className="text-sm text-muted">This prepares a Manual JV. It does not post until you confirm Post on the journal.</p>
            <Field label="Bank / cash account">
              <Select value={clearFor.account} onChange={(e) => setClearFor({ ...clearFor, account: e.target.value })}>
                {bankRows.map((row) => <option key={row.code} value={row.code}>{row.code} {row.name}</option>)}
              </Select>
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setClearFor(null)}>Cancel</Button>
              <Button type="button" onClick={() => void openDraft(clearFor.id, "CLEARED", clearFor.account)}>Prepare journal</Button>
            </div>
          </Card>
        </div>
      ) : null}

      {addOpen ? (
        <AddChequeDialog
          kind={kind}
          bankRows={bankRows}
          onClose={() => setAddOpen(false)}
          onPosted={async (draft) => {
            setAddOpen(false);
            stashJvPrefill(draft);
            await navigate({ to: "/journals" });
          }}
        />
      ) : null}
    </div>
  );
}

function AddChequeDialog({
  kind,
  bankRows,
  onClose,
  onPosted,
}: {
  kind: Kind;
  bankRows: Array<{ code: string; name: string }>;
  onClose: () => void;
  onPosted: (draft: Awaited<ReturnType<typeof createManualPdc>>) => Promise<void>;
}) {
  const { settings: appSettings, can: appCan } = useApp();
  const smartLists = partyListsOn(appSettings, appCan("partyLists", "view"));
  const opts = useQuery({ queryKey: ["pdc-manual-options"], queryFn: () => pdcManualOptions() });
  const parties = kind === "receivable" ? opts.data?.customers || [] : opts.data?.suppliers || [];
  const accounts = opts.data?.accounts || [];
  const [partyId, setPartyId] = useState("");
  const [amount, setAmount] = useState("");
  const [chequeNo, setChequeNo] = useState("");
  const [chequeDate, setChequeDate] = useState(new Date().toISOString().slice(0, 10));
  const [offsetCode, setOffsetCode] = useState(kind === "receivable" ? "2000" : "5000");
  const [cashAccount, setCashAccount] = useState(bankRows[0]?.code || "");
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setErr("");
    setBusy(true);
    try {
      const draft = await createManualPdc({
        data: {
          kind,
          partyId,
          amount: Number(amount),
          chequeNo,
          chequeDate,
          offsetCode,
          cashAccount,
          notes,
        },
      });
      await onPosted(draft);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not create cheque");
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
      <Card className="w-full max-w-lg space-y-3">
        <h2 className="font-semibold">Add Cheque — {kind === "receivable" ? "PDC Receivable" : "PDC Payable"}</h2>
        <p className="text-sm text-muted">
          Creates an unposted PDC and prepares a Manual JV. Nothing hits the books until you Post that journal. Then the cheque becomes Pending.
        </p>
        {err ? <Alert tone="danger">{err}</Alert> : null}
        <Field label={kind === "receivable" ? "Customer" : "Vendor"}>
          <SearchSelect
            items={parties}
            value={partyId}
            onChange={(id) => setPartyId(id)}
            placeholder={kind === "receivable" ? "Search customer…" : "Search vendor…"}
            getLabel={(p) => p.name}
            getCode={(p) => p.code}
            getMeta={smartLists ? (p) => `Balance ${balanceText(p.balance)}` : undefined}
          />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Cheque number"><Input value={chequeNo} onChange={(e) => setChequeNo(e.target.value)} /></Field>
          <Field label="Cheque date"><Input type="date" value={chequeDate} onChange={(e) => setChequeDate(e.target.value)} /></Field>
        </div>
        <Field label="Amount"><Input type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label={kind === "receivable" ? "Credit account (why this cheque is owed)" : "Debit account (expense / AP / other)"}>
          <Select value={offsetCode} onChange={(e) => setOffsetCode(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
            ))}
          </Select>
        </Field>
        <p className="text-xs text-muted">
          {kind === "receivable"
            ? "Journal will debit 1005 P.D.C Receivable and credit the account above."
            : "Journal will debit the account above and credit 6003 P.D.C Payable."}
        </p>
        <Field label="Bank / cash (for later clearing / print)">
          <Select value={cashAccount} onChange={(e) => setCashAccount(e.target.value)}>
            <option value="">—</option>
            {bankRows.map((row) => <option key={row.code} value={row.code}>{row.code} {row.name}</option>)}
          </Select>
        </Field>
        <Field label="Description"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={() => void submit()} disabled={busy}>{busy ? "Preparing…" : "Prepare journal"}</Button>
        </div>
      </Card>
    </div>
  );
}
