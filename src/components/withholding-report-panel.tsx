import { useEffect, useRef, useState } from "react";
import { LongRows } from "@/components/data-list";
import { Button, Card, Field, FormDialog, Input } from "@/components/ui";
import { saveReportPdf } from "@/lib/pdf-service";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { saveWhtCertificate, withholdingReport } from "@/lib/server/withholding";
import { useApp } from "@/lib/use-app";
import { formatCurrency, formatDate } from "@/lib/utils";
import { CERT_MAX, whtText } from "@/lib/withholding";
import { WHT_SIDE_TITLE, whtSide, withholdingPack, type WhtReport, type WhtReportRow } from "@/lib/withholding-report";

/** Fix 957: Reports > Tax > "Tax kept back" of a General company. The only thing that can be typed here is a certificate number. */
export function WithholdingReportPanel({ from: from0, to: to0, company, currency }: { from: string; to: string; company: string; currency: string }) {
  const { settings, can } = useApp();
  const [from, setFrom] = useState(from0);
  const [to, setTo] = useState(to0);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [data, setData] = useState<WhtReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [outputBusy, setOutputBusy] = useState(false);
  const [err, setErr] = useState("");
  const [edit, setEdit] = useState<WhtReportRow | null>(null);
  const [no, setNo] = useState("");
  const [date, setDate] = useState("");
  const [editErr, setEditErr] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);

  async function run() {
    setBusy(true);
    setErr("");
    try {
      setData(await withholdingReport({ data: { from, to } }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Could not run report");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the report opens; later the Run button
  }, []);

  async function output(how: "print" | "pdf" | "excel") {
    if (!data || busy || lock.current) return;
    lock.current = true;
    setOutputBusy(true);
    setErr("");
    try {
      const pack = withholdingPack(data, currency, { company_name: settings?.company_name || company, address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url });
      if (how === "excel") { await downloadExcel(pack.file, pack.sheets); return; }
      const blocked = printSizeVerdict(pack.fullHtml) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      if (how === "print") printHtml(pack.title, pack.fullHtml, { onError: setErr });
      else {
        const result = await saveReportPdf({ filename: `${pack.file}.pdf`, html: pack.fullHtml, module: "Report" });
        if (!result.ok) throw new Error(result.error || "Could not save PDF.");
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not export report.");
    } finally { lock.current = false; setOutputBusy(false); }
  }

  const open = (r: WhtReportRow) => { setEdit(r); setNo(r.cert); setDate(r.certDate); setEditErr(""); };
  async function saveCert() {
    if (!edit || saving) return;
    setSaving(true);
    setEditErr("");
    try {
      const saved = await saveWhtCertificate({ data: { kind: edit.kind, id: edit.id, taxId: edit.taxId, no, date } });
      setData((d) => (d ? { ...d, rows: d.rows.map((r) => (r.kind === edit.kind && r.id === edit.id && r.taxId === edit.taxId ? { ...r, cert: saved.cert, certDate: saved.certDate } : r)) } : d));
      setEdit(null);
    } catch (ex) {
      setEditErr(ex instanceof Error ? ex.message : "Could not save the certificate.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="space-y-3" data-wht-report="">
      <div>
        <h2 className="text-lg font-semibold">Tax kept back</h2>
        <p className="text-sm text-muted">{company} · {currency} · Withholding tax on receipts and vendor payments, with the certificate numbers.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Button type="button" className="self-end" disabled={busy} onClick={() => void run()}>{busy ? "Running…" : "Run"}</Button>
        {(["print", "pdf", "excel"] as const).map((how) => <Button key={how} type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output(how)}>{how === "print" ? "Print" : how === "pdf" ? "PDF" : "Excel"}</Button>)}
        <label className="flex min-h-11 items-center gap-2 self-end text-sm"><input type="checkbox" className="h-5 w-5" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> Only without a certificate</label>
      </div>
      {err ? <p className="text-sm text-danger">{err}</p> : null}
      {data && !data.rows.length ? <p className="text-sm text-muted">No tax was kept back in these dates.</p> : null}
      {data ? (["sales", "purchases"] as const).map((side) => {
        const s = whtSide(data, side);
        const rows = onlyMissing ? s.rows.filter((r) => !r.cert) : s.rows;
        const balances = data.balances.filter((b) => b.side === side);
        const mayEdit = can(side === "sales" ? "receipts" : "vendorPayments", "edit");
        if (!s.rows.length && !balances.some((b) => b.balance)) return null;
        return (
          <section key={side} className="space-y-2" data-wht-side={side}>
            <h3 className="text-sm font-semibold">{WHT_SIDE_TITLE[side]}</h3>
            <p className="text-sm text-muted">{formatCurrency(s.total)} in these dates{s.missing ? `, ${s.missing} without a certificate` : ""}. {balances.map((b) => `Account ${b.code}: ${formatCurrency(b.balance)} still to ${side === "sales" ? "claim" : "pay"} at ${formatDate(data.to)}`).join(". ")}</p>
            {rows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm [&_td]:py-1.5 [&_td]:pe-3 [&_th]:pe-3">
                  <thead className="text-start text-xs text-muted"><tr><th className="text-start">Date</th><th className="text-start">{side === "sales" ? "Receipt" : "Payment"}</th><th className="text-start">{side === "sales" ? "Customer" : "Vendor"}</th><th className="text-start">{side === "sales" ? "Invoice" : "Bill"}</th><th className="text-start">Tax</th><th className="text-end">Settled</th><th className="text-end">Kept back</th><th className="text-start">Certificate</th></tr></thead>
                  <tbody>
                    <LongRows rows={rows} colSpan={8}>{(r) => (
                      <tr key={`${r.id}-${r.taxId}`} className="border-t border-border">
                        <td className="whitespace-nowrap">{formatDate(r.date)}</td><td>{r.no}</td><td>{r.party}{r.taxNo ? <span className="block text-xs text-muted">{r.taxNo}</span> : null}</td><td>{r.documents}</td><td>{whtText({ name: r.tax, pct: r.pct })}</td>
                        <td className="text-end tabular-nums">{formatCurrency(r.settled)}</td><td className="text-end font-medium tabular-nums">{formatCurrency(r.amount)}</td>
                        <td>{r.cert}{r.certDate ? <span className="block text-xs text-muted">{formatDate(r.certDate)}</span> : null}
                          {mayEdit ? <button type="button" className="block min-h-8 text-xs font-medium text-primary hover:underline" aria-label={`${r.cert ? "Change" : "Add"} certificate of ${r.no}`} onClick={() => open(r)}>{r.cert ? "Change" : "Add"}</button> : r.cert ? null : <span className="text-warn">Missing</span>}
                        </td>
                      </tr>
                    )}</LongRows>
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        );
      }) : null}
      {edit ? (
        <FormDialog title={`Certificate of ${edit.no}`} busy={saving} onClose={() => { if (!saving) setEdit(null); }} footer={<><Button type="button" variant="secondary" disabled={saving} onClick={() => setEdit(null)}>Cancel</Button><Button type="button" disabled={saving} onClick={() => void saveCert()}>{saving ? "Saving…" : "Save"}</Button></>}>
          <div className="grid gap-3">
            <p className="text-sm">{edit.party} · {whtText({ name: edit.tax, pct: edit.pct })} · {formatCurrency(edit.amount)}</p>
            <Field label="Certificate no."><Input maxLength={CERT_MAX} value={no} onChange={(e) => setNo(e.target.value)} /></Field>
            <Field label="Certificate date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <p className="text-xs text-muted">Only the certificate is saved. The voucher and its journal do not change.</p>
            {editErr ? <p className="text-sm text-danger">{editErr}</p> : null}
          </div>
        </FormDialog>
      ) : null}
    </Card>
  );
}
