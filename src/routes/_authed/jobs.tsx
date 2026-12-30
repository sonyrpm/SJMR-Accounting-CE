import { ResizableListTable } from "@/components/list-column-resize";
import { exportReportPdf } from "@/lib/report-pdf";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { labelWithBalance, partyListsOn } from "@/lib/party-lists";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { rowMatchesQuery } from "@/lib/list-columns";
import { addJobExpense, addJobHours, addJobVariation, deleteJob, deleteJobHours, deleteJobRelated, deleteJobVariation, getJob, listJobAccounts, listJobs, previewJobRemoval, saveJob, updateJobHours, updateJobVariation } from "@/lib/server/jobs";
import { listPostableAccounts } from "@/lib/server/income-accounts";
import { AccountPicker, type AccountChoice } from "@/components/account-picker";
import { listCustomers } from "@/lib/server/masters";
import { billingAmount } from "@/lib/job-engine";
import { jobWorkReport } from "@/lib/server/job-reports";
import { jobLedgerPack } from "@/lib/list-packs";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { ReportPreview } from "@/components/report-preview";
import { jobStatusLocks, type JobSettings } from "@/lib/job-settings";
import { money } from "@/lib/money";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Button, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { guardNewWindowClick, openAppPath } from "@/lib/doc-window";
import { isSuperAdminId } from "@/lib/super-admin";
import { useListSort } from "@/components/data-list";
import { RowMenu } from "@/components/row-menu";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { deleteButtonsHidden, rowDeleteAllowed } from "@/lib/delete-visibility";
import { compareList, type SortKind } from "@/lib/list-order";
import { childSearchFlag, locationKeepingChild } from "@/lib/ui-prefs";

export const Route = createFileRoute("/_authed/jobs")({
  validateSearch: (s: Record<string, unknown>): { id?: string; child?: "1" } => ({
    id: typeof s.id === "string" && s.id.trim() ? s.id.trim() : undefined,
    child: childSearchFlag(s.child),
  }),
  component: Page,
});

const STATUSES = ["Planning", "Active", "On Hold", "Closed", "Cancelled"];

function moneyLabel(n: number) {
  return formatCurrency(n);
}

