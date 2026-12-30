import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Field, FormDialog, Input } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { useApp } from "@/lib/use-app";
import { monthEnd, monthLabel, type PettyOptions } from "@/lib/petty-cash";
import { listSuppliers, saveSupplier } from "@/lib/server/masters";
import { listTaxRates } from "@/lib/server/tax-rates";
import { savePurchase } from "@/lib/server/purchases";
import { pettyLookup } from "@/lib/server/petty-cash";
import { kindForRate } from "@/lib/tax-options";
import { lineAmount, money } from "@/lib/money";
import { normalizeRoundOffPolicy, resolveDocumentRoundOff } from "@/lib/round-off";
import { openAppPath } from "@/lib/doc-window";
import { activeCurrency } from "@/lib/amount-format";
import { downloadExcel, reportFrame, htmlEscape, printHtml } from "@/lib/report-export";
import { saveReportPdf } from "@/lib/pdf-service";
import { prepareReceipt } from "./petty-workspace";

type Props = {
  features: PettyOptions;
  month: string;
  today: string;
  personId: string;
  locked: boolean;
  people: { id: string; name: string; active: boolean; balance: number }[];
  expenses: { code: string; name: string }[];
  petty: { code: string; name: string } | null;
  num: (v: number) => string;
  saved: (id: string, message: string) => void;
};
const selectStyle = "w-full rounded-lg border border-border bg-surface p-2";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function PettyBills(props: Props) {
  const { can } = useApp();
  const [panel, open] = useState("");
  const add =
    props.features.quickBills &&
    can("purchases", "add") &&
    can("vendors", "view") &&
    can("vendorPayments", "add");
  const report = props.features.cashReport && can("purchases", "view") && can("vendors", "view");
  if (!add && !report) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {add && (
        <Button
          disabled={props.locked || !props.petty || !props.people.some((p) => p.active)}
          onClick={() => open("bill")}
        >
          New cash purchase bill
        </Button>
      )}
      {report && (
        <Button variant="secondary" onClick={() => open("report")}>
          Cash purchase report
        </Button>
      )}
      {panel === "bill" && props.petty && <QuickBill {...props} close={() => open("")} />}
      {panel === "report" && <CashReport {...props} close={() => open("")} />}
    </div>
  );
}

