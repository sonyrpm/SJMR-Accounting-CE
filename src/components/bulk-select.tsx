import { ResizableListTable } from "@/components/list-column-resize";
import { useEffect, useState } from "react";
import { Alert, Button, FormDialog } from "@/components/ui";
import { askHiSecPin } from "@/lib/hi-sec";
import { listBulkRuns, undoBulkRun, type BulkRunRow, type BulkUndoResult } from "@/lib/server/bulk-edit";
import { undoBulkPartyRun } from "@/lib/server/bulk-edit-parties";

/** Fix 282: an items run and a customers / vendors run are undone by their own action. */
const undoRun = (kind: string, runId: string, hiSecPin: string): Promise<BulkUndoResult> =>
  kind === "items" ? undoBulkRun({ data: { runId, hiSecPin } }) : undoBulkPartyRun({ data: { runId, hiSecPin } });
import { downloadText, toCsv } from "@/lib/utils";
import type { BulkDone } from "@/components/bulk-edit-items";

/** Fix 276: the parts around a bulk edit on a list: pick whole groups, the selection bar, the result bar and the history. */

export type BulkGroup = { id: string; name: string; count: number; selected: number };

export function BulkGroupPicker({
  groups,
  onToggle,
  onlyActive,
  onOnlyActive,
}: {
  groups: BulkGroup[];
  onToggle: (id: string, on: boolean) => void;
  onlyActive: boolean;
  onOnlyActive: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const shown = groups.filter((g) => g.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="relative">
      <Button type="button" variant="secondary" aria-expanded={open} onClick={() => setOpen((v) => !v)}>Select by group ▾</Button>
      {open ? (
        <>
          <button type="button" aria-label="Close the group list" className="fixed inset-0 z-30 cursor-default" onClick={() => setOpen(false)} />
          <div className="absolute left-0 z-40 mt-1 w-80 rounded-xl border border-border-strong bg-surface p-2 shadow-lg" role="dialog" aria-label="Select items by group">
            <input className="mb-2 h-9 w-full rounded-md border border-border bg-surface px-2 text-sm" placeholder="Search groups" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search groups" />
            <p className="px-1 pb-1 text-xs text-muted">Tick a group to select all its items. Untick to remove them.</p>
            <div className="max-h-64 overflow-auto">
              {shown.map((g) => {
                const all = g.count > 0 && g.selected === g.count;
                return (
                  <label key={g.id || "none"} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-sunken">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[var(--color-primary)]"
                      checked={all}
                      disabled={g.count === 0}
                      ref={(el) => { if (el) el.indeterminate = g.selected > 0 && !all; }}
                      onChange={() => onToggle(g.id, !all)}
                    />
                    <span>{g.name}</span>
                    <span className="ml-auto text-xs text-muted">{g.selected ? `${g.selected} of ${g.count}` : g.count} item{g.count === 1 ? "" : "s"}</span>
                  </label>
                );
              })}
              {!shown.length ? <p className="px-2 py-2 text-sm text-muted">No group matches.</p> : null}
            </div>
            <div className="mt-2 flex items-center gap-2 border-t border-border pt-2 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={onlyActive} onChange={(e) => onOnlyActive(e.target.checked)} /> Only active items</label>
              <Button type="button" className="ml-auto px-3 py-1" onClick={() => setOpen(false)}>Done</Button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

export function BulkBar({
  count,
  total,
  chips,
  onlySelected,
  onOnlySelected,
  onClear,
  onEdit,
  noun,
}: {
  count: number;
  total: number;
  chips: Array<{ id: string; label: string }>;
  onlySelected: boolean;
  onOnlySelected: (on: boolean) => void;
  onClear: () => void;
  onEdit: () => void;
  noun: string;
}) {
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-[#0f2f33] px-4 py-2.5 text-sm text-white" role="region" aria-label="Selection">
      <b>{count} {noun}{count === 1 ? "" : "s"} selected</b>
      <span className="text-xs opacity-70">of {total}</span>
      {chips.slice(0, 6).map((c) => <span key={c.id} className="rounded-full bg-[#e1f2f0] px-2.5 py-0.5 text-xs font-semibold text-[#07564f]">{c.label}</span>)}
      <span className="flex-1" />
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={onlySelected} onChange={(e) => onOnlySelected(e.target.checked)} /> Show only selected</label>
      <Button type="button" variant="secondary" className="px-3 py-1" onClick={onClear}>Clear selection</Button>
      <Button type="button" className="px-3 py-1" onClick={onEdit}>Bulk edit…</Button>
    </div>
  );
}

/** After a bulk edit: what happened, the refused rows, and a one-click Undo. */
export function BulkResultBar({ done, onUndone, onDismiss, role, kind = "items" }: { done: BulkDone; onUndone: () => void; onDismiss: () => void; role?: string | null; kind?: "items" | "parties" }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [undone, setUndone] = useState<BulkUndoResult | null>(null);
  const { summary, refused } = done.result;
  const undo = async () => {
    setErr("");
    let hiSecPin = "";
    if (done.needsPin) {
      const pin = await askHiSecPin("Enter the Hi-Sec PIN to undo this bulk edit.", role);
      if (!pin) return;
      hiSecPin = pin;
    }
    setBusy(true);
    try {
      setUndone(await undoRun(kind, done.result.runId, hiSecPin));
      onUndone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Undo failed. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Alert tone={summary.refused ? "warn" : "success"}>
      <div className="flex flex-wrap items-center gap-2">
        <span>
          <b>Bulk edit saved.</b> {summary.change} changed, {summary.same} already had these values, {summary.refused} refused, of {summary.total} selected. Every old value is kept in the audit trail.
        </span>
        <span className="flex-1" />
        {refused.length ? (
          <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" onClick={() => downloadText("bulk-edit-refused-rows.csv", toCsv(["Code", "Name", "Reason"], refused.map((r) => [r.code, r.name, r.reason])))}>Download refused rows</Button>
        ) : null}
        {!undone && summary.change > 0 ? <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" disabled={busy} onClick={() => void undo()}>{busy ? "Undoing…" : "Undo this bulk edit"}</Button> : null}
        <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" onClick={onDismiss}>Close</Button>
      </div>
      {undone ? <div className="mt-1">Undone: {undone.restored} restored{undone.refused.length ? `, ${undone.refused.length} left as they are because they were edited again (${undone.refused.slice(0, 3).map((r) => r.code || r.name).join(", ")}${undone.refused.length > 3 ? "…" : ""}).` : "."}</div> : null}
      {err ? <div className="mt-1 text-danger">{err}</div> : null}
    </Alert>
  );
}

/** The bulk edits made so far, with Undo. */
export function BulkHistoryDialog({ onClose, onChanged, role }: { onClose: () => void; onChanged: () => void; role?: string | null }) {
  const [rows, setRows] = useState<BulkRunRow[] | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const load = () => listBulkRuns().then(setRows).catch((e) => setErr(e instanceof Error ? e.message : "The history could not be read."));
  useEffect(() => { void load(); }, []);
  const undo = async (r: BulkRunRow) => {
    setErr("");
    setMsg("");
    let hiSecPin = "";
    if (r.needsPin) {
      const pin = await askHiSecPin("Enter the Hi-Sec PIN to undo this bulk edit.", role);
      if (!pin) return;
      hiSecPin = pin;
    }
    setBusy(r.id);
    try {
      const res = await undoRun(r.kind, r.id, hiSecPin);
      setMsg(`Undone: ${res.restored} restored${res.refused.length ? `, ${res.refused.length} left as they are because they were edited again.` : "."}`);
      onChanged();
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Undo failed.");
    } finally {
      setBusy("");
    }
  };
  return (
    <FormDialog title="Bulk edit history" onClose={onClose} footer={<Button type="button" variant="secondary" onClick={onClose}>Close</Button>}>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {msg ? <Alert tone="success">{msg}</Alert> : null}
      {rows === null ? <p className="text-sm text-muted">Reading…</p> : !rows.length ? <p className="text-sm text-muted">No bulk edit has been made yet.</p> : (
        <ResizableListTable listId="bulk-edit-history" className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted"><tr><th className="px-2 py-2">What</th><th className="px-2 py-2">When</th><th className="px-2 py-2">By</th><th className="px-2 py-2 text-right">Changed</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-border align-top">
                <td className="px-2 py-1.5">{r.title}<div className="text-xs text-muted">{r.rowsTotal} selected, {r.rowsRefused} refused</div></td>
                <td className="px-2 py-1.5 whitespace-nowrap">{r.createdAt.slice(0, 16).replace("T", " ")}</td>
                <td className="px-2 py-1.5">{r.createdByName}</td>
                <td className="px-2 py-1.5 text-right">{r.rowsChanged}</td>
                <td className="px-2 py-1.5 text-right">
                  {r.undoneAt ? <span className="text-xs text-muted">Undone {r.undoneAt.slice(0, 10)}</span> : r.rowsChanged > 0 ? <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" disabled={busy === r.id} onClick={() => void undo(r)}>{busy === r.id ? "Undoing…" : "Undo"}</Button> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </ResizableListTable>
      )}
    </FormDialog>
  );
}
