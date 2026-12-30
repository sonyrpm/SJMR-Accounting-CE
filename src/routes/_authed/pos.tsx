import { partyContactHint } from "@/lib/party-contact";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { balanceText, partyListsOn } from "@/lib/party-lists";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SaveWarnDialog } from "@/components/save-warn-dialog";
import { useConfirmDialog } from "@/components/confirm-dialog";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { money } from "@/lib/money";
import { nid } from "@/lib/ids";
import { documentVat } from "@/lib/tax-options";
import { formTax } from "@/lib/gen-form-tax";
import { taxFreeOn, taxFreeWord } from "@/lib/tax-free";
import { activeRegime, taxNameOf } from "@/lib/tax/meta";
import { openPrintPreview } from "@/lib/print-preview";
import { useApp } from "@/lib/use-app";
import { formatCurrency } from "@/lib/utils";
import { listCustomers } from "@/lib/server/masters";
import { useNextDocNo } from "@/components/next-doc-hint";
import {
  getPosDesk,
  removePosPetty,
  savePosCashOut,
  savePosPetty,
  savePosPrefs,
  savePosSale,
  searchPosItems,
} from "@/lib/server/pos";

export const Route = createFileRoute("/_authed/pos")({
  component: PosPage,
});

type Line = {
  key: string;
  itemId: string;
  code: string;
  name: string;
  qty: number;
  unit: string;
  unitFactor?: number;
  unitPrice: number;
  description: string;
  stockQty: number;
  isService: boolean;
};

type Bill = {
  id: string;
  requestKey: string;
  lines: Line[];
  customerId: string;
  customerName: string;
  /** Fix 956 (General): the tax-free certificate of the customer. */
  customerTax?: { tax_free?: boolean; tax_free_cert?: string; tax_free_until?: string };
  salesman: string;
  method: "CASH" | "CARD" | "BANK_TRANSFER" | "CREDIT";
  cashAccount: string;
  tendered: string;
  discount: number;
  notes: string;
  date: string;
  selected: number;
};

type Desk = Awaited<ReturnType<typeof getPosDesk>>;

function newKey() {
  return nid();
}

function blankBill(salesman: string): Bill {
  return {
    id: newKey(),
    requestKey: newKey(),
    lines: [],
    customerId: "",
    customerName: "",
    salesman,
    method: "CASH",
    cashAccount: "",
    tendered: "",
    discount: 0,
    notes: "",
    date: new Date().toISOString().slice(0, 10),
    selected: -1,
  };
}

