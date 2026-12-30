import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Input, Field, Alert, FormDialog } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { useApp } from "@/lib/use-app";
import { nid } from "@/lib/ids";
import { money } from "@/lib/money";
import type { PettyEntry, PettyOptions } from "@/lib/petty-cash";
import { pettyLookup, pettyReceipt, pettyControl } from "@/lib/server/petty-cash";

type Props = {
  features: PettyOptions;
  month: string;
  today: string;
  personId: string;
  people: { id: string; name: string; active: boolean }[];
  accounts: { code: string; name: string }[];
  expenseGroups: { id: string; name: string }[];
  rows: PettyEntry[];
  locked: boolean;
  num: (a: number) => string;
  refresh: () => Promise<void>;
  jump: (person: string, month: string, id: string) => void;
  fill: (amount: number) => void;
  copy: (r: PettyEntry) => void;
  quick: (groupId: string) => void;
  /** Fix 823: the phone shows Quick expense on the main screen instead. */
  hideQuick?: boolean;
};
const blank = () => ({ description: "", code: "", amount: "" });
const selectStyle = "w-full min-w-0 rounded-lg border border-border bg-surface p-2 text-sm";
export function PettyWorkspace({
  features: f,
  month,
  today,
  personId,
  people,
  accounts,
  expenseGroups,
  rows,
  locked,
  num,
  refresh,
  jump,
  fill,
  copy,
  quick,
  hideQuick,
}: Props) {
  const { staff, can } = useApp();
  const [mode, setMode] = useState<
    "" | "transfer" | "grid" | "search" | "history" | "repeat" | "copy" | "archive"
  >("");
  const [date, setDate] = useState(today.startsWith(month) ? today : month + "-01");
  const [to, setTo] = useState(""),
    [amount, setAmount] = useState(""),
    [reason, setReason] = useState(""),
    [query, setQuery] = useState(""),
    [term, setTerm] = useState("");
  const [lines, setLines] = useState([blank()]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [confirmed, confirm] = useState(false),
    [requestId, setId] = useState("");
  const summary = useQuery({
    queryKey: ["petty-review", "summary", month, personId],
    enabled: !!(f.overview || f.replenish || f.compare || f.carry),
    queryFn: () => pettyLookup({ data: { mode: "summary", personId, month } }),
    retry: false,
  });
  const lookup = useQuery({
    queryKey: ["petty-review", "tools", month, personId, mode, term],
    enabled: mode === "history" || mode === "repeat" || mode === "search",
    queryFn: () =>
      pettyLookup({
        data: {
          mode: mode === "history" ? "history" : mode === "repeat" ? "repeat" : "search",
          month,
          personId,
          query: term,
        },
      }),
    retry: false,
    gcTime: 0,
  });
  const active = summary.data?.summary.find((p) => p.id === personId);
  const total = money(lines.reduce((s, l) => s + Number(l.amount), 0));
  const names = new Map(accounts.map((e) => [e.code, e.name]));
  function open(next: typeof mode) {
    setId(nid());
    setLines([blank()]);
    setError("");
    setMode(next);
    confirm(false);
    setReason("");
    setAmount("");
    setTo("");
    setQuery("");
    setTerm("");
  }
  async function submit() {
    if (busy || (mode !== "transfer" && mode !== "grid")) return;
    setBusy(true);
    setError("");
    try {
      await pettyControl({
        data: {
          action: mode,
          personId,
          month,
          date,
          requestId,
          to,
          amount: Number(amount),
          reason,
          confirmed,
          rows: lines.map((l) => ({ ...l, amount: Number(l.amount) })),
        },
      });
      await refresh();
      setMode("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const files = [
    ...new Map(rows.filter((r) => r.receiptFile).map((r) => [r.receiptFile!, r.id])).entries(),
  ];
  async function archive(input?: File) {
    setBusy(true);
    setError("");
    try {
      if (input) {
        if (input.size > 6500000) throw new Error("Choose a monthly receipt file below 6.5 MB.");
        const parsed = JSON.parse(await input.text());
        if (parsed.month !== month || parsed.personId !== personId || !Array.isArray(parsed.files))
          throw new Error("Select the correct person and month.");
        await pettyControl({ data: { action: "restore", month, personId, files: parsed.files } });
        await refresh();
        setMode("");
      } else {
        const urls: string[] = JSON.parse(
          await pettyReceipt({ data: { id: "", ids: files.map((r) => r[1]) } }),
        );
        const blob = new Blob(
          [
            JSON.stringify({
              personId,
              month,
              files: files.map(([name], i) => ({ name, url: urls[i] })),
            }),
          ],
          { type: "application/json" },
        );
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "petty-receipts-" + personId + "-" + month + ".json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const titles = {
    transfer: "Transfer cash",
    grid: "Enter expenses",
    repeat: "Choose a previous expense",
    search: "Find entries across months",
    history: "Recent changes",
    copy: "Duplicate an expense",
    archive: "Monthly receipt backup",
  };
  const quickGroups = expenseGroups.filter(group => f.quickExpenseGroupIds?.includes(group.id));
  return (
    <>
      {summary.error && <Alert tone="danger">{summary.error.message}</Alert>}
      {f.overview && summary.data && (
        <section className="rounded-xl border border-border p-3">
          <h3 className="font-semibold">All people · {month}</h3>
          <div className="my-3 grid grid-cols-2 gap-2 md:grid-cols-4">
            {(["opening", "received", "spent", "balance"] as const).map((k) => (
              <div key={k} className="rounded-lg bg-sunken p-3">
                <div className="text-xs text-muted">
                  {k === "received"
                    ? "Net cash in"
                    : k === "spent"
                      ? "Expenses"
                      : k === "opening"
                        ? "Opening"
                        : "Closing"}
                </div>
                <b className="tabular-nums">
                  {num(
                    summary.data.summary.reduce(
                      (n, p) => n + p[k] - (k === "received" ? p.returned : 0),
                      0,
                    ),
                  )}
                </b>
              </div>
            ))}
          </div>
          <div className="overflow-auto">
            <table className="w-full text-right text-sm">
              <thead>
                <tr>
                  <th className="text-left">Person</th>
                  <th>Cash in</th>
                  <th>Cash out*</th>
                  <th>Balance</th>
                  {f.replenish && <th>Top up</th>}
                </tr>
              </thead>
              <tbody>
                {summary.data.summary.map((p) => (
                  <tr
                    key={p.id}
                    className={
                      "border-t border-border " + (p.id === personId ? "font-semibold" : "")
                    }
                  >
                    <td className="py-2 text-left">
                      <button
                        className="text-primary underline"
                        onClick={() => jump(p.id, month, "")}
                      >
                        {p.name}
                      </button>
                    </td>
                    <td>{num(p.received)}</td>
                    <td>{num(p.spent + p.returned)}</td>
                    <td className={p.balance < 0 ? "text-danger" : ""}>{num(p.balance)}</td>
                    {f.replenish && <td>{num(p.topUp)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">
            * Includes expenses, returns and transfers out. Net cash in deducts returns and outgoing
            transfers.
          </p>
        </section>
      )}
      {f.carry && active && (
        <p className="text-sm">
          {active.difference === null
            ? "Previous month has no physical count."
            : active.difference === 0
              ? "Opening agrees with the previous cash count."
              : "Opening less previous cash count · " + num(active.difference)}
        </p>
      )}
      {f.compare && summary.data && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Compare expenses with last month</summary>
          <table className="mt-2 w-full text-right">
            <thead>
              <tr>
                <th className="text-left">Expense</th>
                <th>Previous</th>
                <th>Selected</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {summary.data.comparison.map((r) => (
                <tr className="border-t border-border" key={r.code}>
                  <td className="py-2 text-left">{names.get(r.code) || r.code}</td>
                  <td>{num(r.previous)}</td>
                  <td>{num(r.current)}</td>
                  <td>{num(r.current - r.previous)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {f.quick && !hideQuick && quickGroups.length > 0 && !locked && (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Quick expense">
          <b>Quick expense</b>
          {quickGroups.map(group => (
            <Button key={group.id} variant="secondary" onClick={() => quick(group.id)}>
              {group.name}
            </Button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {f.replenish && active && (
          <Button
            variant="secondary"
            disabled={locked || !active.topUp || !can("journals", "add")}
            onClick={() => fill(active.topUp)}
          >
            Replenish · {num(active.topUp)}
          </Button>
        )}
        {(Object.keys(titles) as (keyof typeof titles)[])
          .filter((key) =>
            key === "grid"
              ? f.bulk
              : key === "archive"
                ? f.archive && f.receipts && ["ADMIN", "SUPERADMIN"].includes(String(staff?.role))
                : key === "history"
                  ? f.history && can("logs", "view")
                  : f[key],
          )
          .map((key) => (
            <Button
              key={key}
              disabled={locked && !["archive", "history", "search"].includes(key)}
              variant="secondary"
              onClick={() => open(key)}
            >
              {titles[key]}
            </Button>
          ))}
      </div>
      {mode && (
        <FormDialog
          title={titles[mode] + " · " + month}
          busy={busy}
          onClose={() => setMode("")}
          footer={
            <>
              <Button disabled={busy} variant="secondary" onClick={() => setMode("")}>
                Close
              </Button>
              {(mode === "grid" || mode === "transfer") && (
                <Button disabled={busy} onClick={() => void submit()}>
                  {mode === "grid" ? "Save " + lines.length + " · " + num(total) : "Transfer"}
                </Button>
              )}
            </>
          }
        >
          <div className="space-y-3 text-sm">
            {(error || lookup.error) && (
              <Alert tone="danger">{error || lookup.error?.message}</Alert>
            )}
            {(mode === "grid" || mode === "transfer") && (
              <Field label="Date">
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </Field>
            )}
            {mode === "transfer" && (
              <>
                <p>
                  From {people.find((p) => p.id === personId)?.name}. Both sheets change
                  immediately. No company journal is posted.
                </p>
                <label className="block">
                  <span className="sr-only">Transfer to</span>
                  <SearchSelect
                    items={people.filter((p) => p.active && p.id !== personId)}
                    value={to}
                    getLabel={(p) => p.name}
                    placeholder="Choose recipient"
                    onChange={(id) => setTo(id)}
                  />
                </label>
                <Input
                  type="number"
                  aria-label="Cash to transfer"
                  placeholder="Amount"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                <Input
                  placeholder="Reference"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </>
            )}
            {mode === "grid" && (
              <>
                <p>
                  One payment per row. Use New entry for split expenses, receipts or tax invoices.
                </p>
                {lines.map((l, i) => {
                  const change = (patch: Partial<typeof l>) => {
                    confirm(false);
                    setLines(lines.map((v, j) => (i === j ? { ...v, ...patch } : v)));
                  };
                  return (
                    <div
                      key={i}
                      className="grid gap-2 border-b border-border pb-2 sm:grid-cols-[1fr_1fr_7rem_auto]"
                    >
                      <label className="block min-w-0">
                        <span className="sr-only">{"Posting account " + (i + 1)}</span>
                        <SearchSelect
                          items={accounts.map((e) => ({ ...e, id: e.code }))}
                          value={l.code}
                          getLabel={(e) => e.code + " · " + e.name}
                          getCode={(e) => e.code}
                          placeholder="Posting account"
                          onChange={(code) => change({ code })}
                        />
                      </label>
                      <Input
                        placeholder="Description"
                        value={l.description}
                        onChange={(e) => change({ description: e.target.value })}
                      />
                      <Input
                        type="number"
                        inputMode="decimal"
                        placeholder="Amount"
                        value={l.amount}
                        onChange={(e) => change({ amount: e.target.value })}
                      />
                      <Button
                        variant="ghost"
                        disabled={lines.length === 1}
                        onClick={() => setLines(lines.filter((_, j) => i !== j))}
                      >
                        Remove
                      </Button>
                    </div>
                  );
                })}
                <Button
                  variant="secondary"
                  disabled={lines.length >= 50}
                  onClick={() => setLines([...lines, blank()])}
                >
                  Add row
                </Button>
                {error.includes("duplicate") && (
                  <label className="block">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => confirm(e.target.checked)}
                    />{" "}
                    I checked the duplicate payments
                  </label>
                )}
              </>
            )}
            {mode === "search" && (
              <div className="flex gap-2">
                <Input
                  placeholder="Person, description, amount or bill"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <Button onClick={() => setTerm(query)}>Search</Button>
              </div>
            )}
            {mode === "history" &&
              lookup.data?.history.map((h, i) => (
                <details key={i}>
                  <summary>
                    {h.date} · {h.name} · {h.action}
                  </summary>
                  <p>{h.notes}</p>
                  {[h.before, h.after].map(
                    (v, j) =>
                      v && (
                        <pre key={j} className="whitespace-pre-wrap break-all text-xs">
                          {j ? "After" : "Before"} · {typeof v === "string" ? v : JSON.stringify(v)}
                        </pre>
                      ),
                  )}
                </details>
              ))}
            {(mode === "copy" || mode === "repeat" || mode === "search") && (
              <>
                <p>
                  {mode === "search"
                    ? "Latest 100 matches. Select a row to open its sheet."
                    : "Review a fresh copy before saving. Bill links and receipt files stay on the original."}
                </p>
                {(mode === "copy"
                  ? rows.filter((r) => r.kind === "PAID")
                  : lookup.data?.rows || []
                ).map((r) => (
                  <button
                    key={r.id}
                    className="block w-full border-b border-border py-3 text-left"
                    onClick={() => {
                      setMode("");
                      if (mode === "search") jump(r.personId, r.date.slice(0, 7), r.id);
                      else copy(r);
                    }}
                  >
                    {r.date} · {people.find((p) => p.id === r.personId)?.name} ·{" "}
                    {r.description ||
                      r.billNumber ||
                      r.lines.map((l) => names.get(l.code)).join(", ")}{" "}
                    · <b>{num(r.amount)}</b>
                  </button>
                ))}
                {mode !== "copy" && lookup.data && !lookup.data.rows.length && (
                  <p>No matching entries.</p>
                )}
              </>
            )}
            {mode === "archive" && (
              <>
                <p>
                  Save this separate receipt file alongside the books backup. Restore only after
                  restoring this person’s sheet. Store it securely. Limit 100 files and 6 MB encoded
                  per export.
                </p>
                <Button disabled={busy || !files.length} onClick={() => void archive()}>
                  Download {files.length} receipts
                </Button>
                <Field label="Restore matching receipts">
                  <input
                    type="file"
                    accept=".json"
                    disabled={busy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void archive(file);
                    }}
                  />
                </Field>
              </>
            )}
          </div>
        </FormDialog>
      )}
    </>
  );
}

export function BillPicker({
  amount,
  month,
  personId,
  value,
  onChange,
}: {
  amount: number;
  month: string;
  personId: string;
  value: string;
  onChange: (id: string, no: string) => void;
}) {
  const [query, setQuery] = useState(""),
    [term, setTerm] = useState("");
  const bills = useQuery({
    queryKey: ["petty-review", "bills", amount, term],
    queryFn: () => pettyLookup({ data: { mode: "bills", month, personId, amount, query: term } }),
    enabled: amount > 0,
    retry: false,
  });
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Input
          placeholder="Supplier or bill number"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button variant="secondary" onClick={() => setTerm(query)}>
          Find paid bill
        </Button>
      </div>
      {bills.error && <p className="text-danger">{bills.error.message}</p>}
      <select
        aria-label="Link existing paid bill"
        className={selectStyle}
        value={value}
        onChange={(e) =>
          onChange(
            e.target.value,
            bills.data?.bills.find((b) => b.id === e.target.value)?.number || "",
          )
        }
      >
        <option value="">Manual reference or create new bill</option>
        {bills.data?.bills.map((b) => (
          <option key={b.id} value={b.id}>
            {b.date} · {b.supplier} · {b.number}
          </option>
        ))}
      </select>
      <p>Matches fully paid bills of this amount settled in one payment from Petty cash.</p>
    </div>
  );
}

export async function prepareReceipt(file: File, compress: boolean) {
  if (compress && /^image\/(png|jpeg)$/.test(file.type)) {
    if (file.size > 15 * 1024 * 1024) throw new Error("Choose a photo under 15 MB.");
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Cannot resize photo.");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/jpeg", 0.84);
      if (url.length > 4194327) throw new Error("Choose a smaller photo.");
      return url;
    } finally {
      bitmap.close();
    }
  }
  if (file.size > 3 * 1024 * 1024) throw new Error("Choose a receipt up to 3 MB.");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read the receipt."));
    reader.readAsDataURL(file);
  });
}
