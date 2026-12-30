import { PETTY_RANGE_REF } from "@/lib/petty-cash";
import { ResizableListTable } from "@/components/list-column-resize";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { storeCommittedDetail } from "@/lib/doc-refresh-client";
import { Maximize2, Minimize2, Pencil, Plus, Printer, X } from "lucide-react";
import { useEffect, useRef, useState, Fragment } from "react";
import { usePausedValue } from "@/lib/use-paused";
import { deleteJournal, getJournal, listAccounts, listBehalfUsers, listJournalParties, listJournals, saveJournal } from "@/lib/server/ledger";
import { OnBehalfDialog, type BehalfChoice } from "@/components/on-behalf-dialog";
import { journalChangePoints } from "@/lib/on-behalf-text";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { openPrintPreview } from "@/lib/print-preview";
import { registerDocumentActions } from "@/lib/shortcuts";
import { Alert, Button, Card, Field, Input, Select, FormDialog } from "@/components/ui";
import { JournalLines, type JournalLine } from "@/components/journal-lines";
import { nid } from "@/lib/ids";
import { money } from "@/lib/money";
import { takeJvPrefill, type JvPrefill } from "@/lib/jv-prefill";
import { requireChequeDetails } from "@/lib/cheque-desc";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { docWindowKey, missingDocMessage } from "@/lib/doc-ref";
import { formatJvLabel } from "@/lib/voucher-no";
import { useJobChoices } from "@/components/job-picker";
import { SortTh, useListSort } from "@/components/data-list";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { SearchSelect } from "@/components/search-select";
import { RowMenu } from "@/components/row-menu";
import { NextDocHint } from "@/components/next-doc-hint";
import { childSearchFlag, isChildWindow } from "@/lib/ui-prefs";
import { closeCurrentSurface, openAppPath } from "@/lib/doc-window";
import { askDiscard, useDraftGuard } from "@/lib/unsaved";

export const Route = createFileRoute("/_authed/journals")({
  validateSearch: (s: Record<string, unknown>): { open?: string; child?: "1"; form?: "new" | "edit" } => ({
    open: typeof s.open === "string" && s.open.trim() ? s.open.trim() : undefined,
    child: childSearchFlag(s.child),
    form: s.form === "new" || s.form === "edit" ? s.form : undefined,
  }),
  component: Page,
});

const AR = "2000";
const AP = "5000";
const PDC_RECV = "1005";
const PDC_PAY = "6003";

type Line = JournalLine;

function emptyLines(): Line[] {
  return [
    { id: nid(), code: "11005", debit: 0, credit: 0, narration: "", partyId: "", partyName: "", chequeNo: "", chequeDate: "", jobId: "" },
    { id: nid(), code: "1002", debit: 0, credit: 0, narration: "", partyId: "", partyName: "", chequeNo: "", chequeDate: "", jobId: "" },
  ];
}