function PosPage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { staff, settings, can } = useApp();
  const nextInvoice = useNextDocNo("invoice");
  const deskQ = useQuery({ queryKey: ["pos-desk"], queryFn: () => getPosDesk() });
  const desk = deskQ.data;
  const [bills, setBills] = useState<Bill[]>([]);
  const [active, setActive] = useState(0);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<Awaited<ReturnType<typeof searchPosItems>>["items"]>([]);
  const [customerQ, setCustomerQ] = useState("");
  const [customers, setCustomers] = useState<Array<{ id: string; name: string; phone: string; balance: number; tax: Bill["customerTax"] }>>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [warn, setWarn] = useState("");
  const [pendingSave, setPendingSave] = useState(false);
  const [saved, setSaved] = useState<{ invoiceId: string; invoiceNo: string; receiptNo: string; change: number } | null>(null);
  const [dialog, setDialog] = useState("");
  const [draft, setDraft] = useState("");
  const [closeAsk, setCloseAsk] = useState<null | "app" | number>(null);
  const [clock, setClock] = useState(() => new Date());

  useEffect(() => {
    const t = window.setInterval(() => setClock(new Date()), 30000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!staff || bills.length) return;
    setBills([blankBill(staff.name)]);
  }, [staff, bills.length]);

  const bill = bills[active] || bills[0];
  const rate = (desk?.tax?.rate ?? settings?.default_tax_percent ?? settings?.vat_rate ?? 5) / 100;
  const free = activeRegime() === "GEN" && taxFreeOn(bill?.customerId ? bill.customerTax : null, bill?.date || "");
  const totals = useMemo(() => {
    const lines = (bill?.lines || []).map((line) => ({ amount: money(line.qty * line.unitPrice), rate }));
    const kind = free ? "EXEMPT" : "STANDARD"; // Fix 956: a tax-free customer pays no tax at the counter
    const plain = documentVat(lines, bill?.discount || 0, kind, "sale");
    // Fix 954: a General company's levies are part of what the customer pays
    const tax = formTax({ side: "sales", kind, discount: bill?.discount || 0, vatAmount: plain.vatAmount, totalAmount: plain.totalAmount, lines: (bill?.lines || []).map((line, i) => ({ amount: lines[i].amount, quantity: line.qty, ratePct: rate * 100, code: desk?.tax?.code })) });
    return { ...plain, vatAmount: tax.vatAmount, totalAmount: tax.totalAmount, rows: tax.rows };
  }, [bill, rate, free, desk?.tax?.code]);
  const tendered = money(bill?.tendered);
  const change = bill?.method === "CASH" ? Math.max(0, money(tendered - totals.totalAmount)) : 0;
  const previewNo = nextInvoice.no || (settings ? `${settings.invoice_prefix}${settings.next_invoice_no}` : "");
  const linked = desk?.prefs.employeeCash.find((row) => row.userId === staff?.user_id)?.accountCode || "";

  function patch(partial: Partial<Bill>) {
    setBills((rows) => rows.map((row, i) => (i === active ? { ...row, ...partial } : row)));
  }

  function patchLine(index: number, partial: Partial<Line>) {
    if (!bill) return;
    const lines = bill.lines.map((line, i) => (i === index ? { ...line, ...partial } : line));
    patch({ lines });
  }

  async function runSearch(q: string) {
    setSearch(q);
    if (!q.trim()) {
      setHits([]);
      return;
    }
    const result = await searchPosItems({ data: { q } });
    setHits(result.items);
    if (result.exact && result.items[0]) addItem(result.items[0]);
  }

  function addItem(item: Awaited<ReturnType<typeof searchPosItems>>["items"][number]) {
    if (!bill) return;
    const found = bill.lines.findIndex((line) => line.itemId === item.id && line.unit === (item.unit || "NOS"));
    if (found >= 0) {
      const lines = bill.lines.map((line, i) => (i === found ? { ...line, qty: line.qty + 1 } : line));
      patch({ lines, selected: found });
    } else {
      const line: Line = {
        key: newKey(),
        itemId: item.id,
        code: item.code,
        name: item.name,
        qty: 1,
        unit: item.unit || "NOS",
        unitFactor: item.unitFactor || 1,
        unitPrice: item.unitPrice,
        description: item.salesDescription,
        stockQty: item.stockQty,
        isService: item.isService,
      };
      patch({ lines: [...bill.lines, line], selected: bill.lines.length });
    }
    setSearch("");
    setHits([]);
  }

  function dirty(row: Bill) {
    return row.lines.length > 0;
  }

  async function commit(force = false) {
    if (!bill || busy) return;
    setErr("");
    if (!bill.lines.length) {
      setErr("Add at least one item");
      return;
    }
    const short = bill.lines.filter((line) => !line.isService && line.qty * (line.unitFactor || 1) - line.stockQty > 0.0001);
    if (short.length && settings?.negative_stock_block) {
      setErr("Not enough stock. This company blocks a sale that would go negative.");
      return;
    }
    if (short.length && settings?.negative_stock_warn !== false && !force) {
      setWarn(`${short[0]?.name || "An item"} would go below zero stock.`);
      setPendingSave(true);
      return;
    }
    const ok = await confirmTransactionSave("POS bill");
    if (!ok) return;
    setBusy(true);
    try {
      const result = await savePosSale({
        data: {
          requestKey: bill.requestKey,
          customerId: bill.customerId,
          invoiceDate: bill.date,
          salesPerson: bill.salesman,
          notes: bill.notes,
          taxRateId: desk?.tax?.id || "",
          discount: bill.discount,
          paymentMethod: bill.method,
          tendered,
          cashAccount: bill.method === "CASH"
            ? (bill.cashAccount || linked || desk?.cashAccounts?.find((row) => row.kind === "cash")?.code || "")
            : (bill.cashAccount || desk?.cashAccounts?.find((row) => row.kind === "bank")?.code || ""),
          items: bill.lines.map((line) => ({
            itemId: line.itemId,
            description: line.name,
            extraDesc: line.description,
            quantity: line.qty,
            unitCode: line.unit,
            unitPrice: line.unitPrice,
            taxRateId: desk?.tax?.id || "",
          })),
        },
      });
      setSaved({
        invoiceId: result.invoiceId,
        invoiceNo: result.invoiceNo,
        receiptNo: result.receiptNo,
        change: result.change,
      });
      try {
        openPrintPreview("invoice", result.invoiceId);
      } catch {
        setErr("Saved. The print did not open. Use Print again.");
      }
      patch({ ...blankBill(bill.salesman), id: bill.id, salesman: bill.salesman });
      void qc.invalidateQueries({ queryKey: ["me"] });
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not save the bill");
    } finally {
      setBusy(false);
      setPendingSave(false);
    }
  }

  const selected = bill && bill.selected >= 0 ? bill.lines[bill.selected] : undefined;
  const closeAskRef = useRef<HTMLDivElement>(null);
  useConfirmDialog(closeAsk !== null, closeAskRef, {
    onConfirm: () => {
      setCloseAsk(null);
      void commit();
    },
    onCancel: () => setCloseAsk(null),
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key;
      if (key === "F2" || key === "F3" || key === "F4" || key === "F6" || key === "F8" || key === "F9" || key === "F10" || key === "F11" || key === "F12") {
        event.preventDefault();
      }
      if (event.ctrlKey && (key === "p" || key === "t" || key === "m" || key === "f" || key === "P" || key === "T" || key === "M" || key === "F")) {
        event.preventDefault();
      }
      const k = key.toLowerCase();
      if (key === "F11") document.getElementById("pos-customer")?.focus();
      if (key === "F2") { setDraft(selected ? String(selected.qty) : ""); setDialog("qty"); }
      if (key === "F3") { setDraft(""); setDialog("discount"); }
      if (key === "F4" && bill && bill.selected >= 0) patch({ lines: bill.lines.filter((_, i) => i !== bill.selected), selected: -1 });
      if (key === "F6") { setDraft(selected?.unit || ""); setDialog("unit"); }
      if (key === "F8") { setDraft(""); setDialog("charge"); }
      if (key === "F9") { setDraft(String(bill?.discount || "")); setDialog("bill"); }
      if (key === "F10") setDialog("loyalty");
      if (key === "F12") { setDraft(bill?.notes || ""); setDialog("notes"); }
      if (event.ctrlKey && k === "t") setBills((rows) => [...rows, blankBill(staff?.name || "")]);
      if (event.ctrlKey && k === "p") void commit();
      if (event.ctrlKey && k === "m") patch({ method: "CREDIT" });
      if (event.ctrlKey && k === "f") setDialog("breakup");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (staff && !can("pos", "view")) {
    return <p className="p-6 text-sm">You do not have permission for POS Mode.</p>;
  }
  if (!bill) return <p className="p-6 text-sm text-slate-500">Opening the counter…</p>;

  const cashChoices = [
    ...(desk?.cashAccounts || []).filter((row) => bill.method === "CASH" ? row.kind === "cash" : row.kind === "bank").map((row) => ({ value: row.code, label: `${row.code} ${row.name}` })),
    ...(desk?.prefs.petty || []).filter((row) => row.active).map((row) => ({ value: row.accountCode, label: row.accountName })),
  ];
  if (linked && !cashChoices.some((row) => row.value === linked)) {
    const asset = desk?.assets.find((row) => row.code === linked);
    cashChoices.unshift({ value: linked, label: asset ? `${asset.code} ${asset.name}` : linked });
  }

  return (
    <div data-light-screen="" className="flex h-dvh flex-col bg-[#f7f8fa] text-[13px] text-slate-800">
      <header className="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {bills.map((row, index) => (
            <button
              key={row.id}
              type="button"
              className={`flex items-center gap-2 rounded-md border px-3 py-1.5 ${index === active ? "border-sky-400 bg-sky-50" : "border-slate-200 bg-white"}`}
              onClick={() => setActive(index)}
            >
              <span>{index === active && !dirty(row) ? `#${previewNo || "New"}` : dirty(row) ? "Held" : "New"}</span>
              <span
                className="text-slate-400"
                onClick={(event) => {
                  event.stopPropagation();
                  if (dirty(row)) setCloseAsk(index);
                  else {
                    const next = bills.filter((_, i) => i !== index);
                    setBills(next.length ? next : [blankBill(staff?.name || "")]);
                    setActive(0);
                  }
                }}
              >
                ×
              </span>
            </button>
          ))}
          <button
            type="button"
            className="rounded-md border border-slate-200 px-3 py-1.5"
            onClick={() => {
              setBills((rows) => [...rows, blankBill(bill.salesman)]);
              setActive(bills.length);
            }}
          >
            + New Bill [Ctrl+T]
          </button>
        </div>
        <button type="button" className="rounded-md border border-slate-200 px-2 py-1" onClick={() => setDialog("settings")} aria-label="POS settings">⚙</button>
        <button
          type="button"
          className="rounded-md border border-slate-200 px-2 py-1"
          onClick={() => {
            if (bills.some(dirty)) setCloseAsk("app");
            else void nav({ to: "/invoices" });
          }}
        >
          ×
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <section className="flex min-w-0 flex-1 flex-col">
          <div className="relative border-b border-slate-200 bg-white p-2">
            <input
              className="h-10 w-full rounded-md border border-sky-400 px-3"
              placeholder="Scan or search by item code, model no or item name"
              value={search}
              onChange={(event) => void runSearch(event.target.value)}
            />
            {hits.length > 0 ? (
              <div className="absolute left-2 right-2 top-12 z-10 max-h-56 overflow-auto rounded-md border border-slate-200 bg-white shadow">
                {hits.map((item) => (
                  <button key={item.id} type="button" className="block w-full px-3 py-2 text-left hover:bg-sky-50" onClick={() => addItem(item)}>
                    {item.code ? `${item.code} — ` : ""}{item.name}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-auto bg-white">
            <table className="w-full text-left">
              <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase text-slate-500">
                <tr>
                  {["#", "Item code", "Item name", "Qty", "Unit", "Price/unit without tax", "Tax applied", "Description", "Total"].map((head) => (
                    <th key={head} className="px-2 py-2 font-medium">{head}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {bill.lines.map((line, index) => {
                  const amount = money(line.qty * line.unitPrice);
                  const tax = money(amount * rate);
                  return (
                    <tr
                      key={line.key}
                      className={index === bill.selected ? "bg-sky-50" : ""}
                      onClick={() => patch({ selected: index })}
                    >
                      <td className="px-2 py-2">{index + 1}</td>
                      <td className="px-2 py-2">{line.code}</td>
                      <td className="px-2 py-2">{line.name}</td>
                      <td className="px-2 py-2">{line.qty}</td>
                      <td className="px-2 py-2">{line.unit}</td>
                      <td className="px-2 py-2">{line.unitPrice.toFixed(2)}</td>
                      <td className="px-2 py-2">{tax.toFixed(2)}</td>
                      <td className="px-2 py-2 text-slate-500">{line.description}</td>
                      <td className="px-2 py-2">{amount.toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <aside className="flex w-[340px] shrink-0 flex-col border-l border-slate-200 bg-white">
          <div className="grid grid-cols-2 gap-2 p-3">
            <input type="date" aria-label="Bill date" className="h-10 rounded-md border border-slate-200 px-2" value={bill.date} onChange={(event) => patch({ date: event.target.value })} />
            <div className="flex h-10 items-center justify-end rounded-md border border-slate-200 px-2 text-slate-500">
              {clock.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </div>
          </div>
          <div className="px-3">
            <input
              id="pos-customer"
              className="h-10 w-full rounded-md border border-slate-200 px-2"
              placeholder="Search customer name, phone, city or address [F11]"
              value={customerQ || bill.customerName}
              onChange={(event) => {
                const q = event.target.value;
                setCustomerQ(q);
                patch({ customerId: "", customerName: q });
                if (!q.trim()) {
                  setCustomers([]);
                  return;
                }
                void listCustomers({ data: { q } }).then((rows) => {
                  setCustomers(rows.slice(0, 12).map((row) => ({ id: row.id, name: row.name, phone: partyContactHint(row), balance: row.balance, tax: row })));
                }).catch(() => setCustomers([]));
              }}
            />
            {customers.length > 0 ? (
              <div className="max-h-40 overflow-auto border border-slate-200">
                {customers.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    className="block w-full truncate px-2 py-1.5 text-left hover:bg-sky-50"
                    onClick={() => {
                      patch({ customerId: row.id, customerName: row.name, customerTax: row.tax });
                      setCustomerQ("");
                      setCustomers([]);
                    }}
                  >
                    {row.name}{row.phone ? ` · ${row.phone}` : ""}{partyListsOn(settings, can("partyLists", "view")) ? ` · Balance ${balanceText(row.balance)}` : ""}
                  </button>
                ))}
              </div>
            ) : null}
            <button type="button" className="mt-1 text-xs text-sky-700" onClick={() => patch({ customerId: "", customerName: "" })}>Walk-in cash customer</button>
            {activeRegime() === "GEN" && bill.customerId && bill.customerTax?.tax_free ? <p className="mt-1 text-xs text-slate-500" data-tax-free="">{taxFreeWord(bill.customerTax, bill.date, taxNameOf())}</p> : null}
          </div>
          <div className="m-3 rounded-lg border border-sky-100 bg-sky-50 p-3">
            <div className="flex items-start justify-between">
              <div>
                <div className="text-lg font-semibold">Total {formatCurrency(totals.totalAmount, desk?.currency || "AED")}</div>
                <div className="text-xs text-slate-500">Items: {bill.lines.length}, Quantity: {bill.lines.reduce((sum, line) => sum + line.qty, 0)}</div>
              </div>
              <button type="button" className="text-sm text-sky-700" onClick={() => setDialog("breakup")}>Full Breakup [Ctrl+F]</button>
            </div>
          </div>
          <label className="px-3 text-xs text-slate-500">Salesman Name
            <select className="mt-1 h-10 w-full rounded-md border border-slate-200 bg-white px-2" value={bill.salesman} onChange={(event) => patch({ salesman: event.target.value })}>
              {[bill.salesman, ...(desk?.staff.map((row) => row.name) || [])].filter((name, index, all) => name && all.indexOf(name) === index).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <div className="mt-3 grid grid-cols-2 gap-2 px-3">
            <label className="text-xs text-slate-500">Payment Mode
              <select className="mt-1 h-10 w-full rounded-md border border-slate-200 bg-white px-2" value={bill.method} onChange={(event) => patch({ method: event.target.value as Bill["method"] })}>
                <option value="CASH">Cash</option>
                <option value="CARD">Card</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="CREDIT">Credit</option>
              </select>
            </label>
            <label className="text-xs text-slate-500">Amount Received
              <input className="mt-1 h-10 w-full rounded-md border border-slate-200 px-2 text-right" inputMode="decimal" value={bill.tendered} onChange={(event) => patch({ tendered: event.target.value })} />
            </label>
          </div>
          {bill.method === "CASH" ? (
            <label className="mt-3 block px-3 text-xs text-slate-500">Cash account
              <select className="mt-1 h-10 w-full rounded-md border border-slate-200 bg-white px-2" value={bill.cashAccount || linked || cashChoices[0]?.value || ""} onChange={(event) => patch({ cashAccount: event.target.value })}>
                {cashChoices.map((row) => <option key={row.value} value={row.value}>{row.label}</option>)}
              </select>
            </label>
          ) : null}
          <div className="mt-auto flex items-center justify-between border-t border-slate-200 px-3 py-3">
            <span>Change to Return:</span>
            <strong>{formatCurrency(change, desk?.currency || "AED")}</strong>
          </div>
        </aside>
      </div>

      {err ? <p className="bg-red-50 px-3 py-1 text-sm text-red-700">{err}</p> : null}
      {saved ? (
        <p className="flex items-center justify-between bg-emerald-50 px-3 py-1 text-sm text-emerald-800">
          <span>Saved {saved.invoiceNo}{saved.receiptNo ? ` · Receipt ${saved.receiptNo}` : ""}{saved.change > 0 ? ` · Change ${saved.change.toFixed(2)}` : ""}</span>
          <button type="button" className="underline" onClick={() => openPrintPreview("invoice", saved.invoiceId)}>Print again</button>
        </p>
      ) : null}

      <footer className="grid grid-cols-[1fr_280px] gap-2 border-t border-slate-200 bg-white p-2">
        <div className="grid grid-cols-4 gap-2">
          {[
            ["Change Quantity [F2]", "qty"],
            ["Item Discount [F3]", "discount"],
            ["Remove Item [F4]", "remove"],
            ["Change Unit [F6]", "unit"],
            ["Additional Charges [F8]", "charge"],
            ["Bill Discount [F9]", "bill"],
            ["Loyalty Points [F10]", "loyalty"],
            ["Remarks [F12]", "notes"],
          ].map(([label, id]) => (
            <button
              key={id}
              type="button"
              className="h-11 rounded-md bg-[#d9ecff] text-[#2458c5]"
              onClick={() => {
                if (id === "remove") {
                  if (bill.selected >= 0) patch({ lines: bill.lines.filter((_, i) => i !== bill.selected), selected: -1 });
                  return;
                }
                setDraft(id === "qty" && selected ? String(selected.qty) : id === "bill" ? String(bill.discount || "") : id === "notes" ? bill.notes : "");
                setDialog(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="grid gap-2">
          <button type="button" disabled={busy} className="h-11 rounded-md bg-[#7ddec8] font-medium text-[#145246] disabled:opacity-60" onClick={() => void commit()}>
            {busy ? "Saving…" : "Save & Print Bill [Ctrl+P]"}
          </button>
          <button type="button" className="h-11 rounded-md bg-[#d9ecff] text-[#2458c5]" onClick={() => patch({ method: "CREDIT" })}>Other/Credit Payments [Ctrl+M]</button>
        </div>
      </footer>

      {dialog && dialog !== "settings" ? (
        <Modal title={dialog === "loyalty" ? "Loyalty points" : dialog === "breakup" ? "Full breakup" : "POS"} onClose={() => setDialog("")}>
          {dialog === "loyalty" ? <p>Loyalty points are not set up. Nothing was posted.</p> : null}
          {dialog === "breakup" ? (
            <div className="space-y-1">
              <p>Subtotal {totals.subtotal.toFixed(2)}</p>
              <p>Bill discount {money(bill.discount).toFixed(2)}</p>
              {(totals.rows ?? [{ label: taxNameOf(), amount: totals.vatAmount }]).map((row, i) => <p key={i}>{row.label} {row.amount.toFixed(2)}</p>)}
              <p>Total {totals.totalAmount.toFixed(2)}</p>
            </div>
          ) : null}
          {dialog === "qty" || dialog === "discount" || dialog === "unit" || dialog === "charge" || dialog === "bill" || dialog === "notes" ? (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (dialog === "qty" && selected) patchLine(bill.selected, { qty: Math.max(0.001, Number(draft) || selected.qty) });
                if (dialog === "discount" && selected) {
                  const off = Math.max(0, Number(draft) || 0);
                  patchLine(bill.selected, { unitPrice: money(Math.max(0, selected.unitPrice - off)) });
                }
                if (dialog === "unit" && selected) patchLine(bill.selected, { unit: draft.trim() || selected.unit });
                if (dialog === "charge" && draft.trim()) {
                  const amount = money(Number(draft) || 0);
                  if (amount > 0) {
                    patch({
                      lines: [...bill.lines, {
                        key: newKey(), itemId: "", code: "", name: "Additional charge", qty: 1, unit: "NOS",
                        unitPrice: amount, description: "", stockQty: 0, isService: true,
                      }],
                    });
                  }
                }
                if (dialog === "bill") patch({ discount: money(draft) });
                if (dialog === "notes") patch({ notes: draft });
                setDialog("");
              }}
            >
              {dialog === "unit" ? <p className="text-xs text-slate-500">Shown on this bill only. Item Master is not changed.</p> : null}
              {dialog === "discount" ? <p className="text-xs text-slate-500">Taken off the unit price. There is no separate discount column.</p> : null}
              {dialog === "notes" ? (
                <textarea aria-label="Notes" className="h-24 w-full rounded-md border border-slate-200 p-2" value={draft} onChange={(event) => setDraft(event.target.value)} />
              ) : dialog === "charge" ? (
                <input className="h-10 w-full rounded-md border border-slate-200 px-2" placeholder="Charge amount" value={draft} onChange={(event) => setDraft(event.target.value)} />
              ) : (
                <input aria-label={dialog === "unit" ? "Unit" : dialog === "bill" ? "Bill discount" : dialog === "discount" ? "Line discount" : "Quantity"} className="h-10 w-full rounded-md border border-slate-200 px-2" value={draft} onChange={(event) => setDraft(event.target.value)} />
              )}
              <button className="h-10 rounded-md bg-[#2458c5] px-4 text-white" type="submit">Apply</button>
            </form>
          ) : null}
        </Modal>
      ) : null}

      {dialog === "settings" && desk ? (
        <PosSettings desk={desk} userId={staff?.user_id || ""} canAccounts={can("accounts", "add")} onClose={() => setDialog("")} />
      ) : null}

      {closeAsk !== null ? (
        <div ref={closeAskRef} className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4" data-sjmr-confirm="">
          <div className="w-full max-w-md rounded-xl bg-white p-4 shadow-xl" role="dialog" aria-modal="true" aria-labelledby="pos-close-title">
            <h2 id="pos-close-title" className="font-semibold">This bill is not saved</h2>
            <p className="mt-2">Save, discard, or cancel?</p>
            <div className="mt-3 flex gap-2">
              <button type="button" className="rounded-md bg-[#7ddec8] px-3 py-2" data-dialog-confirm="" onClick={() => { setCloseAsk(null); void commit(); }}>Save</button>
              <button
                type="button"
                className="rounded-md bg-slate-100 px-3 py-2"
                onClick={() => {
                  if (closeAsk === "app") void nav({ to: "/invoices" });
                  else if (typeof closeAsk === "number") {
                    const next = bills.filter((_, i) => i !== closeAsk);
                    setBills(next.length ? next : [blankBill(staff?.name || "")]);
                    setActive(0);
                  }
                  setCloseAsk(null);
                }}
              >
                Discard
              </button>
              <button type="button" className="rounded-md px-3 py-2" data-dialog-cancel="" onClick={() => setCloseAsk(null)}>Cancel</button>
            </div>
          </div>
        </div>
      ) : null}

      <SaveWarnDialog
        open={pendingSave}
        message={warn}
        onCancel={() => setPendingSave(false)}
        onContinue={() => {
          setPendingSave(false);
          void commit(true);
        }}
      />
    </div>
  );
}

function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-xl bg-white p-4 shadow-xl" onClick={(event) => event.stopPropagation()}>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-semibold">{title}</h2>
          <button type="button" onClick={onClose}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function PosSettings({ desk, userId, canAccounts, onClose }: { desk: Desk; userId: string; canAccounts: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [err, setErr] = useState("");
  const mine = desk.prefs.permanentUserIds.includes(userId);
  const cash = desk.prefs.employeeCash.find((row) => row.userId === userId)?.accountCode || "";
  const [form, setForm] = useState({ employeeName: "", accountName: "", limit: "", openingAmount: "", fundingCode: "", employeeUserId: "" });
  const [cashOut, setCashOut] = useState({ pettyId: "", expenseCode: "", amount: "", notes: "" });

  async function refresh() {
    await qc.invalidateQueries({ queryKey: ["pos-desk"] });
    await qc.invalidateQueries({ queryKey: ["me"] });
  }

  return (
    <Modal title="POS settings" onClose={onClose}>
      <div className="max-h-[70vh] space-y-4 overflow-auto text-sm">
        {err ? <p className="text-red-700">{err}</p> : null}
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={mine}
            onChange={(event) => {
              void savePosPrefs({ data: { permanent: event.target.checked } }).then(refresh).catch((error) => setErr(error instanceof Error ? error.message : "Could not save"));
            }}
          />
          Permanent Login POS
        </label>
        <label className="block">Linked cash account
          <select
            className="mt-1 h-10 w-full rounded-md border border-slate-200"
            value={cash}
            onChange={(event) => {
              void savePosPrefs({ data: { cashAccountCode: event.target.value } }).then(refresh).catch((error) => setErr(error instanceof Error ? error.message : "Could not save"));
            }}
          >
            <option value="">Default cash</option>
            {desk.assets.map((row) => <option key={row.code} value={row.code}>{row.code} {row.name}</option>)}
            {desk.prefs.petty.filter((row) => row.active).map((row) => <option key={row.id} value={row.accountCode}>{row.accountCode} {row.accountName}</option>)}
          </select>
        </label>
        <div>
          <h3 className="font-medium">Petty cash</h3>
          {desk.prefs.petty.map((row) => (
            <div key={row.id} className="mt-1 flex items-center justify-between gap-2">
              <span>{row.accountName} {row.active ? "" : "(inactive)"}</span>
              {canAccounts ? <button type="button" className="text-xs text-red-700" onClick={() => void removePosPetty({ data: { id: row.id } }).then(refresh)}>Remove from POS</button> : null}
            </div>
          ))}
          {canAccounts ? (
            <form
              className="mt-2 space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                void savePosPetty({
                  data: {
                    employeeName: form.employeeName,
                    employeeUserId: form.employeeUserId,
                    accountName: form.accountName,
                    limit: Number(form.limit) || 0,
                    openingAmount: Number(form.openingAmount) || 0,
                    fundingCode: form.fundingCode,
                    active: true,
                  },
                }).then(() => {
                  setForm({ employeeName: "", accountName: "", limit: "", openingAmount: "", fundingCode: "", employeeUserId: "" });
                  return refresh();
                }).catch((error) => setErr(error instanceof Error ? error.message : "Could not save"));
              }}
            >
              <select className="h-10 w-full rounded-md border border-slate-200" aria-label="Employee user" value={form.employeeUserId} onChange={(event) => {
                const person = desk.staff.find((row) => row.userId === event.target.value);
                setForm({ ...form, employeeUserId: event.target.value, employeeName: person?.name || form.employeeName, accountName: person ? `Petty Cash - ${person.name}` : form.accountName });
              }}>
                <option value="">Employee</option>
                {desk.staff.map((row) => <option key={row.userId} value={row.userId}>{row.name}</option>)}
              </select>
              <input className="h-10 w-full rounded-md border border-slate-200 px-2" placeholder="Employee name" value={form.employeeName} onChange={(event) => setForm({ ...form, employeeName: event.target.value })} />
              <input className="h-10 w-full rounded-md border border-slate-200 px-2" placeholder="Account name" value={form.accountName} onChange={(event) => setForm({ ...form, accountName: event.target.value })} />
              <input className="h-10 w-full rounded-md border border-slate-200 px-2" placeholder="Limit per cash out" value={form.limit} onChange={(event) => setForm({ ...form, limit: event.target.value })} />
              <input className="h-10 w-full rounded-md border border-slate-200 px-2" placeholder="Opening float" value={form.openingAmount} onChange={(event) => setForm({ ...form, openingAmount: event.target.value })} />
              <select className="h-10 w-full rounded-md border border-slate-200" aria-label="Funding account" value={form.fundingCode} onChange={(event) => setForm({ ...form, fundingCode: event.target.value })}>
                <option value="">Funding account</option>
                {desk.assets.map((row) => <option key={row.code} value={row.code}>{row.code} {row.name}</option>)}
              </select>
              <button className="h-10 rounded-md bg-[#2458c5] px-3 text-white" type="submit">Save petty cash</button>
            </form>
          ) : <p className="text-xs text-slate-500">Creating a petty cash account needs Chart of Accounts permission.</p>}
        </div>
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void savePosCashOut({
              data: {
                pettyId: cashOut.pettyId,
                expenseCode: cashOut.expenseCode,
                amount: Number(cashOut.amount) || 0,
                notes: cashOut.notes,
              },
            }).then(() => setCashOut({ pettyId: "", expenseCode: "", amount: "", notes: "" }))
              .catch((error) => setErr(error instanceof Error ? error.message : "Could not post"));
          }}
        >
          <h3 className="font-medium">Cash out</h3>
          <select className="h-10 w-full rounded-md border border-slate-200" aria-label="Petty cash account" value={cashOut.pettyId} onChange={(event) => setCashOut({ ...cashOut, pettyId: event.target.value })}>
            <option value="">Petty cash</option>
            {desk.prefs.petty.filter((row) => row.active).map((row) => <option key={row.id} value={row.id}>{row.accountName}</option>)}
          </select>
          <select className="h-10 w-full rounded-md border border-slate-200" aria-label="Expense account" value={cashOut.expenseCode} onChange={(event) => setCashOut({ ...cashOut, expenseCode: event.target.value })}>
            <option value="">Expense</option>
            {desk.expenses.map((row) => <option key={row.code} value={row.code}>{row.name}</option>)}
          </select>
          <input className="h-10 w-full rounded-md border border-slate-200 px-2" placeholder="Amount" value={cashOut.amount} onChange={(event) => setCashOut({ ...cashOut, amount: event.target.value })} />
          <input className="h-10 w-full rounded-md border border-slate-200 px-2" placeholder="Note" value={cashOut.notes} onChange={(event) => setCashOut({ ...cashOut, notes: event.target.value })} />
          <button className="h-10 rounded-md bg-[#d9ecff] px-3 text-[#2458c5]" type="submit">Post cash out</button>
        </form>
      </div>
    </Modal>
  );
}
