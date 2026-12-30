/**
 * Read-only subledger check (Fix 92). Pure: takes rows, returns what disagrees. Nothing is changed in the books.
 *  - a purchase bill whose stored balance is not total - paid - debit notes (older payments forgot the debit notes);
 *  - a bounced or cancelled cheque that still holds an invoice / bill as paid (older bounces did not reopen them).
 */
import { billBalanceDrift, billOutstanding } from "./bill-balance.ts";
import { money } from "./money.ts";

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;

export type BillDrift = { id: string; no: string; party: string; total: number; paid: number; debit: number; stored: number; expected: number; status: string };
export type DeadCheque = { kind: "receipt" | "payment"; id: string; docNo: string; chequeNo: string; party: string; status: string; amount: number; holds: string };

export function checkSubledger(input: { bills: Row[]; receipts: Row[]; payments: Row[] }) {
  const bills: BillDrift[] = [];
  for (const row of input.bills) {
    if (Math.abs(billBalanceDrift(row)) <= 0.009) continue;
    bills.push({
      id: str(row.id),
      no: str(row.supplier_inv_no) || str(row.purchase_no),
      party: str(row.party),
      total: money(num(row.total_amount)),
      paid: money(num(row.paid_amount)),
      debit: money(num(row.debit_amount)),
      stored: money(num(row.balance)),
      expected: billOutstanding(row.total_amount, row.paid_amount, row.debit_amount).balance,
      status: str(row.status),
    });
  }
  const cheques: DeadCheque[] = [];
  const dead = (kind: DeadCheque["kind"], rows: Row[]) => {
    for (const row of rows) {
      const links = num(row.links);
      const legacy = num(row.legacy_paid);
      if (links <= 0 && legacy < num(row.amount) - 0.009) continue;
      cheques.push({
        kind,
        id: str(row.id),
        docNo: str(row.doc_no),
        chequeNo: str(row.cheque_no),
        party: str(row.party),
        status: str(row.pdc_status).toUpperCase(),
        amount: money(num(row.amount)),
        holds: links > 0 ? `${links} ${kind === "receipt" ? "invoice" : "bill"} link(s)` : `${kind === "receipt" ? "an invoice" : "a bill"} with paid amount ${money(legacy)}`,
      });
    }
  };
  dead("receipt", input.receipts);
  dead("payment", input.payments);
  return { bills, cheques };
}

export function subledgerCsv(result: ReturnType<typeof checkSubledger>): string {
  const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = ["type,document,party,detail"];
  for (const b of result.bills) lines.push(["bill balance", b.no, b.party, `total ${b.total}, paid ${b.paid}, debit notes ${b.debit}, stored balance ${b.stored}, should be ${b.expected}`].map(q).join(","));
  for (const c of result.cheques) lines.push([`${c.status.toLowerCase()} cheque ${c.kind}`, `${c.docNo} chq ${c.chequeNo}`, c.party, `still holds ${c.holds}`].map(q).join(","));
  return lines.join("\r\n");
}
