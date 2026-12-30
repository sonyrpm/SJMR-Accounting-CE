import { ResizableListTable } from "@/components/list-column-resize";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Alert, Button, Card, Field, Input } from "@/components/ui";
import { gstReturns } from "@/lib/server/gst-returns";
import { downloadTextFile } from "@/lib/download-text";
import { downloadExcel, type ExcelSheet } from "@/lib/report-export";
import { gstState } from "@/lib/tax/packs/in/states";
import { gstReturnSheets } from "@/lib/list-packs";
import { useApp } from "@/lib/use-app";
import { formatDate } from "@/lib/utils";

export const Route = createFileRoute("/_authed/gst-returns")({ component: Page });

type Result = Awaited<ReturnType<typeof gstReturns>>;
type Data = Extract<Result, { blocked: false }>;
type Blocked = Extract<Result, { blocked: true }>;

const num = (n: number) => (Number.isFinite(n) ? n.toFixed(2) : "");
const stateName = (code: string) => gstState(code)?.name || code;

/** Where a flagged document opens. */
function docHref(type: string, id: string) {
  const base = type === "invoice" ? "/invoices" : type === "purchase" ? "/purchases" : type === "credit_note" ? "/credit-notes" : "/debit-notes";
  return `${base}/${id}`;
}

function monthRange() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const pad = (n: number) => String(n).padStart(2, "0");
  const last = new Date(y, m + 1, 0).getDate();
  return { from: `${y}-${pad(m + 1)}-01`, to: `${y}-${pad(m + 1)}-${pad(last)}` };
}

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  if (!rows.length) return <p className="text-sm text-muted">Nothing in this period.</p>;
  return (
    <div className="overflow-x-auto">
      <ResizableListTable listId="gst-return" className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs uppercase text-muted">
            {head.map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-border/60">
              {r.map((c, j) => <td key={j} className={`px-2 py-1 ${typeof c === "number" ? "text-right tabular-nums" : ""}`}>{typeof c === "number" ? num(c) : c}</td>)}
            </tr>
          ))}
        </tbody>
      </ResizableListTable>
    </div>
  );
}

