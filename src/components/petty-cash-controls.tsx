import { localTodayISO } from "@/lib/utils";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input, Field, Alert, FormDialog } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { askHiSecPin } from "@/lib/hi-sec";
import { useApp } from "@/lib/use-app";
import { money } from "@/lib/money";
import { pettyFeatures, type PettyOptions } from "@/lib/petty-cash";
import { getPettyCash, pettyControl, pettyReview } from "@/lib/server/petty-cash";

type Props = {
  features: PettyOptions;
  expenseGroups: { id: string; name: string }[];
  expenses: { code: string; name: string }[];
  month: string;
  today: string;
  closing?: number;
  locked: boolean;
  refresh: () => Promise<void>;
  person?: {
    id: string;
    name: string;
    limit: number;
    opening: number;
    openingDate: string;
    openingVoucher: string;
  };
  num: (v: number) => string;
};
export function PettyControls({
  features,
  expenseGroups,
  expenses,
  month,
  today,
  closing,
  locked,
  refresh,
  person,
  num,
}: Props) {
  const { staff, can } = useApp();
  const admin = ["ADMIN", "SUPERADMIN"].includes(String(staff?.role));
  const [dialog, setDialog] = useState<"" | "options" | "count" | "opening" | "limit">("");
  const [options, setOptions] = useState(features);
  const selectedGroups = expenseGroups.filter(group => options.quickExpenseGroupIds?.includes(group.id)).map(group => group.id);
  const [amount, setAmount] = useState(""),
    [reason, setReason] = useState(""),
    [account, setAccount] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const personId = person?.id || "";
  const review = useQuery({
    queryKey: ["petty-review", month, personId, today],
    enabled:
      !!personId &&
      !!(
        features.budget || features.closing || features.check ||
        features.count ||
        features.limits ||
        features.opening ||
        features.missing ||
        features.link ||
        features.negative
      ),
    retry: false,
    queryFn: () => pettyReview({ data: { month, personId, today } }),
  });
  const report = review.data;
  const check = report?.check;
  const count = report?.count;
  const delta = money(Number(amount) - (closing ?? 0));
  const opening = dialog === "opening";
  const post = opening || !!account;
  function start(mode: typeof dialog) {
    const billExpenseAccount = expenses.some(a => a.code === features.billExpenseAccount) ? features.billExpenseAccount : "";
    setOptions({ ...features, billExpenseAccount });
    setAmount(mode === "limit" ? String(person?.limit || 0) : "");
    setAccount("");
    setReason("");
    setError("");
    setDialog(mode);
  }
  async function save() {
    if (!dialog || busy) return;
    setBusy(true);
    setError("");
    try {
      const pin = post ? await askHiSecPin("Post this petty cash journal?", staff?.role) : "";
      if (pin === null) return;
      await pettyControl({
        data: {
          month,
          personId,
          action: dialog,
          options: dialog === "options" ? { ...options, quickExpenseGroupIds: selectedGroups } : options,
          amount: Number(amount),
          expected: opening ? person?.opening : closing,
          account,
          reason,
          pin,
        },
      });
      await refresh();
      setDialog("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {/* Fix 842: the ledger check at the top, so a difference between the books and the sheets is seen at once (not only inside Review). */}
      {features.check && check && <p data-petty-ledger={check.difference === 0 ? "ok" : "diff"} role="status"
        className={`rounded-lg border px-3 py-2 text-sm ${check.difference === 0 ? "border-success/40 bg-success/10 text-success" : "border-danger/40 bg-danger/10 text-danger"}`}>
        {check.difference === 0
          ? <>Books agree with the petty cash sheets · Petty cash account {num(check.ledger)}</>
          : <><b>The Petty cash account differs from the sheets by {num(check.difference)}.</b> Open “Reconcile all people” below to see why.</>}
      </p>}
      <div className="flex flex-wrap gap-2">
        {admin && (
          <Button variant="secondary" onClick={() => start("options")}>
            Petty cash settings
          </Button>
        )}
        {admin && person && (features.limits || features.replenish) && (
          <Button variant="secondary" onClick={() => start("limit")}>
            Float limit · {person.limit ? num(person.limit) : "Off"}
          </Button>
        )}
        {features.count && closing !== undefined && (
          <Button variant="secondary" disabled={locked} onClick={() => start("count")}>
            Count cash
          </Button>
        )}
        {features.opening &&
          person &&
          admin &&
          can("journals", "add") &&
          !!person.opening &&
          (person.openingVoucher ? (
            <span>Opening posted</span>
          ) : (
            <Button
              variant="secondary"
              disabled={locked || person.openingDate?.slice(0, 7) !== month}
              onClick={() => start("opening")}
            >
              Post opening · {person.openingDate || "Set date first"}
            </Button>
          ))}
      </div>
      {review.error && <Alert tone="danger">{review.error.message}</Alert>}
      {report?.warnings?.map((w, i) => (
        <div key={i} className="text-sm text-danger">
          {w}
        </div>
      ))}
      {report?.review && (features.budget || features.closing) && (
        <section className="rounded-xl border border-border p-4 text-sm">
          <h3 className="font-semibold">All people · {month}</h3>
          {features.budget && <div className="mt-3 space-y-1">
            <div className="flex flex-wrap justify-between gap-2">
              <span>Expenses {num(report.review.spent)} of {num(features.monthlyBudget || 0)}</span>
              <strong className={report.review.remaining<0?"text-danger":"text-primary"}>
                {num(Math.abs(report.review.remaining))} {report.review.remaining<0?"over budget":"remaining"}
              </strong>
            </div>
            <progress aria-label="Monthly budget used" className="w-full" max={features.monthlyBudget || 1} value={report.review.spent}/>
            <p className="text-xs text-muted">Includes expenses recorded through purchase bills or other journals. Transfers and cash returns are excluded.</p>
          </div>}
          {features.closing && <div className="mt-3 space-y-2">
            <h4 className="font-semibold">Month-end checklist</h4>
            {[
              ["Purchase bills",report.review.pending ? report.review.pending+" to review":"No pending links"],
              ...(features.missing ? [["Receipts",report.review.missing+" missing"]]:[]),
              ...(features.count ? [["Cash count · "+person?.name,count ? "Counted "+num(count.amount):"Not counted"]]:[]),
              ["Monthly journal",report.review.posting],
              ["Ledger difference",check ? num(check.difference):"Select a petty cash account"],
            ].map(([label,value])=><div key={label} className="flex justify-between gap-3 border-t border-border pt-2"><span>{label}</span><b>{value}</b></div>)}
          </div>}
        </section>
      )}
      {features.count && count && (
        <p className="text-sm">
          Last count · {num(count.amount)} · Sheet {num(count.sheet)} · Difference{" "}
          {num(count.delta)}
        </p>
      )}
      {features.check && check && (
        <details className="rounded-lg border border-border p-3 text-sm">
          <summary className="cursor-pointer font-semibold">
            Reconcile all people · {month} · Unexplained {num(check.difference)}
          </summary>
          <dl className="mt-3 grid grid-cols-2 gap-2">
            {Object.entries({
              "Petty cash ledger": check.ledger,
              "Less all sheets": -check.sheets,
              "Add unposted openings": check.opening,
              "Less unposted expenses": -check.unposted,
              "Unexplained difference": check.difference,
            }).map(([k, v]) => (
              <div key={k} className="rounded-md bg-sunken p-2">
                <dt>{k}</dt>
                <dd className="font-semibold tabular-nums">{num(v)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-muted">
            Review manually marked bills, direct ledger entries and payment dates if a difference
            remains.
          </p>
        </details>
      )}
      {dialog && (
        <FormDialog
          title={
            dialog === "options"
              ? "Petty cash settings"
              : (opening ? "Post opening" : dialog === "limit" ? "Float limit" : "Count cash") +
                " · " +
                person?.name +
                " · " +
                month
          }
          busy={busy}
          onClose={() => setDialog("")}
          footer={
            <>
              <Button variant="secondary" disabled={busy} onClick={() => setDialog("")}>
                Cancel
              </Button>
              <Button
                disabled={
                  busy ||
                  ((dialog === "limit" || dialog === "count") && (!amount || Number(amount) < 0)) ||
                  (post && (!account || !reason.trim()))
                }
                onClick={() => void save()}
              >
                {post ? "Post journal" : "Save"}
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-sm">
            {error && <Alert tone="danger">{error}</Alert>}
            {dialog === "options" ? (
              <>
                {groups.map(([title, keys]) => (
                  <fieldset className="space-y-2 rounded-lg border border-border p-3" key={title}>
                    <legend className="px-2 font-semibold">{title}</legend>
                    {keys.map((k) => (
                      <label key={k} className="flex gap-2">
                        <input
                          type="checkbox"
                          checked={!!options[k]}
                          onChange={(e) => setOptions({ ...options, [k]: e.target.checked })}
                        />
                        {pettyFeatures[k]}
                      </label>
                    ))}
                    {title === "Entry and defaults" && options.quick && (
                      <fieldset className="space-y-2 border-t border-border pt-2">
                        <legend className="font-medium">Quick expense groups</legend>
                        <p className="text-xs text-muted">Select the existing groups to show as buttons on the petty cash sheet.</p>
                        {expenseGroups.length === 0 && (
                          <p>No expense groups yet. Create one under Expense Entry → Expenses → Manage groups.</p>
                        )}
                        {expenseGroups.map(group => (
                          <label key={group.id} className="flex items-center gap-2">
                            <input type="checkbox" checked={selectedGroups.includes(group.id)} onChange={e => {
                              const ids = e.target.checked ? [...selectedGroups, group.id] : selectedGroups.filter(id => id !== group.id);
                              setOptions({ ...options, quickExpenseGroupIds: ids });
                            }}/>
                            {group.name}
                          </label>
                        ))}
                      </fieldset>
                    )}
                    {title === "Purchase bills and tax" && options.quickBills && (
                      <Field label="Default expense account for cash purchase bills">
                        <SearchSelect items={expenses.map(account => ({ ...account, id: account.code }))} value={options.billExpenseAccount ?? ""} getLabel={account => `${account.code} · ${account.name}`} getCode={account => account.code} placeholder="No default · search expense" onChange={code => setOptions({ ...options, billExpenseAccount: code })} />
                      </Field>
                    )}
                    {title === "Purchase bills and tax" && options.billSeries && <>
                      <Field label="Payment prefix"><Input maxLength={12} value={options.billPrefix??"PCPV-"} onChange={e=>setOptions({...options,billPrefix:e.target.value.toUpperCase()})}/></Field>
                      <Field label="Number digits (2–8)"><Input type="number" min="2" max="8" value={options.billDigits??4} onChange={e=>setOptions({...options,billDigits:Number(e.target.value)})}/></Field>
                      <Field label="Next number (minimum)"><Input type="number" min="1" value={options.billStart??1} onChange={e=>setOptions({...options,billStart:Number(e.target.value)})}/></Field>
                      <label className="flex gap-2"><input type="checkbox" checked={!!options.billYear} onChange={e=>setOptions({...options,billYear:e.target.checked})}/>Include year and restart each January</label>
                    </>}
                    {title === "General" && options.budget && (
                      <Field label="Monthly budget for all people">
                        <Input type="number" min="0" step="any" value={options.monthlyBudget || ""}
                          onChange={e=>setOptions({...options,monthlyBudget:Number(e.target.value)})}/>
                      </Field>
                    )}
                    {title === "Notifications" && options.negative && (
                      <label className="flex gap-2">
                        <input
                          type="checkbox"
                          checked={!!options.block}
                          onChange={(e) => setOptions({ ...options, block: e.target.checked })}
                        />
                        Block entries that leave a negative balance
                      </label>
                    )}
                    {title === "Notifications" && options.missing && (
                      <Field label="Receipt required from">
                        <Input
                          type="number"
                          min="0"
                          value={options.threshold ?? 0}
                          onChange={(e) =>
                            setOptions({ ...options, threshold: Number(e.target.value) })
                          }
                        />
                      </Field>
                    )}
                  </fieldset>
                ))}
                {options.carry && (
                  <p>
                    Enable cash counts to compare the last physical count with this month’s opening.
                  </p>
                )}
                {(options.archive || options.compress || options.missing) && !options.receipts && (
                  <p>Enable receipt files above to attach, compress or back up receipts.</p>
                )}
                {options.receipts && (
                  <p>
                    Back up the company’s petty-receipts folder separately. Books store only file
                    references.
                  </p>
                )}
                {options.approval && (
                  <p>
                    Approval needs the Hi-Sec PIN. A different user with Journals access must post.
                  </p>
                )}
              </>
            ) : opening ? (
              <p>
                Post {num(person?.opening || 0)} once against opening equity. Check that it was not
                included in your initial ledger balances.
              </p>
            ) : (
              <Field
                label={
                  dialog === "limit"
                    ? "Maximum float (0 disables upper limit)"
                    : "Physical cash at month end"
                }
              >
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setAccount("");
                  }}
                />
              </Field>
            )}
            {dialog === "count" && (
              <p>
                Sheet {num(closing || 0)} {amount && " · Difference " + num(delta)}
              </p>
            )}
            {(opening ||
              (dialog === "count" && amount && delta !== 0 && can("journals", "add"))) && (
              <Field label="Balancing account">
                <SearchSelect
                  items={(report?.offsets || [])
                    .filter(
                      (a) => a.type === (opening ? "EQUITY" : delta < 0 ? "EXPENSE" : "INCOME"),
                    )
                    .map((a) => ({ ...a, id: a.code }))}
                  value={account}
                  getLabel={(a) => a.code + " · " + a.name}
                  getCode={(a) => a.code}
                  placeholder={opening ? "Choose opening equity" : "Record count only"}
                  onChange={(code) => setAccount(code)}
                />
              </Field>
            )}
            {post && (
              <Field label="Journal reason">
                <Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
              </Field>
            )}
          </div>
        </FormDialog>
      )}
    </>
  );
}

const groups: [string, (keyof typeof pettyFeatures)[]][] = [
  ["General", ["overview", "search", "compare", "budget", "closing"]],
  ["Entry and defaults", ["quick", "copy", "repeat", "bulk", "duplicates"]],
  ["Cash limits and replenishment", ["returns", "transfer", "replenish", "limits"]],
  ["Purchase bills and tax", ["link", "exclude","quickBills","cashReport","billSeries","billAttachment"]],
  ["Receipts and attachments", ["receipts", "compress", "archive", "scan", "mobile"]],
  ["Approval and permissions", ["approval", "history"]],
  ["Reconciliation", ["count", "check", "carry", "opening"]],
  ["Printing", ["signed"]],
  ["Notifications", ["missing", "negative"]],
];
export function PettySettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["petty-cash"], queryFn: () => getPettyCash(), retry: false });
  const today = localTodayISO();
  if (q.error) return <Alert tone="danger">{q.error.message}</Alert>;
  if (!q.data) return <p>Loading…</p>;
  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface p-4">
      <p>
        Choose company-wide tools for Expense Entry → Petty cash. Set the float for each person on
        their sheet.
      </p>
      <PettyControls
        features={q.data.features || {}}
        expenseGroups={q.data.groups}
        expenses={q.data.expenses}
        today={today}
        month={today.slice(0, 7)}
        num={String}
        locked={false}
        refresh={async () => {
          await qc.invalidateQueries({ queryKey: ["petty-cash"] });
          await qc.invalidateQueries({ queryKey: ["petty-review"] });
        }}
      />
      {groups.map(([title, keys]) => (
        <div className="border-t border-border pt-2 text-sm" key={title}>
          <b>{title}</b>
          <p className="text-muted">
            {keys
              .filter((k) => q.data.features?.[k])
              .map((k) => pettyFeatures[k])
              .join(" · ") || "Off"}
          </p>
        </div>
      ))}
    </section>
  );
}
