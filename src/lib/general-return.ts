/**
 * Fix 958: the tax return of a General company, without a database: the value of every source a box can show (from the same rows as the
 * tax report), the check against the books, the journal lines of a sent return and its Print / PDF / Excel.
 */
import { byRate, type GeneralTaxReport, type GenLine, type GenRateRow, type GenRegisterRow } from "./general-tax-report.ts";
import { money, moneyHalfUnit } from "./money.ts";
import { tablePack, type TableRow } from "./report-tables.ts";
import type { StatementCompany } from "./report-platform.ts";
import { accountSource, codeSource, sourcesOf, type GeneralReturn, type ReturnValue } from "./tax/packs/gen/tax-return.ts";
import { formatDate } from "./utils.ts";

/** A tax account in the books: what the period moved (tax on sales or tax claimed back, both as a plus) and what is left from before it. */
export type ReturnAccount = { code: string; name: string; side: "output" | "input"; moved: number; earlier: number };
/** The invoice or bill a note belongs to: its tax and the extra taxes inside it. */
export type LinkedTax = Record<string, { tax: number; extras: number }>;

export type ReturnInput = {
  report: GeneralTaxReport;
  saleLines: GenLine[];
  purchaseLines: GenLine[];
  /** Returned items of a credit note (docId = the note). */
  noteLines: GenLine[];
  linked: LinkedTax;
  accounts: ReturnAccount[];
  /** What the tax office still owes us from earlier returns. */
  credit: number;
};

const sum = (list: readonly number[]) => money(list.reduce((a, n) => a + n, 0));
const kept = (d: GenRegisterRow) => money(d.tax - (d.notRecovered || 0));

/** Notes as rows per rate: by their own returned items, else by the lines of the document they belong to. */
function noteRows(notes: GenRegisterRow[], own: GenLine[], linkedLines: GenLine[], linked: LinkedTax): GenRateRow[] {
  const lines: GenLine[] = [];
  const docs = notes.map((n) => {
    const mine = own.filter((l) => l.docId === n.id);
    lines.push(...(mine.length ? mine : linkedLines.filter((l) => l.docId === n.linkId).map((l) => ({ ...l, docId: n.id }))));
    const of = linked[n.linkId || ""];
    const extra = of && of.tax > 0 && of.extras > 0 ? money((n.tax * of.extras) / of.tax) : 0;
    return { ...n, extras: extra > 0 ? [{ name: "extra", base: 0, amount: extra }] : [] };
  });
  return byRate(docs, lines).filter((r) => !r.name);
}

/** The value of every source a box can show. */
export function returnSourceValue(input: ReturnInput): (src: string) => number {
  const { report: r, accounts } = input;
  const t = r.totals;
  const invoices = r.sales.filter((d) => d.kind === "invoice");
  const credits = r.sales.filter((d) => d.kind === "credit-note");
  const bills = r.purchases.filter((d) => d.kind === "purchase");
  const normal = bills.filter((d) => d.vatKind !== "REVERSE");
  const debits = r.purchases.filter((d) => d.kind === "debit-note" && d.vatKind !== "REVERSE");
  const plain = (rows: GenRateRow[]) => rows.filter((x) => !x.name);
  const claimed = (d: GenRegisterRow) => ({ ...d, tax: kept(d), originalTax: d.tax });
  let made: { sales: [GenRateRow[], GenRateRow[]]; buy: [GenRateRow[], GenRateRow[]]; in: [GenRateRow[], GenRateRow[]] } | null = null;
  const rows = () => (made ??= {
    sales: [plain(byRate(invoices, input.saleLines)), noteRows(credits, input.noteLines, input.saleLines, input.linked)],
    buy: [plain(byRate(normal, input.purchaseLines)), noteRows(debits, [], input.purchaseLines, input.linked)],
    in: [plain(byRate(normal.filter((d) => d.recoverable).map(claimed), input.purchaseLines)), noteRows(debits.filter((d) => d.recoverable).map(claimed), [], input.purchaseLines, input.linked)],
  });
  const net = (side: "sales" | "buy" | "in", what: "taxable" | "tax", pick: (x: GenRateRow) => boolean) => {
    const [plus, minus] = rows()[side];
    return money(sum(plus.filter(pick).map((x) => x[what])) - sum(minus.filter(pick).map((x) => x[what])));
  };
  const cat = (...list: string[]) => (x: GenRateRow) => list.includes(x.category || "");
  const moved = (side: "output" | "input") => sum(accounts.filter((a) => a.side === side).map((a) => a.moved));
  return (src) => {
    const code = codeSource(src);
    if (code) {
      const pick = (x: GenRateRow) => (x.code || "").toLowerCase() === code.code.toLowerCase();
      if (code.side === "sales" || code.side === "buy") return net(code.side, "taxable", pick);
      return net(code.side === "out" ? "sales" : "in", "tax", pick);
    }
    const acc = accountSource(src);
    if (acc) return accounts.find((a) => a.side === acc.side && a.code === acc.code)?.moved ?? 0;
    switch (src) {
      case "sales": return net("sales", "taxable", () => true);
      case "sales-tax": return net("sales", "taxable", cat("standard", "reduced"));
      case "sales-std": return net("sales", "taxable", cat("standard"));
      case "sales-red": return net("sales", "taxable", cat("reduced"));
      case "sales-zero": return net("sales", "taxable", cat("zero"));
      case "sales-exempt": return net("sales", "taxable", cat("exempt"));
      case "sales-out": return net("sales", "taxable", cat("out_of_scope"));
      case "out": return money(t.outputTax - t.creditNoteTax);
      case "buy": return net("buy", "taxable", () => true);
      case "buy-tax": return net("buy", "taxable", cat("standard", "reduced"));
      case "buy-zero": return net("buy", "taxable", cat("zero", "exempt", "out_of_scope"));
      case "in": return money(t.inputTax - t.debitNoteTax);
      case "lost": return t.notRecoverable;
      case "rc-value": return sum(r.purchases.filter((d) => d.vatKind === "REVERSE").map((d) => (d.kind === "purchase" ? d.taxable : -d.taxable)));
      case "rc-out": return t.reverseCharge;
      case "rc-in": return t.reverseInput;
      case "other-out": return money(moved("output") - t.netOutput);
      case "other-in": return money(moved("input") - t.netInput);
      case "earlier": return money(sum(accounts.map((a) => (a.side === "output" ? a.earlier : -a.earlier))));
      case "credit": return input.credit;
      default: return 0;
    }
  };
}

