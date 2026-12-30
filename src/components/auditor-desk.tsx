import { ResizableListTable } from "@/components/list-column-resize";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Card, Field, Input } from "@/components/ui";
import { ReportHome } from "@/components/report-home";
import { DocRefLink, ReportDrill } from "@/components/doc-ref-link";
import { auditFindingTarget } from "@/lib/auditor-link";
import { useApp } from "@/lib/use-app";
import type { AuditResult } from "@/lib/auditor-check";
import { downloadExcel, type ExcelSheet } from "@/lib/report-export";
import { designSheet } from "@/lib/list-packs";
import { heavyJobBlocked } from "@/lib/resource-guard";
import { isModuleEnabled, jobWorkOn } from "@/lib/module-flags";
import { packFeatures } from "@/lib/tax/party-tax";
import { openAppPath } from "@/lib/doc-window";
import { money } from "@/lib/money";
import { PartyBalanceFixDialog } from "@/components/party-balance-fix-dialog";

type Tab = "check" | "reports" | "trail" | "tools";
const LIMIT = 100;

export function AuditorDesk({ auditTrail }: { auditTrail: ReactNode }) {
  const { settings, can, staff } = useApp();
  const [tab, setTab] = useState<Tab>("check");
  const [result, setResult] = useState<AuditResult | null>(null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const [outputBusy, setOutputBusy] = useState(false);
  const [query, setQuery] = useState(""), [severity, setSeverity] = useState("all"), [page, setPage] = useState(0);
  const [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`), [to, setTo] = useState(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; });
  const [account, setAccount] = useState(""), [statement, setStatement] = useState(""), [deposits, setDeposits] = useState("0"), [cheques, setCheques] = useState("0"), [reference, setReference] = useState("");
  const [fixing, setFixing] = useState<{ side: "customer" | "supplier"; id: string } | null>(null), [notice, setNotice] = useState("");
  const running = useRef(false), generation = useRef(0);
  const allowed = can("logs", "view"), reportsAllowed = can("reports", "view");
  const canClear = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";
  const canFixParty = (side: string) => can(side === "customer" ? "customers" : "vendors", "edit");
  const currency = settings?.currency || "";
  const amount = (value: number) => `${currency} ${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`.trim();

  useEffect(() => {
    const clear = () => { generation.current++; setResult(null); setStatement(""); setDeposits("0"); setCheques("0"); setReference(""); setAccount(""); };
    window.addEventListener("sjmr-books-changed", clear);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- generation is a counter, not a DOM ref: the cleanup must bump its latest value so late answers are dropped
    return () => { generation.current++; window.removeEventListener("sjmr-books-changed", clear); };
  }, []);

  async function run() {
    if (running.current) return;
    running.current = true; setBusy(true); setErr(""); setResult(null); setPage(0);
    const request = ++generation.current;
    try {
      const { runFullAudit } = await import("@/lib/server/auditor");
      if (generation.current !== request) return;
      const next = await runFullAudit();
      if (generation.current === request) setResult(next);
    } catch (e) { if (generation.current === request) setErr(e instanceof Error ? e.message : "Audit check failed. No result was produced."); }
    finally { running.current = false; setBusy(false); }
  }

  function sheets(): ExcelSheet[] {
    if (!result) return [];
    const company = settings?.company_name || "";
    return [
      { name: "Overview", title: "Auditor — full transaction check", headers: ["Item", "Value"], rows: [["Company", settings?.company_name || ""], ["Generated", result.generatedAt], ["Scope", result.scope], ["Status", result.status], ["Errors", result.errors], ["Warnings", result.warnings], ["Incomplete sections", result.incomplete], ["Areas this audit does not check", result.notCovered], ["Journal headers", result.vouchers], ["Journal lines", result.lines], ["Live journals", result.liveVouchers], ["Live debit", result.debit], ["Live credit", result.credit], ["Difference", result.difference], ["Limitation", "Automated book checks only. External evidence, completeness of unrecorded transactions, historical aging, stock counts and bank matching require review. Existing audit-history visibility and retention rules apply."]] },
      designSheet("auditor-findings", ["severity", "check", "type", "id", "reference", "detail"], result.findings.map(f => [f.severity, f.check, f.type, f.id, f.reference, f.detail]), { name: "Findings", company }),
      designSheet("auditor-coverage", ["section", "status", "rows", "detail"], result.coverage.map(c => [c.name, c.status, c.rows, c.detail]), { name: "Coverage", company }),
      designSheet("auditor-balances", ["account", "name", "type", "debit", "credit", "net"], result.balances.map(b => [b.code, b.name, b.type, b.debit, b.credit, b.balance]), { name: "Live account balances", company }),
      designSheet("auditor-journals", ["id", "number", "date", "source", "sourceId", "status", "debit", "credit", "difference", "reversalOf", "replacedBy"], result.journals.map(j => [j.id, j.number, j.date, j.source, j.sourceId, j.status, j.debit, j.credit, j.difference, j.reversalOf, j.replacedBy]), { name: "Journal register", company }),
    ];
  }
  // Fix 164: the full audit has about 20,000 rows. A PDF of that froze a PC, so there is no Print / PDF here: the Excel file holds every row.
  async function output() {
    if (!result || outputBusy) return;
    setOutputBusy(true); setErr("");
    try {
      const busy = await heavyJobBlocked();
      if (busy) { setErr(busy); return; }
      await downloadExcel("SJMR-Auditor-Full-Check", sheets());
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not export audit report"); }
    finally { setOutputBusy(false); }
  }
  const matching = result?.findings.filter(f => (severity === "all" || f.severity === severity) && `${f.check} ${f.reference} ${f.detail} ${f.type}`.toLowerCase().includes(query.trim().toLowerCase())) || [];
  const lastPage = Math.max(0, Math.ceil(matching.length / LIMIT) - 1);
  const current = Math.min(page, lastPage);
  const selected = result?.balances.find(b => b.code === account);
  const worksheetValid = Boolean(selected && statement.trim() && [statement, deposits, cheques].every(v => v.trim() && Number.isFinite(Number(v))) && Number(deposits) >= 0 && Number(cheques) >= 0);
  const adjusted = money(Number(statement) + Number(deposits) - Number(cheques));
  const gap = money((selected?.balance || 0) - adjusted);

  if (!allowed) return <Alert tone="danger">You do not have permission to view Auditor.</Alert>;
  return <div className="space-y-4">
    <div><h1 className="font-display text-2xl font-semibold">Auditor</h1><p className="text-sm text-muted">{settings?.company_name} · Audit Trail, reports and transaction checks.</p></div>
    <nav className="flex flex-wrap gap-2" aria-label="Auditor sections">{([['check', 'Full audit check'], ['reports', 'Reports'], ['trail', 'Audit Trail'], ['tools', 'Review tools']] as [Tab,string][]).map(([key,label]) => <Button key={key} variant={tab === key ? "primary" : "secondary"} onClick={() => setTab(key)} aria-pressed={tab === key}>{label}</Button>)}</nav>
    {err ? <Alert tone="danger">{err}</Alert> : null}
    {notice ? <Alert tone="success">{notice}</Alert> : null}
    {fixing ? <PartyBalanceFixDialog side={fixing.side} partyId={fixing.id} canPost={can("journals", "add")} canClear={canClear} onClose={() => setFixing(null)} onDone={message => { setFixing(null); setNotice(message); void run(); }} /> : null}
    {tab === "trail" ? auditTrail : null}
    {tab === "reports" ? <Card className="space-y-4">
      <h2 className="font-semibold">All company reports</h2>
      <div className="flex flex-wrap gap-3"><Field label="From"><Input type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field><Field label="To"><Input type="date" value={to} onChange={e => setTo(e.target.value)} /></Field></div>
      <p className="text-sm text-muted">Reports open with their existing permissions and calculations. Due lists show current outstanding; they are not historical aging. Review the basis on each stock and reconciliation report.</p>
      {reportsAllowed ? <ReportHome selected="" payroll={can("payroll","view") && isModuleEnabled(settings?.module_flags,"payroll")} jobs={can("jobs","view") && jobWorkOn(settings)} tax={packFeatures(settings?.tax_regime || "").partyState ? "gst" : String(settings?.tax_regime || "").toUpperCase() === "GEN" ? "none" : "vat"} onOpen={id => {
        if (!from || !to || from > to) { setErr("Select a valid report period."); return; }
        setErr(""); void openAppPath(`/reports?${new URLSearchParams({ tab: id, from, to })}`, `auditor-report:${id}`).then(message => { if (message) setErr(message); }).catch(e => setErr(e instanceof Error ? e.message : "Could not open report"));
      }} /> : <Alert tone="danger">Reports access is not enabled for this user.</Alert>}
    </Card> : null}
    {tab === "check" ? <>
      <Card className="space-y-3"><h2 className="font-semibold">Full transaction check</h2>
        <p className="text-sm text-muted">One run checks all available transactions in this company, including historical dates. It reports issues and coverage gaps without changing the books. Keep this page open until it finishes.</p>
        <div className="flex flex-wrap gap-2"><Button disabled={busy || !reportsAllowed} onClick={() => void run()}>{busy ? "Checking transactions…" : "Run Full Audit Check"}</Button><Button variant="secondary" disabled={!result || outputBusy || busy} onClick={() => void output()}>Export full report</Button></div>
        {!reportsAllowed ? <Alert tone="danger">The existing Reports view permission is required to run transaction checks.</Alert> : null}
        <p role="status" aria-live="polite" className="text-sm">{busy ? "Reading one consistent snapshot and checking journals, documents, allocations, inventory and tax…" : result ? `${result.status} · ${result.errors} errors · ${result.warnings} warnings · ${result.incomplete} incomplete sections · ${result.notCovered} areas not checked` : "No check has been run. The result is a snapshot; rerun after any changes."}</p>
      </Card>
      {result ? <>
        <Card className="space-y-3"><h2 className="font-semibold">{result.status}</h2><p className="text-sm text-muted">Generated {result.generatedAt}. {result.scope}</p>
          <div className="grid gap-3 sm:grid-cols-3"><div>Errors <strong className="block text-red-600">{result.errors}</strong></div><div>Warnings <strong className="block">{result.warnings}</strong></div><div>Incomplete sections <strong className="block">{result.incomplete}</strong></div></div>
          {result.notCovered ? <p className="text-sm text-muted">This audit has no check for {result.notCovered} areas (see Check coverage, status "notChecked"). A clean result says nothing about them.</p> : null}
          <p className="text-sm">{result.vouchers} journals · {result.lines} lines · {result.liveVouchers} live journals</p><p className="text-sm">Live debit {amount(result.debit)} · credit {amount(result.credit)} · difference {amount(result.difference)}</p>
          <p className="text-sm text-muted">These are automated book checks, not an audit opinion. Bank statements, physical stock, missing transactions, confirmations and historical aging need separate review. Audit Trail keeps its existing visibility and retention rules.</p>
        </Card>
        <Card className="space-y-3"><h2 className="font-semibold">Errors and warnings</h2><div className="flex flex-wrap gap-3"><Input aria-label="Search audit findings" placeholder="Search findings" value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} /><select className="rounded border border-border bg-surface p-2" aria-label="Finding severity" value={severity} onChange={e => { setSeverity(e.target.value); setPage(0); }}><option value="all">All findings</option><option value="error">Errors</option><option value="warning">Warnings</option></select></div>
          <div className="overflow-x-auto"><ResizableListTable listId="auditor-findings" className="w-full text-left text-sm"><thead><tr><th className="p-2">Severity</th><th className="p-2">Check</th><th className="p-2">Document</th><th className="p-2">Details</th></tr></thead><tbody>{matching.slice(current * LIMIT, (current + 1) * LIMIT).map((f,i) => <tr key={`${f.check}:${f.id}:${i}`} className="border-t border-border"><td className={`p-2 ${f.severity === "error" ? "text-red-600" : ""}`}>{f.severity}</td><td className="p-2">{f.check}</td><td className="p-2">{findingLink(f)}</td><td className="min-w-64 p-2">{f.detail}{f.check === "Party balance review" && f.id && canFixParty(f.type) ? <div className="mt-1"><Button variant="secondary" onClick={() => { setNotice(""); setFixing({ side: f.type === "customer" ? "customer" : "supplier", id: f.id }); }}>Fix opening balance</Button></div> : null}</td></tr>)}</tbody></ResizableListTable></div>
          {!matching.length ? <p className="text-sm">No findings match this filter. Check coverage below.</p> : null}
          <div className="flex items-center gap-3"><Button variant="secondary" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</Button><span className="text-sm">Page {current + 1} of {lastPage + 1} · {matching.length} findings · export includes all</span><Button variant="secondary" disabled={current >= lastPage} onClick={() => setPage(current + 1)}>Next</Button></div>
        </Card>
        <Card className="space-y-3"><h2 className="font-semibold">Check coverage</h2><div className="overflow-x-auto"><ResizableListTable listId="audit-coverage" className="w-full text-left text-sm"><thead><tr><th className="p-2">Section</th><th className="p-2">Status</th><th className="p-2">Rows</th><th className="p-2">Details</th></tr></thead><tbody>{result.coverage.map((c,i) => <tr key={i} className="border-t border-border"><td className="p-2">{c.name}</td><td className="p-2">{c.status}</td><td className="p-2">{c.rows}</td><td className="p-2">{c.detail}</td></tr>)}</tbody></ResizableListTable></div></Card>
      </> : null}
    </> : null}
    {tab === "tools" ? <Card className="space-y-4"><h2 className="font-semibold">Bank / cash reconciliation worksheet</h2><p className="text-sm text-muted">Run the full check first. Compare a snapshot account balance with supporting evidence at the same cut-off. This is a manual worksheet, not automatic statement matching. Values stay in this screen only; export before leaving.</p>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Book account"><select className="w-full rounded border border-border bg-surface p-2" value={account} onChange={e => setAccount(e.target.value)}><option value="">Select an account</option>{result?.balances.filter(b => b.type === "ASSET" || b.type === "LIABILITY").map(b => <option key={b.code} value={b.code}>{b.code} · {b.name}</option>)}</select></Field><Field label="Evidence reference / statement date"><Input value={reference} onChange={e => setReference(e.target.value)} /></Field><Field label="Statement closing balance (signed)"><Input type="number" step="any" value={statement} onChange={e => setStatement(e.target.value)} /></Field><Field label="Deposits not yet on statement"><Input type="number" min="0" step="any" value={deposits} onChange={e => setDeposits(e.target.value)} /></Field><Field label="Payments not yet on statement"><Input type="number" min="0" step="any" value={cheques} onChange={e => setCheques(e.target.value)} /></Field></div>
      {worksheetValid ? <p>Book {amount(selected!.balance)} · adjusted statement {amount(adjusted)} · difference <strong>{amount(gap)}</strong></p> : <p className="text-sm text-muted">Choose an account and enter valid statement amounts.</p>}
      <Button variant="secondary" disabled={!worksheetValid || outputBusy} onClick={() => { setOutputBusy(true); setErr(""); void downloadExcel("SJMR-Auditor-Reconciliation-Worksheet", [{ name: "Worksheet", headers: ["Item", "Value"], rows: [["Company", settings?.company_name || ""], ["Snapshot time", result?.generatedAt || ""], ["Account", account], ["Evidence reference", reference], ["Book net debit less credit", selected!.balance], ["Statement", Number(statement)], ["Deposits outstanding", Number(deposits)], ["Payments outstanding", Number(cheques)], ["Adjusted statement", adjusted], ["Difference", gap]] }]).catch(e => setErr(e instanceof Error ? e.message : "Could not export worksheet")).finally(() => setOutputBusy(false)); }}>Export worksheet</Button>
    </Card> : null}
  </div>;
}

/** Document cell: party rows open the customer / supplier statement, item rows the stock movements, others the journal or document. */
function findingLink(f: { check: string; type: string; id: string; reference: string }) {
  const target = auditFindingTarget(f);
  const label = f.reference || f.id || f.type;
  if (target.mode === "drill") return <ReportDrill path={target.path} windowKey={target.windowKey} title={target.title} label={label} />;
  if (target.mode === "doc") return <DocRefLink kind={target.kind} id={f.id} no={label} />;
  return <>{label}</>;
}