function Page() {
  const { settings } = useApp();
  const [range, setRange] = useState(monthRange);
  const [data, setData] = useState<Data | null>(null);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  // A result belongs to the dates it was prepared for. Changing a date, or a failed reload, drops it so it cannot be downloaded as the new selection.
  const changeRange = (next: { from: string; to: string }) => {
    setRange(next);
    setData(null);
    setBlocked(null);
    setErr("");
  };

  const run = () => {
    setErr("");
    setData(null);
    setBlocked(null);
    setBusy(true);
    void gstReturns({ data: range })
      .then((res) => {
        if (res.blocked) setBlocked(res);
        else setData(res);
      })
      .catch((e) => {
        setData(null);
        setBlocked(null);
        setErr(e instanceof Error ? e.message : "Could not prepare the return data");
      })
      .finally(() => setBusy(false));
  };

  const fp = (d: string) => `${d.slice(5, 7)}${d.slice(0, 4)}`;
  const g1 = data?.gstr1;
  const g3 = data?.gstr3b;

  const gstr1File = () => {
    if (!data || !g1) return;
    const { period: _p, warnings: _w, docs, hsn, nil, gstin, ...sections } = g1;
    void _p; void _w;
    const file = { gstin, fp: fp(range.from), ...sections, hsn: { data: hsn }, nil: { inv: nil }, doc_issue: { doc_det: [{ doc_num: 1, doc_typ: "Invoices for outward supply", docs: [{ num: 1, from: docs.from, to: docs.to, totnum: docs.total, cancel: docs.cancelled, net_issue: docs.total - docs.cancelled }] }] } };
    downloadTextFile(`GSTR1-${gstin}-${fp(range.from)}.json`, JSON.stringify(file, null, 2));
  };
  const gstr3bFile = () => {
    if (!data || !g3) return;
    downloadTextFile(`GSTR3B-${data.company.gstin}-${fp(range.from)}.json`, JSON.stringify({ gstin: data.company.gstin, ret_period: fp(range.from), ...g3 }, null, 2));
  };
  const excel = () => {
    if (!data || !g1 || !g3) return;
    const sheets: ExcelSheet[] = gstReturnSheets({ g1, g3, itc: data.itc }, {
      period: `${range.from} to ${range.to}`,
      company: { company_name: settings?.company_name || data.company.name || "", address: settings?.address, phone: settings?.phone, vat_trn: data.company.gstin },
      stateName,
    });
    void downloadExcel(`GST-returns-${fp(range.from)}`, sheets);
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-semibold">GST Returns</h1>
        <p className="text-sm text-muted">Prepared figures for GSTR-1 and GSTR-3B, the HSN summary and the input tax credit list. The program prepares data and files; it does not file anything.</p>
      </div>
      <Card className="flex flex-wrap items-end gap-3">
        <Field label="From"><Input type="date" value={range.from} onChange={(e) => changeRange({ ...range, from: e.target.value })} /></Field>
        <Field label="To"><Input type="date" value={range.to} onChange={(e) => changeRange({ ...range, to: e.target.value })} /></Field>
        <Button type="button" disabled={busy} onClick={run}>{busy ? "Preparing…" : "Prepare"}</Button>
      </Card>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {blocked ? (
        <Card className="space-y-2">
          <Alert tone="danger">{blocked.message}</Alert>
          <p className="text-sm font-semibold">Documents to resolve ({blocked.issues.length}). Nothing was exported, and no GSTR-1, GSTR-3B, Excel or input credit file can be downloaded for {formatDate(blocked.from)} to {formatDate(blocked.to)} until these are resolved.</p>
          <ul className="space-y-1 text-sm">
            {blocked.issues.map((i, k) => (
              <li key={`${i.docType}-${i.id}-${i.lineId || ""}-${k}`}>
                <a className="text-primary underline" href={docHref(i.docType, i.id)}>{i.text}</a>
                {i.expected != null && i.actual != null ? <span className="text-muted"> (expected {num(i.expected)}, found {num(i.actual)})</span> : null}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted">Opening this page changes nothing. Old documents are not repaired automatically from today's settings; open each document to see it and correct it there.</p>
        </Card>
      ) : null}
      {data && g1 && g3 ? (
        <>
          <Card className="space-y-2">
            <p className="text-sm">{data.company.name} · GSTIN {data.company.gstin} · {formatDate(data.from)} to {formatDate(data.to)}</p>
            <p className="text-xs text-muted">{data.counts.invoices} invoices, {data.counts.creditNotes} credit notes, {data.counts.bills} purchase bills, {data.counts.debitNotes} debit notes.</p>
            {data.warnings.map((w) => <Alert key={w} tone="danger">{w}</Alert>)}
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={gstr1File}>GSTR-1 JSON</Button>
              <Button type="button" variant="secondary" onClick={gstr3bFile}>GSTR-3B JSON</Button>
              <Button type="button" variant="secondary" onClick={excel}>Excel (all tables)</Button>
            </div>
            <p className="text-xs text-muted">Check the figures and the file format against the current portal rules before filing. Export and SEZ invoices marked with a Supply type are listed (6A exports, SEZ as B2B); shipping-bill details and credit notes against them are entered in the portal.</p>
          </Card>
          <Card className="space-y-2">
            <h2 className="font-semibold">GSTR-3B</h2>
            <Table head={["Table", "Taxable", "IGST", "CGST", "SGST"]} rows={[
              ["3.1(a) Outward taxable supplies", g3.outward.txval, g3.outward.iamt, g3.outward.camt, g3.outward.samt],
              ["3.1(b) Zero rated (export / SEZ)", g3.zeroRated.txval, g3.zeroRated.iamt, 0, 0],
              ["3.1(c) Nil rated / exempt", g3.nilExempt.txval, 0, 0, 0],
              ["3.1(d) Inward, reverse charge", g3.reverse.txval, g3.reverse.iamt, g3.reverse.camt, g3.reverse.samt],
              ["4 ITC: reverse charge", 0, g3.itc.rcm.iamt, g3.itc.rcm.camt, g3.itc.rcm.samt],
              ["4 ITC: all other", g3.itc.other.txval, g3.itc.other.iamt, g3.itc.other.camt, g3.itc.other.samt],
              ["4(B) ITC reversed", 0, g3.itc.reversed.iamt, g3.itc.reversed.camt, g3.itc.reversed.samt],
              ["4(D) ITC not allowed (blocked)", 0, g3.itc.ineligible.iamt, g3.itc.ineligible.camt, g3.itc.ineligible.samt],
              ["Net ITC", 0, g3.itc.net.iamt, g3.itc.net.camt, g3.itc.net.samt],
              ["Tax payable before ITC", 0, g3.payable.igst, g3.payable.cgst, g3.payable.sgst],
            ]} />
            {g3.unregistered.length ? (
              <>
                <h3 className="pt-2 text-sm font-semibold">3.2 Inter-state supplies to unregistered persons</h3>
                <Table head={["Place of supply", "Taxable", "IGST"]} rows={g3.unregistered.map((u) => [stateName(u.pos), u.txval, u.iamt])} />
              </>
            ) : null}
            <p className="text-xs text-muted">5. Inward exempt / nil / non-GST: inter-state {num(g3.inwardExempt.inter)}, intra-state {num(g3.inwardExempt.intra)}.</p>
          </Card>
          <Card className="space-y-2">
            <h2 className="font-semibold">GSTR-1</h2>
            <h3 className="text-sm font-semibold">B2B (registered buyers)</h3>
            <Table head={["GSTIN", "Invoice", "Date", "Value", "Place of supply", "Rate", "Taxable", "IGST", "CGST", "SGST"]} rows={g1.b2b.flatMap((p) => p.inv.flatMap((i) => i.itms.map((t) => [p.ctin, i.inum, i.idt, i.val, stateName(i.pos), t.itm_det.rt, t.itm_det.txval, t.itm_det.iamt, t.itm_det.camt, t.itm_det.samt])))} />
            {g1.exp.length > 0 && (
              <>
                <h3 className="pt-2 text-sm font-semibold">Exports (6A)</h3>
                <Table head={["Type", "Invoice", "Date", "Value", "Rate", "Taxable", "IGST"]} rows={g1.exp.flatMap((e) => e.inv.flatMap((i) => i.itms.map((t) => [e.exp_typ, i.inum, i.idt, i.val, t.rt, t.txval, t.iamt])))} />
              </>
            )}
            <h3 className="pt-2 text-sm font-semibold">B2CL (inter-state, unregistered, above 1,00,000)</h3>
            <Table head={["Place of supply", "Invoice", "Date", "Value", "Rate", "Taxable", "IGST"]} rows={g1.b2cl.flatMap((p) => p.inv.flatMap((i) => i.itms.map((t) => [stateName(p.pos), i.inum, i.idt, i.val, t.itm_det.rt, t.itm_det.txval, t.itm_det.iamt])))} />
            <h3 className="pt-2 text-sm font-semibold">B2CS (other unregistered sales)</h3>
            <Table head={["Type", "Place of supply", "Rate", "Taxable", "IGST", "CGST", "SGST"]} rows={g1.b2cs.map((x) => [x.sply_ty, stateName(x.pos), x.rt, x.txval, x.iamt, x.camt, x.samt])} />
            <h3 className="pt-2 text-sm font-semibold">Credit / debit notes</h3>
            <Table head={["GSTIN", "Type", "Note", "Date", "Value", "Rate", "Taxable", "IGST", "CGST", "SGST"]} rows={[
              ...g1.cdnr.flatMap((p) => p.nt.flatMap((n) => n.itms.map((t) => [p.ctin, n.ntty, n.nt_num, n.nt_dt, n.val, t.itm_det.rt, t.itm_det.txval, t.itm_det.iamt, t.itm_det.camt, t.itm_det.samt]))),
              ...g1.cdnur.flatMap((n) => n.itms.map((t) => ["", n.ntty, n.nt_num, n.nt_dt, n.val, t.itm_det.rt, t.itm_det.txval, t.itm_det.iamt, t.itm_det.camt, t.itm_det.samt])),
            ]} />
            <h3 className="pt-2 text-sm font-semibold">HSN / SAC summary</h3>
            <Table head={["HSN / SAC", "Description", "Unit", "Quantity", "Total value", "Taxable", "Rate", "IGST", "CGST", "SGST"]} rows={g1.hsn.map((h) => [h.hsn_sc, h.desc, h.uqc, h.qty, h.val, h.txval, h.rt, h.iamt, h.camt, h.samt])} />
            <h3 className="pt-2 text-sm font-semibold">Nil rated / exempt</h3>
            <Table head={["Supply", "Exempted", "Nil rated"]} rows={g1.nil.map((n) => [n.sply_ty, n.expt_amt, n.nil_amt])} />
          </Card>
          <Card className="space-y-2">
            <h2 className="font-semibold">Input tax credit</h2>
            <Table head={["Date", "Bill", "Supplier", "GSTIN", "Taxable", "IGST", "CGST", "SGST", "Total tax", "Eligible"]} rows={data.itc.map((x) => [x.date, x.number, x.supplier, x.gstin, x.taxable, x.igst, x.cgst, x.sgst, x.total, x.eligible])} />
          </Card>
        </>
      ) : null}
    </div>
  );
}