export type ReturnSums = {
  /** Amount per account the journal of the return clears. */
  clear: Array<{ code: string; name: string; side: "output" | "input"; amount: number }>;
  output: number;
  input: number;
  /** Tax of the period in the books: to pay (+) or to get back (-). */
  booked: number;
  /** What the form should ask for: the books, less the credit when the form takes it off. */
  expected: number;
};

/** The books of the period. What is left from earlier periods is taken along only when a box shows it. */
export function returnSums(setup: Pick<GeneralReturn, "boxes" | "payBox">, accounts: readonly ReturnAccount[], credit: number): ReturnSums {
  const earlier = setup.boxes.some((b) => b.src === "earlier");
  const clear = accounts.map((a) => ({ code: a.code, name: a.name, side: a.side, amount: money(a.moved + (earlier ? a.earlier : 0)) })).filter((a) => Math.abs(a.amount) >= moneyHalfUnit());
  const output = sum(clear.filter((a) => a.side === "output").map((a) => a.amount));
  const input = sum(clear.filter((a) => a.side === "input").map((a) => a.amount));
  const booked = money(output - input);
  return { clear, output, input, booked, expected: money(booked - (sourcesOf(setup.boxes, setup.payBox).has("credit") ? credit : 0)) };
}

/** The tax accounts of the period that the box to pay does not hold, for example a levy that was taken out of the setup. */
export function notInPayBox(setup: Pick<GeneralReturn, "boxes" | "payBox">, clear: ReturnSums["clear"]): ReturnSums["clear"] {
  const used = sourcesOf(setup.boxes, setup.payBox);
  if ([...used].some((s) => codeSource(s))) return [];
  return clear.filter((a) => (a.side === "output" ? !used.has("out") && !used.has(`outacc:${a.code}`) : !used.has("in") && !used.has(`inacc:${a.code}`)));
}

export type ReturnLine = { code: string; name: string; debit: number; credit: number };

/** The journal of a sent return: every tax account is emptied, the rest stays on the account of the tax to pay. `diff` = form less books. */
export function returnJournal(s: ReturnSums, payable: { code: string; name: string }, diff: number, diffAccount?: { code: string; name: string }): ReturnLine[] {
  const line = (a: { code: string; name: string }, debit: number): ReturnLine => ({ code: a.code, name: a.name, debit: debit > 0 ? money(debit) : 0, credit: debit < 0 ? money(-debit) : 0 });
  return [
    ...s.clear.map((a) => line(a, a.side === "output" ? a.amount : -a.amount)),
    ...(diffAccount && Math.abs(diff) >= moneyHalfUnit() ? [line(diffAccount, diff)] : []),
    line(payable, -money(s.booked + diff)),
  ].filter((l) => l.debit + l.credit >= moneyHalfUnit());
}

export type SentStatus = "Nothing to pay" | "To pay" | "Partly paid" | "Paid" | "To get back" | "Settled";
/** Where a sent return stands. `ledger` = what the account of the tax to pay still holds (+ we owe, - we get back). */
export function sentStatus(net: number, paid: number, ledger: number): { status: SentStatus; due: number } {
  const half = moneyHalfUnit();
  if (Math.abs(net) < half) return { status: "Nothing to pay", due: 0 };
  const left = money(net - paid);
  const due = net > 0 ? money(Math.max(0, Math.min(left, ledger))) : money(Math.min(0, Math.max(left, ledger)));
  if (Math.abs(due) < half) return { status: net > 0 ? "Paid" : "Settled", due: 0 };
  return { status: net < 0 ? "To get back" : paid >= half ? "Partly paid" : "To pay", due };
}

export function returnPack(input: { from: string; to: string; taxName: string; boxes: readonly ReturnValue[]; payBox: string; whole: boolean; notes: string[]; state: string }, currency: string, company: StatementCompany = {}) {
  const title = `${input.taxName} return`;
  const rows: TableRow[] = input.boxes.map((b) => ({ no: b.no, text: b.text, amount: b.value, ...(b.no.toLowerCase() === input.payBox.toLowerCase() ? { rowKind: "subtotal" as const } : {}) }));
  const pay = input.boxes.find((b) => b.no.toLowerCase() === input.payBox.toLowerCase())?.value ?? 0;
  const pack = tablePack({
    reportKey: "gen-return", title, from: input.from, to: input.to, company, currency, rows,
    tiles: [{ label: pay < 0 ? "To get back" : "To pay", value: Math.abs(pay), money: true }, { label: "Return", value: input.state }],
    notes: [...input.notes, `Period ${formatDate(input.from)} to ${formatDate(input.to)}.`],
    excel: { name: "Tax return", title, subtitle: `${input.from} to ${input.to} · ${currency}`, file: `tax-return-${input.from}-${input.to}` },
  });
  return { title, file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: pack.sheets };
}
