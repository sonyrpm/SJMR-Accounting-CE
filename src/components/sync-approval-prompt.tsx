import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { syncApprove, syncPending, syncReject } from "@/lib/server/books-sync";

type Row = { installId: string; name: string; ip: string; code: string };

/** An administrator on the source PC sees this when another PC asks to pull the company. Polled slowly; nothing shows when nobody asks. */
export function SyncApprovalPrompt({ role }: { role?: string | null }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const allowed = role === "ADMIN" || role === "SUPERADMIN";
  useEffect(() => {
    if (!allowed) return;
    let stopped = false;
    const tick = async () => {
      try { const list = await syncPending(); if (!stopped) setRows(list); } catch { /* sharing is off or this build has no pull: stay silent */ }
    };
    const first = window.setTimeout(tick, 8000);
    const timer = window.setInterval(tick, 15000);
    return () => { stopped = true; window.clearTimeout(first); window.clearInterval(timer); };
  }, [allowed]);
  if (!allowed || !rows.length) return null;
  const row = rows[0];
  const decide = async (approve: boolean) => {
    setBusy(true); setErr("");
    try {
      if (approve) await syncApprove({ data: { installId: row.installId } }); else await syncReject({ data: { installId: row.installId } });
      setRows((all) => all.filter((r) => r.installId !== row.installId));
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); } finally { setBusy(false); }
  };
  return (
    <div role="dialog" aria-modal="true" aria-label="Another PC asks to pull this company" className="fixed inset-0 z-[95] flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md space-y-3 rounded-lg border border-border bg-card p-5 shadow-xl">
        <h2 className="text-lg font-semibold">Another PC asks to pull this company</h2>
        <p className="text-sm">PC <b>{row.name}</b> ({row.ip}) wants to copy this company&apos;s data.</p>
        <p className="break-all text-xs text-muted">Installation id: {row.installId}</p>
        <p className="text-sm">Check code <b className="text-base tracking-widest">{row.code}</b>. It must be the same code that PC shows. If you do not know this PC, press Reject.</p>
        {err ? <p className="text-sm text-danger">{err}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => decide(false)}>Reject</Button>
          <Button type="button" disabled={busy} onClick={() => decide(true)}>Approve</Button>
        </div>
      </div>
    </div>
  );
}
