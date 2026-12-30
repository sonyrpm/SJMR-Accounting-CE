import { useState } from "react";
import { Alert, Button, Card } from "@/components/ui";
import { einvoiceArchive, type EInvoiceArchiveRow } from "@/lib/server/ae-einvoice";
import { zipStore } from "@/lib/zip-store";
import { localTodayISO } from "@/lib/utils";

/**
 * Fix 629: downloads the e-invoices kept for the record (MD 243 of 2025 Art. 11; MoF guidelines V2.1 section 5.4: kept 5 years and
 * produced to the FTA on request). One ZIP: every e-invoice file as it was sent (or marked as sent) plus an index with the provider
 * state. Reads only; changes nothing.
 */
const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export function archiveIndex(rows: EInvoiceArchiveRow[]): string {
  const head = ["Type", "Number", "Date", "Customer", "File", "Provider", "Mode", "Provider entry", "Status", "Tax authority status", "Marked sent", "Kept on", "UUID"];
  const body = rows.map((r) => [r.kind === "invoice" ? "Invoice" : "Credit note", r.no, r.date, r.customer, r.fileName, r.provider, r.env, r.entryId, r.status, r.taxStatus, r.sentAt, r.archivedAt, r.uuid]);
  return [head, ...body].map((row) => row.map((c) => csvCell(String(c ?? ""))).join(",")).join("\r\n") + "\r\n";
}

export function EInvoiceArchiveCard() {
  const today = localTodayISO();
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const download = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await einvoiceArchive({ data: { from, to } });
      if (!r.rows.length) {
        setMessage({ ok: false, text: "No e-invoice was sent or marked as sent in these dates." });
        return;
      }
      const zip = zipStore([...r.rows.map((x) => ({ name: x.fileName, content: x.content })), { name: "index.csv", content: archiveIndex(r.rows) }]);
      const url = URL.createObjectURL(new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `e-invoice-archive-${from}-to-${to}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage({ ok: true, text: `${r.rows.length} e-invoice${r.rows.length === 1 ? "" : "s"} saved in the ZIP.${r.more ? " There are more: choose shorter dates for the rest." : ""}` });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "The archive could not be made." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-2">
      <h2 className="font-semibold">E-invoice archive</h2>
      <p className="text-sm text-muted">Every e-invoice sent from SJMR (or marked as sent) is kept with the document. The law asks you to keep e-invoices for 5 years and give them to the FTA on request. Download them here as one ZIP (the files and an index).</p>
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <label className="grid gap-1">From<input type="date" aria-label="Archive from" className="h-9 rounded-md border border-border bg-surface px-2" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="grid gap-1">To<input type="date" aria-label="Archive to" className="h-9 rounded-md border border-border bg-surface px-2" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <Button type="button" onClick={() => void download()} disabled={busy}>{busy ? "Preparing..." : "Download e-invoice archive"}</Button>
      </div>
      {message ? <Alert tone={message.ok ? "success" : "warn"}>{message.text}</Alert> : null}
    </Card>
  );
}
