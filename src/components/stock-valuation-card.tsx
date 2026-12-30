import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ScopeCard } from "@/components/scope-card";
import { SettingRow } from "@/components/setting-row";
import { Alert, Button, Select } from "@/components/ui";
import { applyStockValuation, getStockValuation, previewStockValuation } from "@/lib/server/stock-valuation";
import { formatCurrency } from "@/lib/utils";

export function StockValuationCard({ canEdit }: { canEdit: boolean }) {
  const client = useQueryClient();
  const current = useQuery({ queryKey: ["stock-method"], queryFn: () => getStockValuation() });
  const [choice, setChoice] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewStockValuation>> | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);
  const method = choice || current.data?.method || "MOVING_AVERAGE";

  async function runPreview() {
    setBusy(true);
    setErr("");
    setOk("");
    try {
      setPreview(await previewStockValuation({ data: { method } }));
      setConfirm(false);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Preview failed");
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    setBusy(true);
    setErr("");
    try {
      const result = await applyStockValuation({ data: { method, confirm: "APPLY" } });
      setOk(result.method === "FIFO"
        ? `FIFO is now the method for new stock. ${result.seeded} opening layer${result.seeded === 1 ? "" : "s"} recorded. Posted invoices were not rewritten.`
        : "Moving average is now the method for new stock. Posted invoices were not rewritten.");
      setPreview(null);
      setConfirm(false);
      await client.invalidateQueries({ queryKey: ["stock-method"] });
    } catch (error) {
      setErr(error instanceof Error ? error.message : "The method was not changed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScopeCard id="stock-value" title="Stock value" scope="company">
      <SettingRow title="Method" hint="A change shows a preview first and asks. New purchases, sales and returns use it.">
        <Select aria-label="Stock value method" className="max-w-full" value={method} onChange={(event) => { setChoice(event.target.value); setPreview(null); setConfirm(false); }}>
          <option value="MOVING_AVERAGE">Weighted average: moving average</option>
          <option value="FIFO">FIFO: first in, first out</option>
        </Select>
      </SettingRow>
      <div className="space-y-3 pt-3">
      <p className="text-xs text-muted">
        {current.data?.legacy ? " This company is still on the existing moving-average balances." : ""}
        {current.data?.appliedAt ? ` Last applied ${current.data.appliedAt}. ` : " "}
        FIFO issues the earliest receipt cost first. Moving average recalculates after each receipt and issues at that average.
        A migration that matches source purchases in order is usually closer to FIFO. Recoverable VAT stays out of stock cost.
      </p>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {ok ? <Alert tone="success">{ok}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void runPreview()}>{busy ? "Working…" : "Preview valuation change"}</Button>
      </div>
      {preview ? (
        <div className="space-y-2 text-sm">
          <p>{preview.note}</p>
          <p>Carrying value now {formatCurrency(preview.currentValue)}. Simulated {preview.next === "FIFO" ? "FIFO" : "moving average"} {formatCurrency(preview.nextValue)}. Difference {formatCurrency(preview.difference)}. This is a simulation.</p>
          {preview.rows.slice(0, 8).map((row) => (
            <p key={`${row.code}-${row.name}`} className="text-muted">{row.code} {row.name}: now {formatCurrency(row.now)}, simulated {formatCurrency(row.next)}</p>
          ))}
          {canEdit ? (
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} />
              <span>I reviewed this preview. Apply the method for future stock only. Do not rewrite posted invoices or journals.</span>
            </label>
          ) : <p className="text-muted">An administrator applies the change.</p>}
          {canEdit ? <Button type="button" disabled={!confirm || busy || preview.next === preview.current} onClick={() => void apply()}>Apply valuation method</Button> : null}
        </div>
      ) : null}
      </div>
    </ScopeCard>
  );
}
