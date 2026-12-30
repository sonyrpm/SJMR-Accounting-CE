import { useQuery } from "@tanstack/react-query";
import { bankMark } from "@/lib/server/bank-recon";
import { useApp } from "@/lib/use-app";
import { formatDate } from "@/lib/utils";

/** Fix 935: a small line on a saved receipt or payment that is ticked on a bank statement. Nothing while bank reconciliation is off. */
export function BankMark({ kind, id }: { kind: "receipt" | "payment"; id: string }) {
  const { settings } = useApp();
  const on = settings?.bank_recon_on === true && Boolean(id);
  const mark = useQuery({ queryKey: ["bank-recon", "mark", kind, id], enabled: on, queryFn: () => bankMark({ data: { kind, id } }) });
  return on && mark.data?.date ? <p className="text-xs text-primary" data-bank-mark="">On the bank statement {formatDate(mark.data.date)}</p> : null;
}
