import type { BooksAnswer } from "@/lib/server/books-report";
import { bankReconciliation, methodWord } from "@/lib/books-report";
import { tablePack, type TableRow } from "@/lib/report-tables";
import type { StatementCompany } from "@/lib/report-platform";

/**
 * Fix 759: print, PDF and Excel of the Day book, Cash and bank book, Receipts register, Payments register and Bank reconciliation
 * check from the common report platform. Columns are set in Settings > Report design.
 */
const NBSP = String.fromCharCode(160);

export type BooksPackOptions = { detail?: boolean; statement?: number | null; accountLabel?: string };

export function booksReportPack(data: BooksAnswer, currency: string, company: StatementCompany = {}, opts: BooksPackOptions = {}) {
  const period = { from: data.from, to: data.to };
  if (data.kind === "daybook" && data.day) {
    const day = data.day;
    const rows: TableRow[] = [];
    const byVoucher = new Map<string, typeof day.lines>();
    for (const l of day.lines) { const list = byVoucher.get(l.voucherId) || []; list.push(l); byVoucher.set(l.voucherId, list); }
    for (const v of day.vouchers) {
      // Fix 762: a voucher always balances, so without lines it shows ONE amount; with lines each account shows its own debit or credit
      if (opts.detail) rows.push({ date: v.date, no: v.entryNo, type: v.type, ref: v.ref, narration: v.narration, rowKind: "subtotal" });
      else rows.push({ date: v.date, no: v.entryNo, type: v.type, ref: v.ref, account: v.accounts, narration: v.narration, amount: v.debit });
      if (opts.detail) for (const l of byVoucher.get(v.id) || []) rows.push({ account: `${NBSP}${NBSP}${l.code} ${l.name}`, narration: l.narration, debit: l.debit || "", credit: l.credit || "" });
    }
    const title = "Day Book";
    const pack = tablePack({
      reportKey: "day-book", title, ...period, company, currency, rows,
      totals: opts.detail ? { narration: `Total · ${day.vouchers.length} vouchers`, debit: day.debit, credit: day.credit } : { narration: `Total · ${day.vouchers.length} vouchers`, amount: day.debit },
      onlyColumns: opts.detail ? ["date", "no", "type", "ref", "account", "narration", "debit", "credit"] : ["date", "no", "type", "ref", "account", "narration", "amount"],
      tiles: opts.detail
        ? [{ label: "Vouchers", value: String(day.vouchers.length) }, { label: "Total debit", value: day.debit, money: true }, { label: "Total credit", value: day.credit, money: true }]
        : [{ label: "Vouchers", value: String(day.vouchers.length) }, { label: "Total amount", value: day.debit, money: true }],
      notes: ["Every posted voucher of the period in date order. Each voucher is one amount (its debit equals its credit). Tick 'With lines' to see the debit and credit of every account. Reversed vouchers and their reversals are left out, as in the ledger reports."],
      excel: { name: title, title, subtitle: `${data.from} to ${data.to} · ${currency}`, file: "day-book" },
    });
    return { title, file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: pack.sheets };
  }
  if (data.kind === "cashbook" && data.cash) {
    const c = data.cash;
    const single = c.account !== "all";
    const name = single ? c.accounts.find((a) => a.code === c.account)?.name || c.account : "All cash and bank accounts";
    const rows: TableRow[] = [{ narration: "Opening balance", balance: c.opening, rowKind: "subtotal" }];
    for (const l of c.lines) rows.push({ date: l.date, no: l.entryNo, account: l.accountName, type: l.type, narration: l.narration, debit: l.debit || "", credit: l.credit || "", balance: l.balance });
    const title = `Cash and Bank Book · ${name}`;
    const pack = tablePack({
      reportKey: "cash-book", title: "Cash and Bank Book", ...period, company, currency, rows,
      totals: { narration: "Total and closing balance", debit: c.debit, credit: c.credit, balance: c.closing },
      onlyColumns: single ? ["date", "no", "type", "narration", "debit", "credit", "balance"] : ["date", "no", "account", "type", "narration", "debit", "credit", "balance"],
      basis: name,
      tiles: [{ label: "Opening", value: c.opening, money: true }, { label: "Received", value: c.debit, money: true }, { label: "Paid", value: c.credit, money: true }, { label: "Closing", value: c.closing, money: true }],
      notes: ["Received = debit to the account, paid = credit. Post-dated cheques are in the bank only after they are cleared."],
      excel: { name: "Cash and bank book", title, subtitle: `${data.from} to ${data.to} · ${currency}`, file: "cash-and-bank-book" },
    });
    return { title: "Cash and Bank Book", file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: pack.sheets };
  }
  if ((data.kind === "receipts" || data.kind === "payments") && data.register) {
    const r = data.register;
    const sales = data.kind === "receipts";
    const rows: TableRow[] = r.rows.map((x) => ({ date: x.date, no: x.no, partyCode: x.partyCode, party: x.party, method: methodWord(x.method), account: x.account, chequeNo: x.chequeNo, amount: x.amount, discount: x.discount || "", withheld: x.withheld || "", pdc: x.pdc }));
    const title = sales ? "Receipts Register" : "Payments Register";
    const pack = tablePack({
      reportKey: sales ? "receipts-register" : "payments-register", title, ...period, company, currency, rows,
      totals: { party: `Total · ${r.rows.length}`, amount: r.amount, discount: r.discount, withheld: r.withheld },
      onlyColumns: ["date", "no", "partyCode", "party", "method", "account", "chequeNo", "amount", "discount", ...(r.withheld ? ["withheld"] : []), ...(sales ? ["pdc"] : [])],
      tiles: [{ label: sales ? "Received" : "Paid", value: r.amount, money: true }, { label: "Documents", value: String(r.rows.length) }, ...r.byMethod.slice(0, 2).map((m) => ({ label: methodWord(m.method), value: m.amount, money: true }))],
      sections: [{
        title: "By method",
        columns: [{ key: "method", label: "Method", numeric: false }, { key: "count", label: "Documents", numeric: true, fmt: "int" }, { key: "amount", label: "Amount", numeric: true, fmt: "money" }, { key: "discount", label: "Discount", numeric: true, fmt: "money" }],
        rows: r.byMethod.map((m) => ({ method: methodWord(m.method), count: m.count, amount: m.amount, discount: m.discount })),
        totals: null,
      }],
      notes: [sales ? "Receipts as saved. A receipt that was deleted is not listed." : "Payments as saved. A payment that was deleted is not listed.", "Amount = cash moved; discount = settled by discount without cash.", ...(r.withheld ? ["Tax kept back = withholding tax; the invoice or bill is settled without that cash."] : [])],
      excel: { name: title, title, subtitle: `${data.from} to ${data.to} · ${currency}`, file: sales ? "receipts-register" : "payments-register" },
    });
    return { title, file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: pack.sheets };
  }
  if (data.kind === "bankrec" && data.bank) {
    const b = data.bank;
    const rec = bankReconciliation(b.book, opts.statement ?? null);
    const rows: TableRow[] = [
      { label: `Balance as per books at ${data.to}`, balance: rec.book, rowKind: "subtotal" },
      { label: "Balance as per bank statement", balance: rec.statement == null ? "" : rec.statement },
      { label: rec.difference == null ? "Difference to explain (enter the statement balance)" : rec.side === "match" ? "Difference: none, the books agree with the statement" : "Difference to explain (statement less books)", balance: rec.difference == null ? "" : rec.difference, rowKind: "subtotal" },
      { label: "Movements in the books, last 45 days", rowKind: "section" },
      ...b.recent.map((l) => ({ date: l.date, label: l.narration || l.type, debit: l.debit || "", credit: l.credit || "", balance: l.balance })),
    ];
    const title = `Bank Reconciliation Check · ${b.accountName}`;
    const pack = tablePack({
      reportKey: "bank-rec", title: "Bank Reconciliation Check", ...period, company, currency, rows,
      basis: `${b.accountName} as at ${data.to}`,
      tiles: [{ label: "Books", value: rec.book, money: true }, ...(rec.statement == null ? [] : [{ label: "Statement", value: rec.statement, money: true }, { label: "Difference", value: rec.difference ?? 0, money: true }])],
      notes: ["A check, not a saved reconciliation: nothing is marked as cleared. The difference is usually cheques issued and not yet presented, deposits not yet credited by the bank, or bank charges not yet recorded. Post-dated cheques stay out of the bank balance until they are cleared."],
      excel: { name: "Bank reconciliation", title, subtitle: `As at ${data.to} · ${currency}`, file: "bank-reconciliation-check" },
    });
    return { title: "Bank Reconciliation Check", file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: pack.sheets };
  }
  throw new Error("Nothing to print.");
}
