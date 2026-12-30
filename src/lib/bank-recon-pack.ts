import type { BankReport } from "@/lib/server/bank-recon";
import type { StatementCompany } from "@/lib/report-platform";
import { tablePack, type TableRow } from "@/lib/report-tables";
import { formatDate, localTodayISO } from "@/lib/utils";

/** Fix 935: the bank reconciliation statement for print, PDF and Excel. `finished` = false while the month is still open. */
export function bankReconPack(r: BankReport, currency: string, company: StatementCompany = {}, finished = true) {
  const f = r.figures, end = formatDate(r.end);
  const list = (title: string, entries: BankReport["open"], total: number, word: string): TableRow[] => (entries.length ? [
    { date: title, rowKind: "section" },
    ...entries.map((e) => ({ date: e.date, no: e.no, party: e.party, details: e.details, chequeNo: e.chequeNo, amount: Math.abs(e.amount) })),
    { party: word, amount: total, rowKind: "subtotal" },
  ] : []);
  const rows: TableRow[] = [
    { party: `Balance in SJMR on ${end}`, amount: f.book, rowKind: "subtotal" },
    ...list("Add: paid in SJMR, not on the statement yet", r.open.filter((e) => e.amount < 0), f.notPresented, "Cheques and payments not presented"),
    ...list("Less: received in SJMR, not on the statement yet", r.open.filter((e) => e.amount > 0), -f.notCredited, "Deposits not credited"),
    ...(Math.abs(f.older) >= 0.0005 ? [{ party: `Difference from before ${formatDate(r.startDate)}`, amount: f.older, rowKind: "subtotal" }] : []),
  ];
  const title = "Bank Reconciliation Statement";
  return tablePack({
    reportKey: "bank-statement", title, basis: `${r.accountCode} ${r.account}`, from: r.startDate, to: r.end, period: `Up to ${end}`, company, currency, rows,
    totals: { party: "Balance that should be on the statement", amount: f.should },
    tiles: [{ label: "Balance in SJMR", value: f.book, money: true }, { label: "On the statement", value: f.closing, money: true }, { label: "Difference", value: f.difference, money: true, tone: Math.abs(f.difference) < 0.0005 ? "pos" : "neg" }],
    notes: [finished ? `Finished by ${r.by} on ${formatDate(localTodayISO(new Date(r.at)))}.` : "Not finished yet."],
    excel: { name: "Bank reconciliation", title, subtitle: `${r.accountCode} ${r.account} · up to ${end} · ${currency}`, file: `bank-reconciliation-${r.accountCode}-${r.end}` },
  });
}
