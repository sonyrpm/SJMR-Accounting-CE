import { useState, type Dispatch, type SetStateAction } from "react";
import { Plus } from "lucide-react";
import { Alert, Button, Field, Input } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { JobSelect, type useJobChoices } from "@/components/job-picker";
import { RowMenu } from "@/components/row-menu";
import { formatCurrency } from "@/lib/utils";
import { nid } from "@/lib/ids";

export type JournalLine = {
  id: string; code: string; debit: number; credit: number; narration: string;
  partyId: string; partyName: string; chequeNo: string; chequeDate: string; jobId: string;
};

type Account = { code: string; name: string; balance?: number };
type Party = { id: string; code: string; name: string };

export function JournalLines({ lines, setLines, accounts, customers, suppliers, jobs }: {
  lines: JournalLine[]; setLines: Dispatch<SetStateAction<JournalLine[]>>;
  accounts: Account[]; customers: Party[]; suppliers: Party[]; jobs: ReturnType<typeof useJobChoices>;
}) {
  const [selected, setSelected] = useState("");
  const [details, setDetails] = useState("");
  const [showJobs, setShowJobs] = useState(false);
  const hasParties = lines.some(l => l.code === "2000" || l.code === "5000");
  const selectedLine = lines.find(l => l.id === selected) || lines[0];
  const account = accounts.find(a => a.code === selectedLine?.code);
  const detail = lines.find(l => l.id === details);
  const patch = (id: string, change: Partial<JournalLine>) => setLines(p => p.map(l => l.id === id ? { ...l, ...change } : l));
  return <>
    <div className="sjmr-jv-lines-heading">
      <span className="font-medium">Journal lines <span className="text-muted font-normal">· {lines.length} lines · one voucher</span></span>
      {jobs.enabled ? <button type="button" className="text-primary" aria-pressed={showJobs} onClick={() => setShowJobs(v => !v)}>{showJobs ? "Hide job column" : "Show job column"}</button> : null}
    </div>
    {jobs.enabled && jobs.error ? <Alert tone="danger">{jobs.error}</Alert> : null}
    <div className="sjmr-jv-lines-scroll">
      <table className="sjmr-jv-lines" aria-label="Journal ledger lines">
        <thead><tr><th className="sjmr-jv-row-no">#</th><th className="sjmr-jv-ledger">Ledger</th>{hasParties ? <th className="sjmr-jv-party">Name *</th> : null}<th className="sjmr-jv-description">Line narration</th>{jobs.enabled && showJobs ? <th className="sjmr-jv-job">Job</th> : null}<th className="sjmr-jv-amount">Debit</th><th className="sjmr-jv-amount">Credit</th><th className="sjmr-jv-options"><span className="sr-only">Line options</span></th></tr></thead>
        <tbody>{lines.map((l, index) => {
          const parties = l.code === "2000" ? customers : l.code === "5000" ? suppliers : null;
          const pdc = l.code === "1005" || l.code === "6003";
          const chequeRequired = (l.code === "1005" && l.debit > 0.004) || (l.code === "6003" && l.credit > 0.004);
          return <tr key={l.id} data-journal-line={l.id} className={selectedLine?.id === l.id ? "is-selected" : undefined} onFocusCapture={() => setSelected(l.id)}>
            <td className="sjmr-jv-row-no">{index + 1}</td>
            <td><SearchSelect items={accounts.map(a => ({ id: a.code, name: a.name, code: a.code }))} value={l.code} onChange={code => patch(l.id, { code, partyId: "", partyName: "", chequeNo: code === "1005" || code === "6003" ? l.chequeNo : "", chequeDate: code === "1005" || code === "6003" ? l.chequeDate : "" })} placeholder="Search ledger" getLabel={a => `${a.code} ${a.name}`} /></td>
            {hasParties ? <td>{parties ? <SearchSelect items={parties} value={l.partyId} onChange={(id, party) => patch(l.id, { partyId: id, partyName: party?.name || "" })} placeholder={l.code === "2000" ? "Customer name *" : "Supplier name *"} getLabel={p => `${p.code} ${p.name}`} /> : <span className="text-muted">—</span>}</td> : null}
            <td><Input aria-label={`Line narration ${index + 1}`} placeholder="Optional description" value={l.narration} onChange={e => patch(l.id, { narration: e.target.value })} /></td>
            {jobs.enabled && showJobs ? <td><JobSelect jobs={jobs.jobs} value={l.jobId} onChange={jobId => patch(l.id, { jobId })} /></td> : null}
            <td><Input aria-label={`Debit line ${index + 1}`} type="number" inputMode="decimal" step="any" min="0" placeholder="—" value={l.debit || ""} onChange={e => patch(l.id, { debit: Number(e.target.value), credit: 0 })} /></td>
            <td><Input aria-label={`Credit line ${index + 1}`} type="number" inputMode="decimal" step="any" min="0" placeholder="—" value={l.credit || ""} onChange={e => patch(l.id, { credit: Number(e.target.value), debit: 0 })} /></td>
            <td className="sjmr-jv-options"><div className="flex items-center justify-end">
              {pdc ? <button type="button" className={`sjmr-jv-cheque ${chequeRequired && (!l.chequeNo || !l.chequeDate) ? "text-danger" : "text-primary"}`} onClick={() => { setSelected(l.id); setDetails(l.id); }} aria-label={`Cheque details for line ${index + 1}`}>{chequeRequired && (!l.chequeNo || !l.chequeDate) ? "Cheque *" : "Cheque"}</button> : null}
              <RowMenu label={`Options for line ${index + 1}`} items={[{ key: "details", label: "Line details", onSelect: () => { setSelected(l.id); setDetails(l.id); } }, { key: "remove", label: "Remove line", destructive: true, disabled: lines.length <= 2, onSelect: () => setLines(p => p.length > 2 ? p.filter(x => x.id !== l.id) : p) }]} />
            </div></td>
          </tr>;
        })}</tbody>
      </table>
      <div className="sjmr-jv-add"><Button variant="ghost" type="button" onClick={() => { const id = nid(); setLines(p => [...p, { id, code: accounts[0]?.code || "11005", debit: 0, credit: 0, narration: "", partyId: "", partyName: "", chequeNo: "", chequeDate: "", jobId: "" }]); setSelected(id); }}><Plus className="h-4 w-4" /> Add line</Button></div>
    </div>
    <div className="sjmr-jv-ledger-balance">{account ? <span>{account.code} {account.name} · Balance {formatCurrency(account.balance ?? 0)}</span> : <span>Select a ledger to see its balance</span>}</div>
    {detail ? <div className="sjmr-jv-detail-backdrop" onClick={e => { if (e.target === e.currentTarget) setDetails(""); }}>
      <section className="sjmr-jv-line-detail" role="dialog" aria-modal="true" aria-label="Journal line details" onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); setDetails(""); } }}>
        <div className="flex items-center justify-between gap-3"><h3 className="font-semibold">Line {lines.indexOf(detail) + 1} details</h3><Button variant="ghost" type="button" onClick={() => setDetails("")}>Close</Button></div>
        <p className="text-sm text-muted">{accounts.find(a => a.code === detail.code)?.name || detail.code}</p>
        {jobs.enabled ? <Field label="Job"><JobSelect jobs={jobs.jobs} value={detail.jobId} onChange={jobId => patch(detail.id, { jobId })} /></Field> : null}
        {detail.code === "1005" || detail.code === "6003" ? <div className="grid gap-3 sm:grid-cols-2"><Field label="Cheque Number"><Input aria-label="Cheque Number" value={detail.chequeNo} onChange={e => patch(detail.id, { chequeNo: e.target.value })} /></Field><Field label="Cheque Date"><Input aria-label="Cheque Date" type="date" value={detail.chequeDate} onChange={e => patch(detail.id, { chequeDate: e.target.value })} /></Field></div> : null}
        {!jobs.enabled && detail.code !== "1005" && detail.code !== "6003" ? <p className="text-sm text-muted">All fields for this ledger are shown on its row.</p> : null}
        <div className="flex justify-end"><Button type="button" onClick={() => setDetails("")}>Done</Button></div>
      </section>
    </div> : null}
  </>;
}
