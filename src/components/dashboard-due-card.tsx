import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getDashboardLayout, saveDashboardLayout } from "@/lib/server/dashboard";
import { dueInvoicesReport, dueBillsReport } from "@/lib/server/due-reports";
import { shiftDays } from "@/lib/dashboard-reminders";
import { useApp } from "@/lib/use-app";
import { openAppPath } from "@/lib/doc-window";
import { money } from "@/lib/money";
import { localTodayISO, formatCurrency, formatDate } from "@/lib/utils";
import { type DashWidget, type DueView } from "@/lib/dashboard-layout";
import { DashboardTable } from "./dashboard-frame";
import { Button, Card, Field, Input, Select } from "./ui";

export function DashboardDueCard({
  widget,
  locked,
  children,
}: {
  widget: DashWidget;
  locked: boolean;
  children?: ReactNode;
}) {
  const sales = widget.id.includes("sales");
  const side = sales ? "customer" : "vendor";
  const { can } = useApp();
  const canAct = can(sales ? "receipts" : "vendorPayments", "add");
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DueView>({});
  const [title, setTitle] = useState(widget.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);
  const view = widget.dueView;
  const today = localTodayISO();
  const query = useQuery({
    queryKey: ["dashboard-due", side, today],
    queryFn: () => (sales ? dueInvoicesReport({ data: {} }) : dueBillsReport({ data: {} })),
    enabled: Boolean(view),
    staleTime: 60000,
  });
  async function save(copy: boolean, reset = false) {
    setBusy(true);
    setError("");
    try {
      const latest = await getDashboardLayout();
      if (latest.lockLayout) throw Error("Dashboard layout is locked.");
      const widgets = [...latest.layout.widgets];
      const at = widgets.findIndex((w) => w.id === widget.id);
      if (at < 0) throw Error("This card was removed.");
      const next = {
        ...widgets[at],
        title: title.trim() || widget.title,
        dueView: reset ? undefined : draft,
      };
      if (copy) {
        if (widgets.filter((w) => w.id.startsWith("due_copy_")).length >= 20)
          throw Error("The dashboard already has 20 copied due cards.");
        widgets.splice(at + 1, 0, {
          ...next,
          id: `due_copy_${sales ? "sales" : "purchases"}_${Date.now().toString(36)}`,
        });
      } else widgets[at] = next;
      await saveDashboardLayout({ data: { scope: "user", layout: { ...latest.layout, widgets } } });
      await qc.invalidateQueries({ queryKey: ["dashboard-layout"] });
      setOpen(false);
      setPage(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save this card.");
    } finally {
      setBusy(false);
    }
  }
  const cutoff = shiftDays(today, 7);
  const rows = (query.data?.groups || [])
    .flatMap((g) => {
      const docs = g.rows.filter((r) => {
        if (view?.filter === "overdue") return Boolean(r.dueDate && r.dueDate < today);
        if (view?.filter === "today") return r.dueDate === today;
        if (view?.filter === "week")
          return Boolean(r.dueDate && r.dueDate > today && r.dueDate <= cutoff);
        return true;
      });
      if (view?.group === "party" && docs.length)
        return [
          {
            id: g.partyId,
            partyId: g.partyId,
            name: g.partyName,
            ref: String(docs.length),
            date:
              docs
                .map((r) => r.dueDate || "")
                .filter(Boolean)
                .sort()[0] || "",
            balance: money(docs.reduce((n, r) => n + r.outstanding, 0)),
          },
        ];
      return docs.map((r) => ({
        id: r.id,
        partyId: g.partyId,
        name: r.partyName,
        ref: r.number,
        date: r.dueDate || "",
        balance: r.outstanding,
      }));
    })
    .sort((a, b) =>
      view?.sort === "largest"
        ? b.balance - a.balance
        : (a.date || "9999").localeCompare(b.date || "9999") || a.name.localeCompare(b.name),
    );
  const limit = widget.rows || 8,
    last = Math.max(0, Math.ceil(rows.length / limit) - 1),
    current = Math.min(last, page);
  const editor = !locked && (
    <div className="mb-2">
      <button
        type="button"
        className="text-xs text-primary"
        onClick={() => {
          setTitle(widget.title);
          setDraft(view || {});
          setOpen(!open);
        }}
      >
        Customize due view
      </button>
      {open && (
        <div className="space-y-2 rounded border border-border p-3">
          <Field label="Card title">
            <Input maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Include">
            <Select
              value={draft.filter || "all"}
              onChange={(e) => setDraft({ ...draft, filter: e.target.value as DueView["filter"] })}
            >
              <option value="all">All unpaid</option>
              <option value="overdue">Overdue</option>
              <option value="today">Due today</option>
              <option value="week">Next 7 days</option>
            </Select>
          </Field>
          <Field label="Group rows by">
            <Select
              value={draft.group || "document"}
              onChange={(e) => setDraft({ ...draft, group: e.target.value as DueView["group"] })}
            >
              <option value="document">Document</option>
              <option value="party">{sales ? "Customer" : "Vendor"}</option>
            </Select>
          </Field>
          <Field label="Sort">
            <Select
              value={draft.sort || "earliest"}
              onChange={(e) => setDraft({ ...draft, sort: e.target.value as DueView["sort"] })}
            >
              <option value="earliest">Earliest due</option>
              <option value="largest">Largest balance</option>
            </Select>
          </Field>
          <label>
            <input
              type="checkbox"
              checked={draft.showDate !== false}
              onChange={(e) => setDraft({ ...draft, showDate: e.target.checked })}
            />{" "}
            Show due date
          </label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void save(false)}>
              Apply
            </Button>
            <Button disabled={busy} onClick={() => void save(true)}>
              Save as new card
            </Button>
            {view && widget.id.startsWith("unpaid_") && (
              <Button disabled={busy} onClick={() => void save(false, true)}>
                Restore detailed table
              </Button>
            )}
            <Button disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
  if (!view && children)
    return (
      <>
        {editor}
        {children}
      </>
    );
  return (
    <Card>
      <h2 className="font-semibold">{widget.title}</h2>
      {editor}
      {query.isError ? (
        <Button onClick={() => void query.refetch()}>Could not load · Retry</Button>
      ) : query.isPending ? (
        <p>Loading…</p>
      ) : (
        <>
          <DashboardTable
            headings={[
              view?.group === "party" ? "Documents" : "Document",
              sales ? "Customer" : "Vendor",
              ...(view?.showDate === false ? [] : ["Due date"]),
              "Balance",
              ...(canAct ? ["Action"] : []),
            ]}
          >
            {rows.slice(current * limit, (current + 1) * limit).map((r) => (
              <tr key={r.id}>
                <td>{r.ref}</td>
                <td>{r.name}</td>
                {view?.showDate !== false && <td>{r.date ? formatDate(r.date) : "Unknown"}</td>}
                <td>{formatCurrency(r.balance)}</td>
                {canAct && (
                  <td>
                    <button
                      type="button"
                      className="text-primary"
                      onClick={() => {
                        const params = new URLSearchParams({
                          [sales ? "customerId" : "supplierId"]: r.partyId,
                        });
                        if (view?.group !== "party")
                          params.set(sales ? "invoiceId" : "purchaseId", r.id);
                        void openAppPath(
                          `${sales ? "/receipts/new" : "/vendor-payments/new"}?${params}`,
                          `sjmr-due-${side}-${r.id}`,
                          sales ? "New receipt" : "New payment",
                        );
                      }}
                    >
                      {sales ? "Receive" : "Pay"}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </DashboardTable>
          {!rows.length && <p>No matching documents.</p>}
          <p className="text-right font-semibold">
            {formatCurrency(money(rows.reduce((n, r) => n + r.balance, 0)))}
          </p>
          {last > 0 && (
            <div className="flex gap-2">
              <button disabled={!current} onClick={() => setPage(current - 1)}>
                Previous
              </button>
              {current + 1} / {last + 1}
              <button disabled={current === last} onClick={() => setPage(current + 1)}>
                Next
              </button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