function QuickBill({
  people,
  features,
  month,
  today,
  personId,
  petty,
  expenses,
  num,
  saved,
  close,
}: Props & { close: () => void }) {
  const { settings, can } = useApp(),
    qc = useQueryClient();
  const suppliers = useQuery({
    queryKey: ["petty-vendors"],
    queryFn: () => listSuppliers({ data: { q: "" } }),
  });
  const taxes = useQuery({ queryKey: ["petty-rates"], queryFn: () => listTaxRates() });
  const vendors = (suppliers.data || []).filter((s) => s.is_active);
  const rates = (taxes.data || []).filter((r) => r.isActive);
  const [holder, setHolder] = useState(personId),
    [supplierId, select] = useState("");
  const [name, create] = useState<string | null>(null),
    [trn, setTrn] = useState(""),
    [phone, setPhone] = useState("");
  const [bill, setBill] = useState(""),
    [date, setDate] = useState(today.startsWith(month) ? today : month + "-01");
  const defaultExpenseAccount = expenses.find(account => account.code === features.billExpenseAccount)?.code ?? "";
  const [code, setCode] = useState(defaultExpenseAccount),
    [description, describe] = useState(""),
    [rateId, setRate] = useState("");
  const [gross, setGross] = useState(""),
    [rounded, round] = useState(false),
    [cash, setCash] = useState("");
  const [file, attach] = useState<File>(),
    [confirmed, confirm] = useState(false);
  const [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [notice, notify] = useState("");
  const person = people.find((p) => p.id === holder && p.active),
    supplier = vendors.find((s) => s.id === supplierId);
  const rate = rates.find((r) => (rateId ? r.id === rateId : r.isDefault)) || rates[0];
  const before = money(Number(gross)),
    paid = rounded ? money(Number(cash)) : before;
  const calc = lineAmount(1, before, true, (rate?.rate || 0) / 100);
  const policy = normalizeRoundOffPolicy(settings?.round_off_policy || "");
  const request = { enabled: rounded, method: "MANUAL" as const, amount: money(paid - before) };
  async function submit(another = false) {
    if (busy || !petty) return;
    wait(true);
    fail("");
    notify("");
    try {
      if (name !== null) {
        if (
          !name.trim() ||
          suppliers.data?.some((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase())
        )
          throw new Error("Enter a unique supplier name.");
        const result = await saveSupplier({
          data: { name: name.trim(), trn: trn.trim(), phone: phone.trim() },
        });
        select(result.id);
        create(null);
        setTrn("");
        setPhone("");
        await suppliers.refetch();
        return;
      }
      if (
        !person ||
        !supplier ||
        !bill.trim() ||
        !code ||
        !description.trim() ||
        !rate ||
        !date.startsWith(month + "-") ||
        !(before > 0 && paid > 0)
      )
        throw new Error("Check the person, supplier, bill details, tax rate and amounts.");
      if (features.billAttachment && !file) throw new Error("Attach the supplier invoice.");
      if (resolveDocumentRoundOff({ policy, side: "purchases", before, request }).final !== paid)
        throw new Error("Cash paid does not match your purchase rounding policy.");
      const receipt = file ? await prepareReceipt(file, !!features.compress) : undefined;
      const result = await savePurchase({
        data: {
          supplierId,
          supplierInvNo: bill.trim(),
          purchaseDate: date,
          chargeType: "EXPENSE",
          paymentMethod: "CASH",
          settleNow: true,
          cashAccount: petty.code,
          vatKind: kindForRate(rate.name, rate.rate),
          taxRateId: rate.id,
          items: [
            {
              description: description.trim(),
              quantity: 1,
              unitPrice: calc.amount,
              amount: calc.amount,
              vatAmount: calc.vatAmount,
            },
          ],
          roundOff: request,
          quickPetty: {
            personId: holder,
            code,
            net: calc.amount,
            tax: calc.vatAmount,
            paid,
            receipt,
            confirmed,
          },
        },
      });
      const text =
        "Saved " +
        result.purchaseNo +
        " · Paid with " +
        ("paymentNo" in result ? result.paymentNo : "petty cash");
      setBill("");
      describe("");
      setGross("");
      setCash("");
      round(false);
      attach(undefined);
      confirm(false);
      select("");
      saved(holder, text);
      void qc.invalidateQueries({ queryKey: ["petty-vendors"] });
      if (another) {
        if (defaultExpenseAccount) setCode(defaultExpenseAccount);
        notify(text);
      } else close();
    } catch (e) {
      fail(message(e));
    } finally {
      wait(false);
    }
  }
  const adding = name !== null;
  function cancel() {
    if (adding) {
      create(null);
      setPhone("");
      setTrn("");
      fail("");
    } else close();
  }
  return (
    <FormDialog
      title={adding ? "Add supplier" : "New cash purchase bill"}
      busy={busy}
      onClose={cancel}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={cancel}>
            Cancel
          </Button>
          {!adding && (
            <Button variant="secondary" disabled={busy} onClick={() => submit(true)}>
              Save &amp; new
            </Button>
          )}
          <Button disabled={busy} onClick={() => submit()}>
            {adding ? "Save supplier" : "Save and pay"}
          </Button>
        </>
      }
    >
      <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
        {adding ? (
          <>
            <Field label="Supplier name">
              <Input value={name} onChange={(e) => create(e.target.value)} />
            </Field>
            <Field label="Vendor TRN">
              <Input value={trn} onChange={(e) => setTrn(e.target.value)} />
            </Field>
            <Field label="Phone">
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
            </Field>
          </>
        ) : (
          <>
            {notice && (
              <p role="status" className="col-span-full">
                {notice}
              </p>
            )}
            <Field label="Cash holder">
              <SearchSelect
                items={people.filter((p) => p.active)}
                value={holder}
                getLabel={(p) => p.name}
                placeholder="Choose person"
                onChange={(id) => setHolder(id)}
              />
            </Field>
            <Field label="Bill date">
              <Input
                type="date"
                min={month + "-01"}
                max={monthEnd(month)}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </Field>
            <div className="col-span-full">
              <Field label="Supplier">
                <SearchSelect
                  items={vendors}
                  value={supplierId}
                  getLabel={(s) => s.supplier_code + " · " + s.name}
                  getHint={(s) => s.trn || ""}
                  onChange={(id) => select(id)}
                  createLabel="Add supplier"
                  getCreateName={(s) => s.name}
                  onCreate={can("vendors", "add") ? (v) => create(v) : undefined}
                  placeholder="Search supplier name, code or TRN"
                />
              </Field>
              {supplier && (
                <div className="text-sm">
                  TRN {supplier.trn || "—"} · Balance {num(Number(supplier.balance))}{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={() =>
                      void openAppPath(
                        "/reports?tab=supp&supplier=" +
                          encodeURIComponent(supplierId) +
                          "&from=" +
                          month +
                          "-01&to=" +
                          monthEnd(month),
                        "supplier-" + supplierId,
                        "Supplier statement",
                        { separate: true },
                      ).then(fail)
                    }
                  >
                    Supplier statement
                  </button>
                </div>
              )}
            </div>
            <Field label="Supplier bill no.">
              <Input value={bill} onChange={(e) => setBill(e.target.value)} />
            </Field>
            <Field label="Expense account">
              <SearchSelect
                items={expenses.map((a) => ({ ...a, id: a.code }))}
                value={code}
                getLabel={(a) => a.code + " · " + a.name}
                getCode={(a) => a.code}
                placeholder="Choose expense"
                onChange={(id) => setCode(id)}
              />
            </Field>
            <div className="col-span-full">
              <Field label="Expense description">
                <Input value={description} onChange={(e) => describe(e.target.value)} />
              </Field>
            </div>
            <Field label="Tax rate">
              <select
                className={selectStyle}
                value={rate?.id || ""}
                onChange={(e) => setRate(e.target.value)}
              >
                {rates.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} · {r.rate}%
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Total including tax before rounding">
              <Input
                type="number"
                step="any"
                value={gross}
                onChange={(e) => setGross(e.target.value)}
              />
            </Field>
            <label>
              <input
                type="checkbox"
                checked={rounded}
                onChange={(e) => {
                  round(e.target.checked);
                  setCash(gross);
                }}
              />{" "}
              Apply round-off
            </label>
            {rounded && (
              <Field label="Actual cash paid">
                <Input
                  type="number"
                  step="any"
                  value={cash}
                  onChange={(e) => setCash(e.target.value)}
                />
              </Field>
            )}
            {rounded && (!policy.master || !policy.purchases.enabled) && (
              <p className="col-span-full">Enable purchase round-off in Invoice Design first.</p>
            )}
            <div className="col-span-full rounded-lg bg-muted/10 p-3 text-sm tabular-nums">
              Taxable {num(calc.amount)} · VAT {num(calc.vatAmount)} · Total {num(before)}
              {rounded && (
                <>
                  {" "}
                  · Round-off {paid > before ? "+" : ""}
                  {num(request.amount)}
                </>
              )}
              <p className="font-semibold">
                Pay {activeCurrency()} {num(paid)} from {petty?.code} · {petty?.name}
              </p>
              {person && (
                <>
                  Sheet balance {num(person.balance)} → {num(money(person.balance - paid))}
                </>
              )}
              <p>Posted immediately. Excluded from the monthly journal.</p>
            </div>
            {features.receipts && (
              <Field
                label={features.billAttachment ? "Attach invoice (required)" : "Attach invoice"}
              >
                <input
                  key={notice + String(!!file)}
                  className="max-w-full"
                  type="file"
                  accept="image/jpeg,image/png,application/pdf"
                  onChange={(e) => attach(e.target.files?.[0])}
                />
                {file?.name}
              </Field>
            )}
            {features.duplicates && error.includes("duplicate") && (
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => confirm(e.target.checked)}
                />{" "}
                Confirm similar expense
              </label>
            )}
          </>
        )}
      </fieldset>
      {(error || suppliers.error || taxes.error) && (
        <p role="alert" className="text-danger">
          {error || message(suppliers.error || taxes.error)}
        </p>
      )}
    </FormDialog>
  );
}

function CashReport({ people, month, num, close }: Props & { close: () => void }) {
  const { settings } = useApp();
  const [period, setPeriod] = useState(month),
    [holder, filter] = useState("");
  const [busy, wait] = useState(false),
    [error, fail] = useState("");
  const report = useQuery({
    queryKey: ["petty-review", "cashReport", period, holder],
    enabled: !!period,
    queryFn: () => pettyLookup({ data: { mode: "cashReport", month: period, personId: holder } }),
  });
  const bills = report.data?.cashBills || [];
  const title = "Cash purchase bills",
    file = "cash-purchases-" + period;
  const subtitle =
    (period ? monthLabel(period) : "") +
    " · " +
    (people.find((p) => p.id === holder)?.name || "All people") +
    " · " +
    activeCurrency();
  const headers = [
    "Sl. No.",
    "Bill No.",
    "Vendor Name",
    "Taxable Amount",
    "VAT",
    "Total Amount",
    "Vendor TRN",
  ];
  const rows = bills.map((b, i) => [i + 1, b.number, b.vendor, b.taxable, b.tax, b.total, b.trn]);
  const sums = [3, 4, 5].map((i) => money(rows.reduce((n, r) => n + Number(r[i]), 0)));
  rows.push(["", "", "Total", ...sums, ""]);
  const display = (v: string | number, i: number) =>
    i >= 3 && i <= 5 ? num(Number(v)) : String(v);
  async function output(format: string) {
    wait(true);
    fail("");
    try {
      if (format === "Excel") {
        await downloadExcel(file, [
          {
            name: title,
            title,
            company: settings?.company_name,
            subtitle,
            headers,
            rows,
            columns: [
              { fmt: "int" },
              { fmt: "text" },
              { fmt: "text" },
              { fmt: "money" },
              { fmt: "money" },
              { fmt: "money" },
              { fmt: "text" },
            ],
            totalRows: [bills.length],
          },
        ]);
        return;
      }
      const body =
        "<table><thead><tr>" +
        headers.map((h) => "<th>" + htmlEscape(h) + "</th>").join("") +
        "</tr></thead><tbody>" +
        rows
          .map(
            (row) =>
              "<tr>" +
              row
                .map(
                  (v, i) =>
                    "<td" +
                    (i >= 3 && i <= 5 ? ' style="text-align:right"' : "") +
                    ">" +
                    htmlEscape(display(v, i)) +
                    "</td>",
                )
                .join("") +
              "</tr>",
          )
          .join("") +
        "</tbody></table>";
      const html = reportFrame(title, settings, body, {
        landscape: true,
        period: subtitle,
        currency: activeCurrency(),
      });
      if (format === "Print") printHtml(title, html);
      else {
        const result = await saveReportPdf({ filename: file + ".pdf", html, module: "Report" });
        if (!result.ok) throw new Error(result.error || "Could not save PDF.");
      }
    } catch (e) {
      fail(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <FormDialog
      title={title}
      busy={busy}
      onClose={close}
      footer={
        <>
          {["Excel", "Print", "PDF"].map((f) => (
            <Button
              key={f}
              disabled={busy || !period || !!report.error || !bills.length || report.isFetching}
              onClick={() => output(f)}
            >
              {f}
            </Button>
          ))}
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Month">
          <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
        </Field>
        <Field label="Cash holder">
          <SearchSelect
            items={people}
            value={holder}
            getLabel={(p) => p.name}
            placeholder="All people"
            onChange={(id) => filter(id)}
          />
        </Field>
      </div>
      <p className="my-3 text-sm">
        Linked cash bills by invoice date · {activeCurrency()} · Total = taxable amount + VAT
      </p>
      {error && <p role="alert">{error}</p>}
      {!period ? (
        "Choose a month"
      ) : report.error ? (
        message(report.error)
      ) : report.isPending ? (
        "Loading…"
      ) : !bills.length ? (
        "No linked cash purchase bills."
      ) : (
        <div className="overflow-auto">
          <table className="w-full text-left text-sm tabular-nums">
            <thead>
              <tr>
                {headers.map((h) => (
                  <th className="p-2" key={h}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, n) => (
                <tr key={n} className="border-t border-border last:font-semibold">
                  {r.map((v, i) => (
                    <td key={i} className={i >= 3 && i <= 5 ? "p-2 text-right" : "p-2"}>
                      {display(v, i)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </FormDialog>
  );
}