function Page() {
  const { can, staff, settings } = useApp();
  const search = Route.useSearch();
  const nav = useNavigate();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["jobs"], queryFn: () => listJobs() });
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const { sortKey, sortDir, onSort } = useListSort("jobs");
  const jobs = useMemo(() => {
    const filtered = (list.data?.jobs || []).filter((j) => {
      return rowMatchesQuery(`${j.jobNo} | ${j.name} | ${j.customerName} | ${j.customerPhone || ""} | ${j.status} | ${j.description} | ${j.startDate} | ${j.customerSearch || ""}`, q);
    });
    if (!sortKey) return filtered;
    const kind: SortKind = sortKey === "doc" ? "doc" : sortKey === "status" ? "status" : "text";
    const read = (j: (typeof filtered)[number]) => sortKey === "name" ? j.name : sortKey === "customer" ? j.customerName : sortKey === "status" ? j.status : j.jobNo;
    return [...filtered].sort((a, b) => compareList(read(a), read(b), kind, sortDir) || a.id.localeCompare(b.id));
  }, [list.data, q, sortKey, sortDir]);
  const selected = search.id || "";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">Jobs</h1>
          <p className="text-sm text-muted">Cost and revenue come from posted journals. Receipts are not job revenue.</p>
        </div>
      </div>
      {err && <Alert tone="danger">{err}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      {list.isError ? (
        <Alert tone="danger">{list.error instanceof Error ? list.error.message : "Job Work is not available"}</Alert>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        <Card className="space-y-3">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search job, customer, city, address" />
          <div className="flex flex-wrap gap-1 text-xs">
            {([
              ["doc", "No"],
              ["name", "Name"],
              ["customer", "Customer"],
              ["status", "Status"],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="sjmr-sort rounded-md border border-border px-2"
                aria-pressed={sortKey === key}
                onClick={() => onSort(key)}
              >
                {label}{sortKey === key ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
              </button>
            ))}
          </div>
          <div className="max-h-[28rem] space-y-1 overflow-y-auto">
            {jobs.map((j) => (
              <button
                key={j.id}
                type="button"
                onClick={() => {
                  setErr("");
                  setOk("");
                  void nav({ to: "/jobs", search: { id: j.id } });
                }}
                className={`block w-full rounded-md px-2 py-2 text-left text-sm ${selected === j.id ? "bg-primary text-primary-fg" : "hover:bg-sunken"}`}
              >
                <div className="font-medium">{j.jobNo}</div>
                <div className={selected === j.id ? "text-primary-fg/80" : "text-muted"}>{j.name}</div>
                <div className={`text-xs ${selected === j.id ? "text-primary-fg/70" : "text-muted"}`}>{j.status}{j.customerName ? ` · ${j.customerName}` : ""}</div>
              </button>
            ))}
            {!list.isLoading && jobs.length === 0 ? <p className="text-sm text-muted">No jobs yet.</p> : null}
          </div>
        </Card>
        <div className="space-y-4">
          {can("jobs", "add") || can("jobs", "edit") ? (
            <JobEditor
              prefs={list.data?.prefs}
              onSaved={async (id) => {
                await qc.invalidateQueries({ queryKey: ["jobs"] });
                setOk("Job saved");
                void nav({ to: "/jobs", search: { id } });
              }}
              onError={setErr}
            />
          ) : null}
          {selected ? (
            <JobDetail
              id={selected}
              canAdd={can("jobs", "add")}
              canEdit={can("jobs", "edit")}
              canDelete={rowDeleteAllowed(can, settings, "jobs", true, staff?.role)}
              hideDelete={deleteButtonsHidden(settings, staff?.role)}
              superAdmin={isSuperAdminId(staff?.user_id)}
              onChanged={() => {
                void qc.invalidateQueries({ queryKey: ["job", selected] });
                void qc.invalidateQueries({ queryKey: ["jobs"] });
              }}
              onDeleted={() => {
                void qc.invalidateQueries({ queryKey: ["jobs"] });
                void nav({ to: "/jobs", search: {} });
              }}
              onError={setErr}
              onOk={setOk}
            />
          ) : (
            <p className="text-sm text-muted">Select a job to see cost, billing and profit. Figures follow the general ledger.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function JobEditor({
  prefs,
  onSaved,
  onError,
}: {
  prefs?: JobSettings;
  onSaved: (id: string) => Promise<void>;
  onError: (m: string) => void;
}) {
  const { settings: appSettings, can: appCan } = useApp();
  const smartLists = partyListsOn(appSettings, appCan("partyLists", "view"));
  const [customers, setCustomers] = useState<Array<{ id: string; name: string; customer_code: string; balance?: number }>>([]);
  const [name, setName] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [status, setStatus] = useState<"Active" | "Planning">(prefs?.defaultStatus || "Active");
  const [estimated, setEstimated] = useState("");
  const [contract, setContract] = useState("");
  const [description, setDescription] = useState("");
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [billingMethod, setBillingMethod] = useState<"item" | "percentage" | "both">(prefs?.billingMethod || "both");
  const [incomeAccount, setIncomeAccount] = useState(prefs?.incomeAccount || "10000");
  const [incomeTouched, setIncomeTouched] = useState(false);
  const [revenueAccounts, setRevenueAccounts] = useState<AccountChoice[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    listCustomers({ data: { q: "" } }).then(setCustomers).catch(() => {});
    listPostableAccounts().then((rows) => setRevenueAccounts(rows.revenue)).catch(() => {});
  }, []);
  useEffect(() => {
    if (prefs?.defaultStatus) setStatus(prefs.defaultStatus);
    if (prefs?.billingMethod) setBillingMethod(prefs.billingMethod);
    if (!incomeTouched && prefs?.incomeAccount) setIncomeAccount(prefs.incomeAccount);
  }, [prefs?.defaultStatus, prefs?.billingMethod, prefs?.incomeAccount, incomeTouched]);
  return (
    <Card className="grid gap-3 sm:grid-cols-2">
      <h2 className="font-semibold sm:col-span-2">New job</h2>
      <Field label="Job name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Customer">
        <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
          <option value="">{prefs?.allowInternal ? "Internal job" : "Select customer"}</option>
          {customers.map((c) => <option key={c.id} value={c.id}>{labelWithBalance(`${c.customer_code} · ${c.name}`, c.balance, smartLists)}</option>)}
        </Select>
      </Field>
      <Field label="Status">
        <Select value={status} onChange={(e) => setStatus(e.target.value === "Planning" ? "Planning" : "Active")}>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
      </Field>
      <Field label="Start date"><Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} /></Field>
      <Field label="Estimated value"><Input type="number" value={estimated} onChange={(e) => setEstimated(e.target.value)} /></Field>
      <Field label="Contract value"><Input type="number" value={contract} onChange={(e) => setContract(e.target.value)} /></Field>
      <Field label="Billing method">
        <Select value={billingMethod} onChange={(e) => setBillingMethod(e.target.value === "item" || e.target.value === "percentage" ? e.target.value : "both")}>
          <option value="item">Item / quantity</option>
          <option value="percentage">Percentage</option>
          <option value="both">Both</option>
        </Select>
      </Field>
      <Field label="Income account">
        <AccountPicker accounts={revenueAccounts} value={incomeAccount} onChange={(code) => { setIncomeTouched(true); setIncomeAccount(code); }} placeholder="Search revenue account" />
      </Field>
      <Field label="Description" className="sm:col-span-2"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      <div>
        <Button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            onError("");
            try {
              const r = await saveJob({
                data: {
                  name,
                  customerId,
                  status,
                  estimatedValue: Number(estimated) || 0,
                  contractValue: Number(contract) || 0,
                  description,
                  startDate,
                  billingMethod,
                  incomeAccount,
                },
              });
              setName("");
              setContract("");
              setEstimated("");
              setDescription("");
              await onSaved(r.id);
            } catch (e) {
              onError(e instanceof Error ? e.message : "Could not save job");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Saving…" : "Save job"}
        </Button>
      </div>
    </Card>
  );
}

function JobDetail({
  id,
  canAdd,
  canEdit,
  canDelete,
  hideDelete,
  superAdmin,
  onChanged,
  onDeleted,
  onError,
  onOk,
}: {
  id: string;
  canAdd: boolean;
  canEdit: boolean;
  canDelete: boolean;
  hideDelete: boolean;
  superAdmin: boolean;
  onChanged: () => void;
  onDeleted: () => void;
  onError: (m: string) => void;
  onOk: (m: string) => void;
}) {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["job", id], queryFn: () => getJob({ data: { id } }) });
  const accounts = useQuery({ queryKey: ["job-accounts"], queryFn: () => listJobAccounts() });
  const [billPct, setBillPct] = useState("");
  const [varAmount, setVarAmount] = useState("");
  const [varNotes, setVarNotes] = useState("");
  const [emp, setEmp] = useState("");
  const [hours, setHours] = useState("");
  const [rate, setRate] = useState("");
  const [expAmount, setExpAmount] = useState("");
  const [expNote, setExpNote] = useState("");
  const [expAccount, setExpAccount] = useState("");
  const [payAccount, setPayAccount] = useState("");
  const [busy, setBusy] = useState("");
  const [hourEdit, setHourEdit] = useState<{ id: string; employeeName: string; date: string; hours: string; rate: string; notes: string } | null>(null);
  const [varEdit, setVarEdit] = useState<{ id: string; date: string; amount: string; notes: string } | null>(null);
  const [removalOpen, setRemovalOpen] = useState(false);
  const [revenueAccounts, setRevenueAccounts] = useState<AccountChoice[]>([]);
  useEffect(() => {
    listPostableAccounts().then((rows) => setRevenueAccounts(rows.revenue)).catch((error: unknown) => {
      onError(error instanceof Error ? error.message : "Could not load income accounts");
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loads again only when the job changes
  }, [id]);
  useEffect(() => {
    const pref = q.data?.prefs.expenseAccount || "";
    if (pref) setExpAccount((cur) => cur || pref);
  }, [q.data]);
  const detail = q.data;
  const preview = useMemo(() => {
    if (!detail) return 0;
    return billingAmount(detail.summary.revised, Number(billPct) || 0, detail.prefs.roundTo || 10);
  }, [detail, billPct]);
  if (q.isLoading) return <p className="text-sm text-muted">Loading job…</p>;
  if (q.isError || !detail) return <Alert tone="danger">{q.error instanceof Error ? q.error.message : "Job not found"}</Alert>;
  const job = detail.job;
  const s = detail.summary;
  const locked = jobStatusLocks(job.status);
  const method = job.billingMethod || detail.prefs.billingMethod;
  const showPercent = detail.prefs.allowPercentage && method !== "item";
  const showItem = detail.prefs.allowItem && method !== "percentage";
  const billedPct = s.billedPct;
  const pctKnown = typeof billedPct === "number";
  const room = pctKnown ? money(detail.prefs.maxBillingPct - billedPct) : 0;
  let running = 0;
  const history = detail.billing.map((b) => {
    if (b.status === "posted") running = money(running + b.percent);
    return { ...b, cumulative: b.status === "posted" ? running : null };
  });
  const openInvoice = (pct?: number) => {
    const amount = pct ? billingAmount(s.revised, pct, detail.prefs.roundTo || 10) : 0;
    const params = new URLSearchParams();
    params.set("jobId", job.id);
    if (job.jobNo) params.set("jobNo", job.jobNo);
    if (job.customerId) params.set("customerId", job.customerId);
    if (job.customerName) params.set("customerName", job.customerName);
    if (pct) {
      params.set("billPct", String(pct));
      params.set("billAmount", String(amount));
    }
    const path = `/invoices/new?${params.toString()}`;
    void openAppPath(path, "sjmr_invoice_new", "New invoice").then((message) => {
      if (!message) return;
      if (message.startsWith("Window settings")) {
        void nav({ href: locationKeepingChild(path) });
        return;
      }
      onError(message);
    });
  };
  return (
    <div className="space-y-4">
      <Card className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-semibold">{job.jobNo} · {job.name}</h2>
            <p className="text-sm text-muted">{job.customerName || "No customer"} · {job.status}{job.startDate ? ` · ${formatDate(job.startDate)}` : ""}</p>
            {job.description ? <p className="text-sm">{job.description}</p> : null}
            {canEdit ? (
              <div className="mt-2 max-w-sm">
                <Field label="Income account">
                  <AccountPicker
                    accounts={revenueAccounts}
                    value={job.incomeAccount || detail.prefs.incomeAccount || "10000"}
                    onChange={(code) => {
                      onError("");
                      void saveJob({
                        data: {
                          id: job.id,
                          name: job.name,
                          customerId: job.customerId,
                          status: job.status,
                          estimatedValue: job.estimatedValue,
                          contractValue: job.contractValue,
                          description: job.description,
                          startDate: job.startDate,
                          billingMethod: job.billingMethod,
                          incomeAccount: code,
                        },
                      }).then(() => {
                        onOk("Income account saved. It applies to new invoice lines only.");
                        onChanged();
                      }).catch((error: unknown) => onError(error instanceof Error ? error.message : "Could not save the income account"));
                    }}
                  />
                </Field>
                <p className="text-xs text-muted">{job.incomeAccount ? "Saved on this job." : "No account saved yet. New lines use the Job Work default until you choose one."}</p>
              </div>
            ) : (
              <p className="text-sm">Income account {job.incomeAccount || detail.prefs.incomeAccount || "10000"}</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {showItem && canAdd && !locked ? (
              <Button type="button" variant="secondary" onClick={() => openInvoice()}>Create sales invoice</Button>
            ) : null}
            {canDelete ? (
              <Button
                type="button"
                variant="secondary"
                disabled={busy === "delete"}
                onClick={() => {
                  const label = `${job.jobNo} ${job.name}`.trim();
                  setBusy("delete");
                  onError("");
                  void (async () => {
                    const pin = await confirmHiSecDelete(`Delete job ${label}? Posted journals stay. This removes the job from active Jobs only when nothing live is attached.`);
                    if (!pin) {
                      setBusy("");
                      return;
                    }
                    try {
                      const result = await deleteJob({ data: { id: job.id, hiSecPin: pin } });
                      onOk(result?.outcome || "Deleted from active Jobs");
                      onDeleted();
                    } catch (e: unknown) {
                      onError(e instanceof Error ? e.message : "Could not delete job");
                    } finally {
                      setBusy("");
                    }
                  })();
                }}
              >
                {busy === "delete" ? "Deleting…" : "Delete job"}
              </Button>
            ) : null}
            {superAdmin && !hideDelete ? (
              <Button type="button" variant="danger" onClick={() => setRemovalOpen(true)}>
                Delete Job and related transactions
              </Button>
            ) : null}
          </div>
        </div>
        {locked ? <p className="text-sm text-muted">This job is closed. New cost and billing are locked. Posted history stays. Memo delete is still audited.</p> : null}
        {superAdmin && removalOpen ? (
          <RemovalPanel
            jobId={job.id}
            jobNo={job.jobNo}
            jobName={job.name}
            onClose={() => setRemovalOpen(false)}
            onError={onError}
            onOk={onOk}
            onDeleted={onDeleted}
          />
        ) : null}
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Revised contract" value={moneyLabel(s.revised)} hint={`Original ${moneyLabel(job.contractValue)} + variations ${moneyLabel(s.variationSum)}`} />
        <Stat label="Billed" value={s.billedPct == null ? "N/A" : `${s.billedPct}%`} hint={s.billedPct == null ? "No revised contract" : moneyLabel(s.billedAmount)} />
        <Stat label="Unbilled" value={moneyLabel(s.unbilled)} hint={s.overbilled > 0.009 ? `Overbilled ${moneyLabel(s.overbilled)}` : "Revised contract minus net contract billing"} />
        <Stat label="Estimated value" value={moneyLabel(job.estimatedValue)} hint="Not the same as contract value" />
        <Stat label="Posted revenue" value={moneyLabel(s.revenue)} hint="Invoices and credit notes only" />
        <Stat label="Posted cost" value={moneyLabel(s.expense)} hint="Expense accounts on the job" />
        <Stat label="Job result" value={moneyLabel(s.result)} hint="Posted revenue minus posted cost" />
        <Stat label="Material / WIP" value={moneyLabel(s.material)} hint="Inventory on the job. Not in the result." />
      </div>
      <Card className="grid gap-2 text-sm sm:grid-cols-2">
        <div>Billing progress <span className="font-medium">{s.billedPct == null ? "N/A" : `${s.billedPct}%`}</span>{s.overbilled > 0.009 ? <span className="text-muted"> Overbilled {moneyLabel(s.overbilled)}. This is not clamped to 100%.</span> : null}</div>
        <div>Cost progress <span className="font-medium">{s.revised > 0 ? money(s.expense / s.revised * 100) : 0}%</span> <span className="text-muted">Cost progress is not physical completion.</span></div>
        <div>Hour memo <span className="font-medium">{moneyLabel(s.hourMemo)}</span> <span className="text-muted">{detail.prefs.labourMethod === "hours" ? "Shown apart from posted cost. Do not also post payroll to this job." : detail.prefs.labourMethod === "payroll" ? "Payroll journals are the labour cost. Hours are a note only." : "A note only. Job cost is the posted journals."}</span></div>
        <div>Overhead memo <span className="font-medium">{moneyLabel(s.overheadMemo)}</span> <span className="text-muted">{detail.prefs.overheadPosts ? "Posts only when a journal is raised." : "Not posted to the ledger."}</span></div>
      </Card>

      {showPercent ? (
        <Card className="space-y-3">
          <h3 className="font-semibold">Percentage billing</h3>
          <div className="grid gap-2 text-sm sm:grid-cols-2">
            <div>Revised contract {moneyLabel(s.revised)}</div>
            <div>Previously billed {s.billedPct == null ? "N/A" : `${s.billedPct}%`} · {moneyLabel(s.billedAmount)}</div>
            <div>This bill {billPct || 0}% · {moneyLabel(preview)}</div>
            <div>After this bill {pctKnown ? money((s.billedPct || 0) + (Number(billPct) || 0)) : "N/A"}% · remaining now {room < 0 ? 0 : room}%</div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Billing %"><Input className="w-28" type="number" value={billPct} onChange={(e) => setBillPct(e.target.value)} /></Field>
            <Button
              type="button"
              disabled={!canAdd || locked || busy === "bill" || !pctKnown}
              onClick={() => {
                const pct = Number(billPct);
                if (!(pct > 0)) {
                  onError("Billing percentage must be greater than zero");
                  return;
                }
                if (pct - room > 0.009) {
                  onError(`Cannot bill ${pct}%. Only ${room < 0 ? 0 : room}% remains available.`);
                  return;
                }
                onError("");
                openInvoice(pct);
              }}
            >
              Create invoice
            </Button>
          </div>
          <p className="text-xs text-muted">The invoice opens unsaved. The net amount stays the rounded billing amount. Saving records this percentage. It is not worked out later from the invoice.</p>
          <div className="overflow-x-auto">
            <ResizableListTable listId="job-items" className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted">
                <tr><th className="py-1">Date</th><th>Invoice</th><th className="text-right">%</th><th className="text-right">Amount</th><th className="text-right">Cumulative %</th><th>Status</th></tr>
              </thead>
              <tbody>
                {history.map((b) => (
                  <tr key={b.id} className="border-t border-border">
                    <td className="py-1">{b.date ? formatDate(b.date) : ""}</td>
                    <td>{b.creditNoteId ? <DocWindowLink href={`/credit-notes/${b.creditNoteId}`} title="Credit note">{b.creditNoteNo || "Credit note"}</DocWindowLink> : b.invoiceId ? <DocWindowLink href={`/invoices/${b.invoiceId}`} title="Invoice">{b.invoiceNo || "Invoice"}</DocWindowLink> : "—"}</td>
                    <td className="text-right tabular-nums">{b.percent}</td>
                    <td className="text-right tabular-nums">{moneyLabel(b.amount)}</td>
                    <td className="text-right tabular-nums">{b.cumulative == null ? "" : b.cumulative}</td>
                    <td>{b.creditNoteId ? "Credit adjustment" : "Posted"}</td>
                  </tr>
                ))}
                {history.length === 0 ? <tr><td className="py-2 text-muted" colSpan={6}>No billing yet.</td></tr> : null}
              </tbody>
            </ResizableListTable>
          </div>
        </Card>
      ) : null}

      {detail.prefs.allowVariations ? (
        <Card className="space-y-2">
          <h3 className="font-semibold">Contract variations</h3>
          <p className="text-xs text-muted">Original contract stays {moneyLabel(job.contractValue)}. Approved variations change only the revised value used for billing.</p>
          {detail.variations.map((v) => (
            <div key={v.id} className="space-y-1 text-sm">
              {varEdit?.id === v.id ? (
                <div className="flex flex-wrap items-end gap-2">
                  <Field label="Date"><Input type="date" value={varEdit.date} onChange={(e) => setVarEdit({ ...varEdit, date: e.target.value })} /></Field>
                  <Field label="Amount"><Input className="w-32" type="number" value={varEdit.amount} onChange={(e) => setVarEdit({ ...varEdit, amount: e.target.value })} /></Field>
                  <Field label="Notes"><Input value={varEdit.notes} onChange={(e) => setVarEdit({ ...varEdit, notes: e.target.value })} /></Field>
                  <Button type="button" variant="secondary" disabled={busy === v.id} onClick={async () => {
                    setBusy(v.id);
                    onError("");
                    try {
                      await updateJobVariation({
                        data: {
                          id: v.id,
                          jobId: job.id,
                          amount: Number(varEdit.amount),
                          date: varEdit.date,
                          notes: varEdit.notes,
                          expected: { date: v.date, amount: v.amount, notes: v.notes },
                        },
                      });
                      setVarEdit(null);
                      onOk("Variation updated");
                      onChanged();
                    } catch (e) {
                      onError(e instanceof Error ? e.message : "Could not update variation");
                    } finally {
                      setBusy("");
                    }
                  }}>Save</Button>
                  <Button type="button" variant="ghost" onClick={() => setVarEdit(null)}>Cancel</Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span>{formatDate(v.date)} · {moneyLabel(v.amount)} {v.notes}</span>
                  <RowMenu
                    label={`Actions for variation ${moneyLabel(v.amount)}`}
                    items={[
                      canEdit && !locked ? { key: "edit", label: "Edit", onSelect: () => setVarEdit({ id: v.id, date: v.date, amount: String(v.amount), notes: v.notes }) } : null,
                      canDelete ? {
                        key: "del",
                        label: "Delete",
                        destructive: true,
                        disabled: busy === v.id,
                        onSelect: async () => {
                          const label = `${moneyLabel(v.amount)} on ${job.jobNo}`;
                          setBusy(v.id);
                          onError("");
                          const pin = await confirmHiSecDelete(`Delete variation ${label}? The revised contract must still cover posted billing. This does not post a journal.`);
                          if (!pin) {
                            setBusy("");
                            return;
                          }
                          try {
                            await deleteJobVariation({ data: { id: v.id, jobId: job.id, hiSecPin: pin, expected: { date: v.date, amount: v.amount, notes: v.notes } } });
                            onOk("Variation deleted");
                            onChanged();
                          } catch (e) {
                            onError(e instanceof Error ? e.message : "Could not delete variation");
                          } finally {
                            setBusy("");
                          }
                        },
                      } : null,
                    ]}
                  />
                </div>
              )}
            </div>
          ))}
          {canEdit && !locked ? (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Amount"><Input className="w-32" type="number" value={varAmount} onChange={(e) => setVarAmount(e.target.value)} /></Field>
              <Field label="Notes"><Input value={varNotes} onChange={(e) => setVarNotes(e.target.value)} /></Field>
              <Button type="button" variant="secondary" disabled={busy === "var"} onClick={async () => {
                setBusy("var");
                onError("");
                try {
                  await addJobVariation({ data: { jobId: job.id, amount: Number(varAmount), notes: varNotes } });
                  setVarAmount("");
                  setVarNotes("");
                  onOk("Variation saved");
                  onChanged();
                } catch (e) {
                  onError(e instanceof Error ? e.message : "Could not save variation");
                } finally {
                  setBusy("");
                }
              }}>Add variation</Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      {detail.prefs.enableHours ? (
        <Card className="space-y-2">
          <h3 className="font-semibold">Employee hours</h3>
          <p className="text-xs text-muted">
            {detail.prefs.labourMethod === "payroll"
              ? "Labour cost comes from payroll. These hours are not posted."
              : "These hours are not posted to the accounts. They are a memo only."}
          </p>
          {detail.hours.map((h) => (
            <div key={h.id} className="space-y-1 text-sm">
              {hourEdit?.id === h.id ? (
                <div className="flex flex-wrap items-end gap-2">
                  <Field label="Employee"><Input value={hourEdit.employeeName} onChange={(e) => setHourEdit({ ...hourEdit, employeeName: e.target.value })} /></Field>
                  <Field label="Date"><Input type="date" value={hourEdit.date} onChange={(e) => setHourEdit({ ...hourEdit, date: e.target.value })} /></Field>
                  <Field label="Hours"><Input className="w-24" type="number" value={hourEdit.hours} onChange={(e) => setHourEdit({ ...hourEdit, hours: e.target.value })} /></Field>
                  <Field label="Rate"><Input className="w-28" type="number" value={hourEdit.rate} onChange={(e) => setHourEdit({ ...hourEdit, rate: e.target.value })} /></Field>
                  <Field label="Notes"><Input value={hourEdit.notes} onChange={(e) => setHourEdit({ ...hourEdit, notes: e.target.value })} /></Field>
                  <Button type="button" variant="secondary" disabled={busy === h.id} onClick={async () => {
                    setBusy(h.id);
                    onError("");
                    try {
                      await updateJobHours({
                        data: {
                          id: h.id,
                          jobId: job.id,
                          employeeName: hourEdit.employeeName,
                          date: hourEdit.date,
                          hours: Number(hourEdit.hours),
                          costRate: Number(hourEdit.rate) || 0,
                          notes: hourEdit.notes,
                          expected: { employeeName: h.employeeName, date: h.date, hours: h.hours, costRate: h.costRate, notes: h.notes },
                        },
                      });
                      setHourEdit(null);
                      onOk("Hours updated. Not posted to the ledger.");
                      onChanged();
                    } catch (e) {
                      onError(e instanceof Error ? e.message : "Could not update hours");
                    } finally {
                      setBusy("");
                    }
                  }}>Save</Button>
                  <Button type="button" variant="ghost" onClick={() => setHourEdit(null)}>Cancel</Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span>{formatDate(h.date)} · {h.employeeName || "Employee"} · {h.hours} h × {moneyLabel(h.costRate)}{h.notes ? ` · ${h.notes}` : ""}</span>
                  <RowMenu
                    label={`Actions for hours ${h.employeeName || "employee"}`}
                    items={[
                      canEdit && !locked ? { key: "edit", label: "Edit", onSelect: () => setHourEdit({ id: h.id, employeeName: h.employeeName, date: h.date, hours: String(h.hours), rate: String(h.costRate), notes: h.notes }) } : null,
                      canDelete ? {
                        key: "del",
                        label: "Delete",
                        destructive: true,
                        disabled: busy === h.id,
                        onSelect: async () => {
                          const who = h.employeeName || "Employee";
                          setBusy(h.id);
                          onError("");
                          const pin = await confirmHiSecDelete(`Delete hours for ${who} on ${job.jobNo}? This memo is not on the ledger.`);
                          if (!pin) {
                            setBusy("");
                            return;
                          }
                          try {
                            await deleteJobHours({
                              data: {
                                id: h.id,
                                jobId: job.id,
                                hiSecPin: pin,
                                expected: { employeeName: h.employeeName, date: h.date, hours: h.hours, costRate: h.costRate, notes: h.notes },
                              },
                            });
                            onOk("Hours deleted. Not posted to the ledger.");
                            onChanged();
                          } catch (e) {
                            onError(e instanceof Error ? e.message : "Could not delete hours");
                          } finally {
                            setBusy("");
                          }
                        },
                      } : null,
                    ]}
                  />
                </div>
              )}
            </div>
          ))}
          {canAdd && !locked && detail.prefs.labourMethod !== "payroll" ? (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Employee"><Input value={emp} onChange={(e) => setEmp(e.target.value)} /></Field>
              <Field label="Hours"><Input className="w-24" type="number" value={hours} onChange={(e) => setHours(e.target.value)} /></Field>
              <Field label="Rate"><Input className="w-28" type="number" value={rate} onChange={(e) => setRate(e.target.value)} /></Field>
              <Button type="button" variant="secondary" disabled={busy === "hours"} onClick={async () => {
                setBusy("hours");
                onError("");
                try {
                  await addJobHours({ data: { jobId: job.id, employeeName: emp, hours: Number(hours), costRate: Number(rate) || 0 } });
                  setHours("");
                  onOk("Hours saved");
                  onChanged();
                } catch (e) {
                  onError(e instanceof Error ? e.message : "Could not save hours");
                } finally {
                  setBusy("");
                }
              }}>Add hours</Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      {detail.prefs.enableDirectExpense ? (
        <Card className="space-y-2">
          <h3 className="font-semibold">Direct expense</h3>
          <p className="text-xs text-muted">Posts a balanced journal. The expense line carries the job. Cash or bank does not. Open the journal from the job ledger to correct it. One line is never deleted on its own.</p>
          {canAdd && !locked ? (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Amount"><Input className="w-32" type="number" value={expAmount} onChange={(e) => setExpAmount(e.target.value)} /></Field>
              <Field label="Expense account">
                <Select value={expAccount} onChange={(e) => setExpAccount(e.target.value)}>
                  <option value="">Select</option>
                  {(accounts.data?.expenses || []).map((row) => (
                    <option key={row.code} value={row.code}>{row.code} · {row.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Paid from">
                <Select value={payAccount} onChange={(e) => setPayAccount(e.target.value)}>
                  <option value="">Select cash or bank</option>
                  {(accounts.data?.payments || []).map((row) => (
                    <option key={row.code} value={row.code}>{row.code} · {row.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Narration"><Input value={expNote} onChange={(e) => setExpNote(e.target.value)} /></Field>
              <Button type="button" variant="secondary" disabled={busy === "exp"} onClick={async () => {
                setBusy("exp");
                onError("");
                try {
                  if (!payAccount) throw new Error("Select the cash or bank account");
                  await addJobExpense({
                    data: {
                      jobId: job.id,
                      amount: Number(expAmount),
                      narration: expNote,
                      expenseAccount: expAccount || detail.prefs.expenseAccount,
                      cashAccount: payAccount,
                    },
                  });
                  setExpAmount("");
                  setExpNote("");
                  onOk("Expense posted");
                  onChanged();
                } catch (e) {
                  onError(e instanceof Error ? e.message : "Could not post expense");
                } finally {
                  setBusy("");
                }
              }}>Post expense</Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card className="space-y-2">
        <h3 className="font-semibold">Job ledger</h3>
        <p className="text-xs text-muted">Cash, bank, tax, receivables and payables are listed only when tagged, and they are not job cost or job revenue. The detailed ledger opens the Job Work report. It does not post anything.</p>
        <JobLedgerTools jobId={job.id} />
        <div className="overflow-x-auto">
          <ResizableListTable listId="jobs" className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr><th className="py-1">Date</th><th>Source</th><th>Account</th><th>Narration</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th>Counts as</th></tr>
            </thead>
            <tbody>
              {detail.ledger.map((l, i) => (
                <tr key={`${l.voucherId}-${i}`} className="border-t border-border">
                  <td className="py-1">{l.date ? formatDate(l.date) : ""}</td>
                  <td><LedgerLink row={l} /></td>
                  <td>{l.account} {l.accountName}</td>
                  <td className="text-muted">{l.narration}</td>
                  <td className="text-right tabular-nums">{l.debit ? moneyLabel(l.debit) : ""}</td>
                  <td className="text-right tabular-nums">{l.credit ? moneyLabel(l.credit) : ""}</td>
                  <td>{l.bucket === "revenue" ? "Revenue" : l.bucket === "expense" ? "Cost" : l.bucket === "material" ? "Material" : "Not counted"}</td>
                </tr>
              ))}
              {detail.ledger.length === 0 ? <tr><td className="py-2 text-muted" colSpan={7}>No posted lines for this job.</td></tr> : null}
            </tbody>
          </ResizableListTable>
        </div>
      </Card>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card className="space-y-1">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-muted">{hint}</div>
    </Card>
  );
}

function LedgerLink({ row }: { row: { sourceType: string; sourceId: string; voucherId: string; ref: string } }) {
  const label = row.ref || row.sourceType || "Journal";
  const href = jobDocHref(row);
  if (!href) return <span>{label}</span>;
  return <DocWindowLink href={href} title={label}>{label}</DocWindowLink>;
}

function jobDocHref(row: { sourceType: string; sourceId: string; voucherId: string }) {
  if (row.sourceType === "Invoice" && row.sourceId) return `/invoices/${row.sourceId}`;
  if (row.sourceType === "Purchase" && row.sourceId) return `/purchases/${row.sourceId}`;
  if (row.sourceType === "CreditNote" && row.sourceId) return `/credit-notes/${row.sourceId}`;
  if (row.sourceType === "DebitNote" && row.sourceId) return `/debit-notes/${row.sourceId}`;
  if (row.voucherId) return `/journals?open=${encodeURIComponent(row.voucherId)}`;
  return "";
}

function DocWindowLink({ href, title, children }: { href: string; title: string; children: string }) {
  return (
    <a href={href} className="text-primary hover:underline" onClick={(event) => guardNewWindowClick(event, href, href, title)}>
      {children}
    </a>
  );
}

type RemovalDoc = { id: string; no: string; amount: number; href: string; note: string; shared: boolean };

function RemovalDocs({ title, rows }: { title: string; rows: RemovalDoc[] }) {
  if (!rows.length) return null;
  return (
    <div className="text-sm">
      <div className="font-medium">{title} ({rows.length})</div>
      <ul className="mt-1 space-y-1">
        {rows.map((row) => (
          <li key={row.id}>
            <DocWindowLink href={row.href} title={row.no || title}>{row.no || title}</DocWindowLink>
            {row.amount ? ` · ${moneyLabel(row.amount)}` : ""}
            {row.shared ? " · shared with another job" : ""}
            <div className="text-xs text-muted">{row.note}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RemovalPanel({
  jobId,
  jobNo,
  jobName: _jobName,
  onClose,
  onError,
  onOk,
  onDeleted,
}: {
  jobId: string;
  jobNo: string;
  jobName: string;
  onClose: () => void;
  onError: (m: string) => void;
  onOk: (m: string) => void;
  onDeleted: () => void;
}) {
  const q = useQuery({ queryKey: ["job-removal", jobId], queryFn: () => previewJobRemoval({ data: { id: jobId } }) });
  const [typed, setTyped] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const preview = q.data;
  const blocked = !preview || preview.outcome === "blocked";
  const ready = Boolean(preview && !blocked && typed === jobNo && pin.trim());
  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">Delete Job and related transactions</h3>
          <p className="text-xs text-muted">Read-only preview. Invoices, purchases, receipts and journals are not deleted from here.</p>
        </div>
        <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
      </div>
      {q.isLoading ? <p className="text-sm text-muted">Checking related records…</p> : null}
      {q.isError ? <Alert tone="danger">{q.error instanceof Error ? q.error.message : "Could not preview job removal"}</Alert> : null}
      {preview ? (
        <div className="space-y-2">
          <p className="text-sm">{preview.job.jobNo} · {preview.job.name} · {preview.job.customerName || "No customer"} · {preview.job.status}</p>
          <p className="text-sm">Memo hours {preview.hours.length}. Variations {preview.variations.length}. Inactive billing rows {preview.staleBilling}. Live billing rows {preview.liveBilling}. Posted journal lines kept {preview.historicalVouchers}.</p>
          <p className="text-xs text-muted">{preview.stockNote}</p>
          <p className="text-xs text-muted">{preview.vatNote}</p>
          {preview.blockers.length ? (
            <Alert tone="danger">Nothing was changed. Blocked by {preview.blockers.join(", ")}. Use the document links. A shared document stays.</Alert>
          ) : (
            <Alert tone="success">
              No live accounting document blocks this job. Confirming removes {preview.removes?.hours || 0} hour row(s), {preview.removes?.variations || 0} variation(s) and {preview.removes?.staleBilling || 0} inactive billing row(s). Accounting documents deleted: 0. Outcome: {preview.outcomeLabel}.
            </Alert>
          )}
          <RemovalDocs title="Invoices" rows={preview.invoices} />
          <RemovalDocs title="Credit notes" rows={preview.creditNotes} />
          <RemovalDocs title="Receipts" rows={preview.receipts} />
          <RemovalDocs title="Purchases" rows={preview.purchases} />
          <RemovalDocs title="Debit notes" rows={preview.debitNotes} />
          <RemovalDocs title="Supplier payments" rows={preview.supplierPayments} />
          <RemovalDocs title="Direct job expenses" rows={preview.expenses} />
          <RemovalDocs title="Payroll" rows={preview.payroll} />
          <RemovalDocs title="Other journals" rows={preview.manuals} />
          {preview.hours.length ? (
            <p className="text-sm">Hours to remove: {preview.hours.map((row) => `${row.employeeName || "Employee"} ${row.hours}h`).join(", ")}</p>
          ) : null}
          {preview.variations.length ? (
            <p className="text-sm">Variations to remove: {preview.variations.map((row) => moneyLabel(row.amount)).join(", ")}</p>
          ) : null}
          {!blocked ? (
            <div className="flex flex-wrap items-end gap-2">
              <Field label={`Type ${jobNo} to confirm`}>
                <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
              </Field>
              <Field label="Hi-Sec PIN">
                <Input type="password" value={pin} onChange={(e) => setPin(e.target.value)} autoComplete="off" />
              </Field>
              <Button
                type="button"
                variant="danger"
                disabled={!ready || busy}
                onClick={async () => {
                  if (!pin.trim()) {
                    onError("Enter the Hi-Sec PIN. Nothing was removed.");
                    return;
                  }
                  setBusy(true);
                  onError("");
                  try {
                    const result = await deleteJobRelated({ data: { id: jobId, jobNo: typed, hiSecPin: pin } });
                    setPin("");
                    onOk(result.outcome);
                    onDeleted();
                  } catch (e) {
                    setPin("");
                    onError(e instanceof Error ? e.message : "Could not remove the job");
                    void q.refetch();
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? "Removing…" : preview.outcomeLabel}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function JobLedgerTools({ jobId }: { jobId: string }) {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState(today);
  const [html, setHtml] = useState("");
  const [title, setTitle] = useState("Detailed Job Ledger");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    setErr("");
    try {
      const data = await jobWorkReport({
        data: { report: "job-ledger", jobId, from, to, lifetime: !from },
      });
      const pack = jobLedgerPack({ title: data.title, basis: data.basis, filters: data.filters, currency: data.currency, company: data.company, columns: data.columns, rows: data.rows, totals: data.totals, notes: data.notes, sections: data.sections, from, to });
      const doc = pack.fullHtml;
      setTitle(data.title);
      return { data, doc, pack };
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not open the detailed ledger");
      return null;
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => { void openAppPath(`/reports?tab=job-ledger&job=${encodeURIComponent(jobId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, `sjmr_job_ledger_${jobId}`, "Detailed job ledger"); }}>Detailed Ledger</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => { void load().then((hit) => { if (hit) setHtml(hit.doc); }); }}>Print preview</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => { void load().then((hit) => { if (hit) printHtml(hit.data.title, hit.doc, { onError: setErr }); }); }}>Print</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => { void load().then((hit) => { if (hit) exportReportPdf(hit.data.title, hit.doc, { onError: setErr }); }); }}>PDF</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => {
          void load().then((hit) => {
            if (!hit) return;
            downloadExcel(`${hit.data.report}-${jobId}.xlsx`, hit.pack.sheets);
          });
        }}>Excel</Button>
      </div>
      <p className="text-xs text-muted">{from ? `Period ${from} to ${to}.` : `Full history through ${to}.`} Leave From empty for full history. PDF saves through the same renderer as invoices.</p>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {html ? <ReportPreview title={title} html={html} onClose={() => setHtml("")} /> : null}
    </div>
  );
}
