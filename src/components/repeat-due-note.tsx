import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { repeatDueCount } from "@/lib/server/repeat-invoices";
import { useApp } from "@/lib/use-app";

/** Fix 936: a line above the invoice list and on the dashboard while repeating invoices are due. */
export function RepeatDueNote() {
  const { settings, can } = useApp(), on = settings?.repeat_invoices_on === true && can("invoices", "add");
  const due = useQuery({ queryKey: ["repeat-invoices", "count"], enabled: on, queryFn: () => repeatDueCount(), staleTime: 60_000 }).data?.due || 0;
  if (!on || !due) return null;
  return <p className="rounded-lg border border-border bg-warn-bg px-3 py-2 text-sm" data-repeat-note="">{due} repeating {due === 1 ? "invoice is" : "invoices are"} due. <Link to="/repeat-invoices" search={{ child: undefined }} className="font-semibold text-primary">Open the list</Link></p>;
}
