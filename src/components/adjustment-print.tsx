import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { getInventoryAdjustment } from "@/lib/server/inventory-adjust";
import { formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui";

const PURPOSE: Record<string, string> = {
  RO_WIP: "RO production",
  JOB_COST: "Job material",
  COMPANY_USE: "Company use",
  FREE_SUPPLY: "Free supply",
  WARRANTY: "Warranty",
  SHORTAGE: "Shortage or damage",
  SURPLUS: "Physical surplus",
  WRITE_DOWN: "Value write-down",
  VALUE_CORRECTION: "Value correction",
};

export function AdjustmentPrint({ id, capture, onReady }: { id: string; capture?: boolean; onReady?: (ready: boolean) => void }) {
  const doc = useQuery({ queryKey: ["adjustment", id], queryFn: () => getInventoryAdjustment({ data: { id } }) });
  const row = doc.data;
  useEffect(() => { onReady?.(Boolean(row)); return () => onReady?.(false); }, [row, onReady]);
  if (!row) return <div className="p-8 text-sm text-muted">{doc.error instanceof Error ? doc.error.message : "Loading adjustment…"}</div>;
  return (
    <article className="invoice-a4 adjustment-sheet mx-auto max-w-3xl bg-white p-8 text-black" data-print-ready="1">
      <style>{`.invoice-a4.adjustment-sheet{height:auto!important;max-height:none!important;overflow:visible!important;break-inside:auto!important;} .adjustment-sheet th,.adjustment-sheet td{overflow-wrap:anywhere;} .adjustment-sheet table{table-layout:fixed;} @media print{.adjustment-sheet thead{display:table-header-group;} .adjustment-sheet tr{break-inside:avoid;}}`}</style>
      {capture ? null : (
        <div className="mb-4 flex justify-end gap-2 print:hidden">
          <Button type="button" onClick={() => window.print()}>Print</Button>
        </div>
      )}
      <h1 className="text-xl font-semibold">Inventory adjustment</h1>
      <p className="mt-1 text-sm">This is a stock voucher, not a tax invoice.</p>
      <dl className="mt-4 grid grid-cols-2 gap-2 text-sm">
        <div><dt className="text-neutral-500">Reference</dt><dd>{row.reference}</dd></div>
        <div><dt className="text-neutral-500">Date</dt><dd>{row.date}</dd></div>
        <div><dt className="text-neutral-500">Purpose</dt><dd>{PURPOSE[row.purpose] || row.purpose}</dd></div>
        <div><dt className="text-neutral-500">Type</dt><dd>{row.mode}</dd></div>
        <div><dt className="text-neutral-500">Account</dt><dd>{row.accountCode}</dd></div>
        <div><dt className="text-neutral-500">Status</dt><dd>{row.status}</dd></div>
      </dl>
      {row.memo ? <p className="mt-3 text-sm">Reason: {row.memo}</p> : null}
      {row.taxDecision ? <p className="mt-1 text-sm">VAT review: {row.taxDecision}{row.taxRef ? ` · ${row.taxRef}` : ""}{row.taxNote ? ` · ${row.taxNote}` : ""}</p> : null}
      <table className="mt-4 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b text-left">
            <th className="py-1">Item</th>
            <th>Unit</th>
            <th>Before</th>
            <th>Change</th>
            <th>After</th>
            <th>Qty value</th>
            <th>Value residual</th>
          </tr>
        </thead>
        <tbody>
          {row.lines.map((line) => (
            <tr key={line.itemId} className="border-b">
              <td className="py-1">{line.code} {line.name}</td>
              <td>{line.enteredQty} {line.enteredUnit}</td>
              <td>{line.beforeQty}</td>
              <td>{line.baseDelta}</td>
              <td>{line.afterQty}</td>
              <td>{formatCurrency(line.qtyCost)}</td>
              <td>{formatCurrency(line.residual)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {row.journal.length ? (
        <table className="mt-4 w-full text-sm">
          <thead><tr className="border-b text-left"><th>Account</th><th>Debit</th><th>Credit</th></tr></thead>
          <tbody>
            {row.journal.map((line, index) => (
              <tr key={`${line.code}-${index}`}><td>{line.code} {line.name}</td><td>{line.debit ? formatCurrency(line.debit) : ""}</td><td>{line.credit ? formatCurrency(line.credit) : ""}</td></tr>
            ))}
          </tbody>
        </table>
      ) : <p className="mt-4 text-sm">No journal. The quantity moved at zero carrying cost.</p>}
    </article>
  );
}
