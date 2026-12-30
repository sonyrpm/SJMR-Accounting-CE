import { useEffect, useState } from "react";
import { AllocList } from "@/components/alloc-list";
import { Alert, Button } from "@/components/ui";
import { allocationTotal, unallocatedRemainder, type AllocLine } from "@/lib/allocations";
import { useFormClassic } from "@/lib/form-layout";
import { formatCurrency } from "@/lib/utils";
import { nid } from "@/lib/ids";

export function LinkAllocations({
  title,
  party,
  docNo,
  date,
  amount,
  discount,
  saved,
  docs,
  onSave,
}: {
  title: string;
  party: string;
  docNo: string;
  date: string;
  amount: number;
  discount: number;
  saved: AllocLine[];
  docs: Array<{ id: string; no: string; date: string; dueDate?: string; balance: number }>;
  onSave: (lines: AllocLine[], reconcile: "" | "explain" | "apply") => Promise<void>;
}) {
  const [lines, setLines] = useState<AllocLine[]>(saved);
  const classic = useFormClassic(); // the compact layout has its own card and title (Fix 863)
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [reconcile, setReconcile] = useState<"" | "explain" | "apply">("");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-reads the saved lines only when their content changes (compared as text)
  useEffect(() => { setLines(saved); }, [JSON.stringify(saved)]);
  const allocated = allocationTotal(lines);
  const open = unallocatedRemainder(allocated, amount, discount);
  return (
    <div className={classic ? "space-y-2 rounded-lg border border-border p-3" : "space-y-2"}>
      {classic ? <h2 className="text-sm font-semibold">{title}</h2> : null}
      {classic ? <p className="text-xs text-muted">{party} · {docNo} · {date} · Amount {formatCurrency(amount)}{discount ? ` · Discount ${formatCurrency(discount)}` : ""} · Allocated {formatCurrency(allocated)} · Unallocated {formatCurrency(open)}</p> : null}
      {classic ? <p className="text-xs text-muted">Save Links changes which documents this money settles. It does not change the cash amount or post the voucher again.</p> : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {/Imported settlement requires reconciliation/.test(err) ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => { setReconcile("explain"); setErr(""); }}>This link explains settlement already on the document</Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => { setReconcile("apply"); setErr(""); }}>Apply money that is not yet on the document</Button>
        </div>
      ) : null}
      <AllocList
        title={title}
        docs={docs}
        lines={lines}
        saved={Object.fromEntries(saved.map((line) => [line.id, line.amount]))}
        onChange={setLines}
        received={amount}
        discount={discount}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={busy} onClick={() => {
          setBusy(true);
          setErr("");
          void onSave(lines, reconcile).catch((ex) => {
            setErr(ex instanceof Error ? ex.message : "Links were not saved");
          }).finally(() => setBusy(false));
        }}>{busy ? "Saving…" : "Save Links"}</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => { setLines(saved); setReconcile(""); setErr(""); }}>Cancel Changes</Button>
        {classic ? null : <span className="text-xs text-muted">Changes the links only, not the amount or the journal.</span>}
      </div>
    </div>
  );
}

export function linkOperationId() {
  return nid();
}