function Page() {
  const savingRef = useRef(false);
  const qc = useQueryClient();
  const { can, settings, staff } = useApp();
  const currency = settings?.currency || "AED";
  const search = Route.useSearch();
  const canAdd = can("journals", "add"), canEdit = can("journals", "edit");
  const { sortKey, sortDir, onSort: toggleSort, clear: clearSort } = useListSort("journals");
  const [reopen,setReopen]=useState<((reason:string)=>void)|null>(null);
  const [reason,setReason]=useState("");
  function finishReopen(value:string){reopen?.(value);setReopen(null);setReason("")}
  const [page, setPage] = useState(0);
  const [accountCode, setAccountCode] = useState("");
  const pageSize = 50;
  const onSort = (key: string) => { setPage(0); toggleSort(key); };
  const [q, setQ] = useState("");
  const pausedQ = usePausedValue(q);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [kind, setKind] = useState("all");
  const list = useQuery({
    queryKey: ["journals", pausedQ, from, to, kind, accountCode, page, sortKey, sortDir, settings?.admin_locked_edit_enabled, settings?.admin_journal_edit_enabled, staff?.role],
    queryFn: () => listJournals({ data: { q: pausedQ, from, to, kind, accountCode, offset: page * pageSize, limit: pageSize + 1, sortBy: sortKey, sortDir } }),
  });
  const [open, setOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [formEpoch, setFormEpoch] = useState(0);
  const [editId, setEditId] = useState("");
  const [openId, setOpenId] = useState("");
  const [openErr, setOpenErr] = useState("");
  useEffect(() => {
    if (!open || !editId) return;
    return registerDocumentActions({
      print: () => openPrintPreview("journal", editId),
    });
  }, [open, editId]);
  const [accounts, setAccounts] = useState<Array<{ code: string; name: string; balance?: number }>>([]);
  const [customers, setCustomers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [suppliers, setSuppliers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [refNo, setRefNo] = useState("");
  const [narration, setNarration] = useState("");
  const [jvNo, setJvNo] = useState("");
  const [createdBy, setCreatedBy] = useState("");
  const [createdAt, setCreatedAt] = useState("");
  const [lines, setLines] = useState<Line[]>(emptyLines);
  const [err, setErr] = useState("");
  const [editLocked, setEditLocked] = useState(false);
  useDraftGuard("journal-editor", JSON.stringify({ date, refNo, narration, lines }), open ? formEpoch : -1);
  const [behalfAsk, setBehalfAsk] = useState<null | {
    title: string;
    points: string[];
    confirmLabel: string;
    danger: boolean;
    users: Array<{ userId: string; name: string; role: string }>;
    resolve: (choice: BehalfChoice | null) => void;
  }>(null);
  // The change is made for a real user of this company; the dialog says what the change does first.
  async function askBehalf(opts: { action: "edit" | "delete"; madeByDocument: boolean }): Promise<BehalfChoice | null> {
    const users = await listBehalfUsers();
    if (!users.length) {
      setErr("There is no active user to make this change for. Add or activate a user first.");
      return null;
    }
    return new Promise((resolve) => {
      setBehalfAsk({
        title: opts.action === "delete" ? "Delete this journal for a user" : "Change this journal for a user",
        points: journalChangePoints(opts),
        confirmLabel: opts.action === "delete" ? "Delete" : "Save change",
        danger: opts.action === "delete",
        users,
        resolve,
      });
    });
  }
  const pdcRef = useRef<JvPrefill | null>(null);
  const jobs = useJobChoices();
  const filtered = (list.data || []).slice(0, pageSize);
  const hasNext = (list.data?.length || 0) > pageSize;
  const detail = useQuery({
    queryKey: ["journal", openId, settings?.admin_locked_edit_enabled, settings?.admin_journal_edit_enabled, staff?.role],
    queryFn: () => getJournal({ data: { id: openId } }),
    enabled: Boolean(openId),
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  useEffect(() => {
    if (search.open) setOpenId(search.open);
  }, [search.open]);
  useEffect(() => {
    if (!search.open) {
      setOpenErr("");
      return;
    }
    if (detail.isError) {
      const m = detail.error instanceof Error ? detail.error.message : "";
      setOpenErr(/not found/i.test(m) ? missingDocMessage("Journal") : m || missingDocMessage("Journal"));
    } else {
      setOpenErr("");
    }
  }, [search.open, detail.isError, detail.error]);
  useEffect(() => {
    listAccounts({ data: { q: "" } }).then((r) => setAccounts(r)).catch(() => {});
    listJournalParties({ data: undefined }).then((r) => {
      setCustomers(r.customers);
      setSuppliers(r.suppliers);
    }).catch(() => {});
    const pre = takeJvPrefill();
    if (!pre) return;
    pdcRef.current = pre;
    setEditId("");
    setJvNo("");
    setDate(pre.date || new Date().toISOString().slice(0, 10));
    setRefNo(pre.refNo || "");
    setNarration(pre.narration || "");
    setLines(
      pre.lines.length
        ? pre.lines.map((l) => ({
            id: nid(),
            code: l.code,
            debit: l.debit,
            credit: l.credit,
            narration: l.narration || "",
            partyId: l.partyId || "",
            partyName: l.partyName || "",
            chequeNo: l.chequeNo || "",
            chequeDate: l.chequeDate || "",
            jobId: "",
          }))
        : emptyLines(),
    );
    setFormEpoch(v => v + 1);
    setOpen(true);
  }, []);
  useEffect(() => {
    if (search.form === "new" && canAdd) { resetForm(); setOpen(true); }
    if (search.form === "edit" && search.open && canEdit) void openEdit(search.open, true);
  }, [search.form, search.open, canAdd, canEdit]);
  const dr = money(lines.reduce((s, l) => s + Number(l.debit || 0), 0));
  const cr = money(lines.reduce((s, l) => s + Number(l.credit || 0), 0));

  function resetForm() {
    pdcRef.current = null;
    setEditId("");
    setJvNo("");
    setCreatedBy("");
    setCreatedAt("");
    setDate(new Date().toISOString().slice(0, 10));
    setRefNo("");
    setNarration("");
    setLines(emptyLines());
    setErr("");
    setMaximized(false);
    setFormEpoch(v => v + 1);
  }

  async function closeEditor() {
    if (savingRef.current) return;
    try {
      if (!(await askDiscard("close"))) return;
      if (search.form) {
        await closeCurrentSurface(Boolean(search.child) || isChildWindow());
        return;
      }
      setOpen(false);
      resetForm();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not close journal");
    }
  }

  async function newJournal() {
    if (!can("journals", "add")) return;
    if (!isChildWindow() && window.matchMedia("(min-width: 900px) and (pointer: fine)").matches) {
      const message = await openAppPath("/journals?form=new", docWindowKey("Journal", "new"), "New journal voucher", { separate: true });
      if (message) setErr(message);
      return;
    }
    resetForm(); setOpen(true);
  }

  async function openEdit(id: string, direct = false) {
    setErr("");
    try {
      const j = await getJournal({ data: { id } });
      if (j.sourceEditPath && j.editable && !direct) {
        const message = await openAppPath(j.sourceEditPath, docWindowKey("Transaction", id), "Edit original transaction");
        if (message) setErr(message);
        return;
      }
      if (!j.editable) {
        setErr("This journal is locked. Open its original transaction or ask the administrator for locked-edit access.");
        return;
      }
      if (!direct && !isChildWindow() && window.matchMedia("(min-width: 900px) and (pointer: fine)").matches) {
        const message = await openAppPath(`/journals?open=${encodeURIComponent(id)}&form=edit`, docWindowKey("Journal", id), "Edit journal voucher", { separate: true });
        if (message) setErr(message);
        return;
      }
      pdcRef.current = null;
      setEditLocked(Boolean(j.locked));
      setEditId(id);
      setJvNo(j.jvNo || "");
      setCreatedBy(j.createdBy || "");
      setCreatedAt(j.createdAt || "");
      setDate(j.date);
      setRefNo(j.refNo || "");
      setNarration(j.narration);
      setLines(
        j.lines.length
          ? j.lines.map((l) => ({
              id: l.id || nid(),
              code: l.code,
              debit: l.debit,
              credit: l.credit,
              narration: l.narration || "",
              partyId: l.partyId || "",
              partyName: l.partyName || "",
              chequeNo: l.chequeNo || "",
              chequeDate: l.chequeDate || "",
              jobId: l.jobId || "",
            }))
          : emptyLines(),
      );
      setFormEpoch(v => v + 1);
      setOpen(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not open journal");
    }
  }

  return (
    <div className="space-y-4">
      {reopen&&<FormDialog title="Reverse petty cash journal" busy={false} onClose={()=>finishReopen("")} footer={<><Button variant="secondary" onClick={()=>finishReopen("")}>Cancel</Button><Button disabled={reason.trim().length<5} onClick={()=>finishReopen(reason.trim())}>Continue</Button></>}>
        <Field label="Reason for reversing the journal"><Input value={reason} maxLength={250} onChange={e=>setReason(e.target.value)}/></Field>
      </FormDialog>}
      <div hidden={Boolean(search.form)}>
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">General journal</h1>
        {can("journals", "add") && (
          <Button type="button" onClick={() => void newJournal().catch(e => setErr(e instanceof Error ? e.message : "Could not open journal"))}>
            <Plus className="h-4 w-4" /> Manual JV
          </Button>
        )}
      </div>
      <p className="text-sm text-muted">
        Automatic postings open their original transaction's edit screen. Imported standalone JVs use this editor. A journal changed by the owner is made on behalf of a chosen user; the original is reversed (never erased) and a closed financial year stays locked. A journal made by an invoice, bill or receipt changes only the accounting, not that document. Original entries and reversals remain in audit history.
        Manual journals post immediately, use JV-0001 numbering, and can be edited or deleted. Accounts receivable (2000) and payable (5000) require a customer or supplier Name. Lines on 1005 P.D.C Receivable or 6003 P.D.C Payable ask for Cheque Date and Cheque Number and create a Pending PDC when posted.
      </p>
      <p className="text-sm text-muted">Current journals only. Replaced versions are in Reports → Audit Trail. Deleted JV numbers are never reused.</p>
      {err && !open ? <Alert tone="danger">{err}</Alert> : null}

      {openErr ? <Alert tone="danger">{openErr}</Alert> : null}
      {search.open && detail.data && !openErr ? (
        <Card className="overflow-x-auto">
          <h2 className="mb-2 font-semibold">
            {formatJvLabel(detail.data.jvNo, detail.data.entryNo)}
            {detail.data.locked ? <span className="ml-2 text-[10px] uppercase text-subtle">locked</span> : null}
            {detail.data.sourceType === "Tally" ? <span className="ml-2 text-[10px] uppercase text-primary">Imported from Tally</span> : null}
            {detail.data.sourceType === "QuickBooks" ? <span className="ml-2 text-[10px] uppercase text-primary">Imported from QuickBooks</span> : null}
          </h2>
          <p className="mb-3 text-sm text-muted">
            {formatDate(detail.data.date)}
            {detail.data.refNo ? ` · ${detail.data.refNo}` : ""}
            {detail.data.narration ? ` · ${detail.data.narration}` : ""}
            {detail.data.createdBy ? ` · ${detail.data.createdBy}` : ""}
          </p>
          <ResizableListTable listId="journal-document-lines" className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr>
                <th className="py-1">Account</th>
                <th>Name</th>
                <th>Description</th>
                <th className="text-right">Debit</th>
                <th className="text-right">Credit</th>
              </tr>
            </thead>
            <tbody>
              {detail.data.lines.map((l) => (
                <tr key={l.id} className="border-t border-border">
                  <td className="py-1 font-mono text-xs">{l.code}</td>
                  <td>{l.name}{l.partyName ? ` · ${l.partyName}` : ""}</td>
                  <td className="text-muted">{l.narration}</td>
                  <td className="text-right tabular-nums">{l.debit ? formatCurrency(l.debit) : ""}</td>
                  <td className="text-right tabular-nums">{l.credit ? formatCurrency(l.credit) : ""}</td>
                </tr>
              ))}
            </tbody>
          </ResizableListTable>
          {detail.data.editable && can("journals", "edit") ? (
            <div className="mt-3">
              <button type="button" className="text-xs text-primary" onClick={() => void openEdit(detail.data.id)}>
                <Pencil className="inline h-3.5 w-3.5" /> Edit
              </button>
            </div>
          ) : null}
        </Card>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Search">
          <Input placeholder="JV no, account no/name, party, reference, amount…" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} className="min-w-[16rem]" />
        </Field>
        <Field label="From"><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0); }} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(0); }} /></Field>
        <Field label="Type">
          <Select value={kind} onChange={(e) => { setKind(e.target.value); setPage(0); }}>
            <option value="all">All</option>
            <option value="manual">Manual JV</option>
            <option value="auto">Automatic JV</option>
            <option value="tax">VAT / tax JV</option>
          </Select>
        </Field>
        <Field label="Account number / name">
          <SearchSelect items={accounts.map(a => ({ ...a, id: a.code }))} value={accountCode} onChange={code => { setAccountCode(code); setPage(0); }} getLabel={a => `${a.code} · ${a.name}`} placeholder="All accounts — search code or name" autoAdvance={false} />
        </Field>
        <Field label="Sort by">
          <Select value={sortKey || "date"} onChange={e => onSort(e.target.value)}>
            <option value="date">Date</option><option value="doc">Entry number</option><option value="jv">JV number</option><option value="ref">Reference</option><option value="narration">Narration</option><option value="user">User</option><option value="debit">Debit amount</option><option value="credit">Credit amount</option>
          </Select>
        </Field>
        <Button type="button" variant="secondary" aria-label="Reverse journal sort direction" onClick={() => onSort(sortKey || "date")}>{sortDir === "asc" ? "Ascending ↑" : "Descending ↓"}</Button>
        <Button type="button" variant="secondary" onClick={() => { setQ(""); setFrom(""); setTo(""); setKind("all"); setAccountCode(""); setPage(0); clearSort(); }}>Clear filters</Button>
      </div>
      <p className="text-xs text-muted">Search includes account numbers, account names, parties and line descriptions. Combine words with dates, type and account filters.</p>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm" aria-live="polite">
        <span>{list.isFetching ? "Loading journals…" : filtered.length ? `Showing ${page * pageSize + 1}–${page * pageSize + filtered.length}${hasNext ? " · more available" : ""}` : "No matching journals"}</span>
        <div className="flex items-center gap-2"><Button type="button" variant="secondary" disabled={page === 0 || list.isFetching} onClick={() => { setOpenId(""); setPage(p => Math.max(0, p - 1)); }}>Previous</Button><span>Page {page + 1}</span><Button type="button" variant="secondary" disabled={!hasNext || list.isFetching} onClick={() => { setOpenId(""); setPage(p => p + 1); }}>Next</Button></div>
      </div>
      {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load journals"}</p> : null}
      <div className="sjmr-list rounded-xl border border-border bg-surface">
        <ResizableListTable listId="journals" className="w-full text-sm">
          <colgroup>
            <col style={{ width: "8%" }} />
            <col style={{ width: "10%" }} />
            <col style={{ width: "13%" }} />
            <col style={{ width: "9%" }} />
            <col style={{ width: "24%" }} />
            <col style={{ width: "10%" }} />
            <col style={{ width: "9%" }} />
            <col style={{ width: "9%" }} />
            <col style={{ width: "8%" }} />
          </colgroup>
          <thead className="text-left text-xs uppercase text-muted">
            <tr>
              <SortTh label="JV No." col="jv" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Date" col="date" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Type" col="type" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Ref" col="ref" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Narration" col="narration" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="User" col="user" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Dr" col="debit" sortKey={sortKey} sortDir={sortDir} onSort={onSort} align="right" />
              <SortTh label="Cr" col="credit" sortKey={sortKey} sortDir={sortDir} onSort={onSort} align="right" />
              <th className="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((v) => (
              <Fragment key={v.id}>
                <tr className={`cursor-pointer border-t border-border hover:bg-sunken${v.live === false ? " text-muted" : ""}`} onClick={() => setOpenId(openId === v.id ? "" : v.id)}>
                  <td data-label="JV No." className="font-mono tabular-nums">{v.jvNo || (v.locked || v.taxManaged ? String(v.entryNo) : "")}</td>
                  <td data-label="Date">{formatDate(v.date)}</td>
                  <td data-label="Type">
                    {v.taxManaged ? "VAT / tax JV" : v.type}
                    {v.sourceType === "Tally" ? <span className="ml-2 text-[10px] uppercase text-primary">Imported from Tally</span> : null}
                    {v.sourceType === "QuickBooks" ? <span className="ml-2 text-[10px] uppercase text-primary">Imported from QuickBooks</span> : null}
                    {v.locked ? <span className="ml-2 text-[10px] uppercase text-subtle">locked</span> : null}
                    {v.isReversal ? <span className="ml-2 text-[10px] uppercase text-subtle">audit reversal</span> : null}
                    {v.reversed ? <span className="ml-2 text-[10px] uppercase text-subtle">replaced</span> : null}
                  </td>
                  <td data-label="Ref">{v.refNo}</td>
                  <td data-label="Narration" className="is-name whitespace-normal" title={v.narration}>{v.narration}</td>
                  <td data-label="User" className="text-xs text-muted">{v.createdBy}</td>
                  <td data-label="Dr" className="is-money text-right">{formatCurrency(v.debit)}</td>
                  <td data-label="Cr" className="is-money text-right">{formatCurrency(v.credit)}</td>
                  <td data-label="Actions" className="is-actions" onClick={(e) => e.stopPropagation()}>
                    <RowMenu
                      label={`Actions for journal ${v.jvNo || v.entryNo || v.id}`}
                      items={[
                        can("journals", "view")
                          ? { key: "print", label: "Print", onSelect: () => openPrintPreview("journal", v.id) }
                          : null,
                        v.editable && can("journals", "edit")
                          ? { key: "edit", label: "Edit", onSelect: () => openEdit(v.id) }
                          : null,
                        v.editable && v.locked && staff?.role === "SUPERADMIN" && can("journals", "edit")
                          ? { key: "edit-lines", label: "Edit journal lines", onSelect: () => openEdit(v.id, true) }
                          : null,
                        rowDeleteAllowed(can, settings, "journals", v.deletable ?? !v.locked)
                          ? {
                              key: "del",
                              label: "Delete",
                              destructive: true,
                              onSelect: async () => {
                                const pettyPost = /^PETTY-\d{4}-\d{2}$/.test(v.refNo || "") || v.refNo?.startsWith(PETTY_RANGE_REF);
                                const pettyReason = pettyPost ? await new Promise<string>(resolve => setReopen(() => resolve)) : "";
                                if (pettyPost && !pettyReason) return;
                                let behalf: BehalfChoice | null = null;
                                let pin: string | null;
                                if (staff?.role === "SUPERADMIN") {
                                  behalf = await askBehalf({ action: "delete", madeByDocument: Boolean(v.locked) });
                                  pin = behalf ? "delete" : null;
                                } else {
                                  pin = await confirmHiSecDelete(v.locked ? "Delete this journal? It was made by another screen; the original document will not change. The accounting is reversed." : "Delete this manual journal?");
                                }
                                if (!pin) return;
                                try {
                                  await deleteJournal({ data: { id: v.id, hiSecPin: pin, behalf: behalf || undefined,pettyReason } });
                                  if(pettyPost)await qc.invalidateQueries({predicate:q=>String(q.queryKey[0]).startsWith("petty-")});
                                  await qc.invalidateQueries({queryKey:["dashboard-vat-quarters"]});
                                  await qc.invalidateQueries({queryKey:["tax-return-workspace"]});
                                  list.refetch();
                                } catch (e) {
                                  setErr(e instanceof Error ? e.message : "Delete failed");
                                }
                              },
                            }
                          : null,
                      ]}
                    />
                  </td>
                </tr>
                {openId === v.id && detail.data ? (
                  <tr className="border-t border-border bg-sunken/50">
                    <td colSpan={9} className="is-span" data-label="">
                      <div className="mb-2 text-xs text-muted">
                        {formatJvLabel(detail.data.jvNo, detail.data.entryNo)}
                        {detail.data.createdBy ? ` · Prepared by ${detail.data.createdBy}` : ""}
                        {detail.data.createdAt ? ` · ${formatDate(String(detail.data.createdAt).slice(0, 10))}` : ""}
                      </div>
                      <ResizableListTable listId="journal-postings" className="w-full text-xs">
                        <thead className="text-left text-muted">
                          <tr>
                            <th className="py-1">Account</th>
                            <th>Name</th>
                            <th>Description</th>
                            <th className="text-right">Debit</th>
                            <th className="text-right">Credit</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.data.lines.map((l) => (
                            <tr key={l.id}>
                              <td className="py-1 font-mono">{l.code}</td>
                              <td>{l.name}{l.partyName ? ` · ${l.partyName}` : ""}</td>
                              <td className="text-muted">{l.narration}</td>
                              <td className="text-right tabular-nums">{l.debit ? formatCurrency(l.debit) : ""}</td>
                              <td className="text-right tabular-nums">{l.credit ? formatCurrency(l.credit) : ""}</td>
                            </tr>
                          ))}
                        </tbody>
                      </ResizableListTable>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
            {!filtered.length ? (
              <tr><td className="is-span text-muted" colSpan={9} data-label="">{list.isLoading ? "Loading journals…" : "No journals in this view."}</td></tr>
            ) : null}
          </tbody>
        </ResizableListTable>
      </div>

      </div>
      {behalfAsk ? (
        <OnBehalfDialog
          title={behalfAsk.title}
          points={behalfAsk.points}
          users={behalfAsk.users}
          confirmLabel={behalfAsk.confirmLabel}
          danger={behalfAsk.danger}
          onCancel={() => {
            behalfAsk.resolve(null);
            setBehalfAsk(null);
          }}
          onConfirm={(choice) => {
            behalfAsk.resolve(choice);
            setBehalfAsk(null);
          }}
        />
      ) : null}
      {search.form && !open ? <p className="text-sm text-muted">{err || openErr || (staff && (search.form === "new" ? !canAdd : !canEdit) ? "You do not have permission to open this journal form." : "Opening journal…")}</p> : null}
      {open && (
        <div className={`sjmr-jv-overlay${search.form ? " is-child" : ""}`}>
          <section className={`sjmr-jv-window${maximized ? " is-maximized" : ""}`} role="dialog" aria-modal="true" aria-labelledby="sjmr-jv-title">
            <header className="sjmr-jv-titlebar"><span>General journal · SJMR Accounting</span><div className="flex items-center gap-1"><Button hidden={Boolean(search.form)} variant="ghost" type="button" aria-label={maximized ? "Restore journal window" : "Maximize journal window"} aria-pressed={maximized} onClick={() => setMaximized(v => !v)}>{maximized ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}</Button><Button variant="ghost" type="button" aria-label="Close journal" onClick={() => void closeEditor()}><X className="h-4 w-4" /></Button></div></header>
            <div className="sjmr-jv-heading"><div><h2 id="sjmr-jv-title" className="text-xl font-semibold">{editId ? "Edit journal voucher" : "New journal voucher"}</h2><div className="text-xs text-muted">{editId ? (jvNo || "Assigned on save") : <><span>Number assigned on post</span><NextDocHint kind="journal" label="Next journal" /></>}</div></div><span className="sjmr-jv-currency">{currency}</span></div>
            {err && <Alert tone="danger">{err}</Alert>}
            <div className="sjmr-jv-meta"><Field label="Journal date"><Input type="date" value={date} readOnly={pdcRef.current?.refNo?.startsWith(PETTY_RANGE_REF)} onChange={e => setDate(e.target.value)} /></Field><Field label="Reference No. · optional"><Input readOnly={pdcRef.current?.refNo?.startsWith(PETTY_RANGE_REF)} value={refNo} onChange={e => setRefNo(e.target.value)} /></Field><Field label="Narration"><Input value={narration} placeholder="What is this journal for?" onChange={e => setNarration(e.target.value)} /></Field></div>
            {editId && (createdBy || createdAt) ? (
              <p className="text-xs text-muted">
                Created by {createdBy || "—"}
                {createdAt ? ` · ${formatDate(String(createdAt).slice(0, 10))}` : ""}
                {jvNo ? ` · ${jvNo}` : ""}
              </p>
            ) : null}
            <JournalLines lines={lines} setLines={setLines} accounts={accounts} customers={customers} suppliers={suppliers} jobs={jobs} />
            <footer className="sjmr-jv-footer">
              <div className="sjmr-jv-totals"><p className={Math.abs(dr - cr) >= 0.005 || dr <= 0 ? "text-danger" : "text-success"} aria-live="polite">{Math.abs(dr - cr) < 0.005 && dr > 0 ? "Balanced · difference 0.00" : dr || cr ? `Difference ${formatCurrency(Math.abs(dr - cr))}` : "Enter debit and credit amounts"}</p><div className="sjmr-jv-sums"><span>Debit <strong>{formatCurrency(dr)}</strong></span><span>Credit <strong>{formatCurrency(cr)}</strong></span></div></div>
              <div className="sjmr-jv-actions"><span className="text-xs text-muted">Tab to move between fields</span><div className="flex gap-2">
              {editId && can("journals", "view") ? (
                <Button variant="secondary" type="button" onClick={() => openPrintPreview("journal", editId)}>
                  <Printer className="h-4 w-4" /> Print
                </Button>
              ) : null}
              <Button variant="secondary" type="button" onClick={() => void closeEditor()}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={dr <= 0 || Math.abs(dr - cr) >= 0.005}
                onClick={async () => {
                  if (savingRef.current) return;
                  setErr("");
                  for (const l of lines) {
                    const holding =
                      (l.code === PDC_RECV && Number(l.debit || 0) > 0.004) || (l.code === PDC_PAY && Number(l.credit || 0) > 0.004);
                    if (!holding) continue;
                    const chqErr = requireChequeDetails("PDC", l.chequeNo, l.chequeDate);
                    if (chqErr) {
                      setErr(`Cheque Date and Cheque Number are required on 1005 / 6003 lines. ${chqErr}`);
                      return;
                    }
                  }
                  let behalf: BehalfChoice | null = null;
                  if (editId && staff?.role === "SUPERADMIN") {
                    behalf = await askBehalf({ action: "edit", madeByDocument: editLocked });
                    if (!behalf) return;
                  } else {
                    const ok = await confirmTransactionSave("journal");
                    if (!ok) return;
                  }
                  savingRef.current = true;
                  try {
                    const pdc = pdcRef.current?.pdc;
                    const isRangePost = refNo.startsWith(PETTY_RANGE_REF);
                    const saved = await saveJournal({
                      data: {
                        id: editId || undefined,
                        date,
                        refNo,
                        narration,
                        pdc: pdc || undefined,
                        behalf: behalf || undefined,
                        lines: lines.map((l) => ({
                          code: l.code,
                          debit: l.debit,
                          credit: l.credit,
                          narration: l.narration,
                          partyType: l.code === AR ? "customer" : l.code === AP ? "supplier" : "",
                          partyId: l.partyId,
                          partyName: l.partyName,
                          chequeNo: l.chequeNo,
                          chequeDate: l.chequeDate,
                          jobId: l.jobId || "",
                        })),
                      },
                    });
                    await qc.invalidateQueries({queryKey:["dashboard-vat-quarters"]});
                    await qc.invalidateQueries({queryKey:["tax-return-workspace"]});
                    if (isRangePost) await qc.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith("petty-") });
                    if (pdc && saved?.id && !editId) {
                      pdcRef.current = null;
                    }
                    setOpen(false);
                    resetForm();
                    if (saved?.id) {
                      await storeCommittedDetail(qc, {
                        company: settings?.company_name || "",
                        kind: "journal",
                        id: saved.id,
                        load: () => getJournal({ data: { id: saved.id } }),
                      });
                      setOpenId(saved.id);
                    } else list.refetch();
                    if (search.form) await closeCurrentSurface(Boolean(search.child) || isChildWindow());
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : "Failed");
                  } finally {
                    savingRef.current = false;
                  }
                }}
              >
                {editId ? "Save changes" : "Post journal"}
              </Button>
              </div></div>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}
