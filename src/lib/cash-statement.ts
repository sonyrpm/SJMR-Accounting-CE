import { money } from "@/lib/money";

/** Fix 875: what one line of a cash or bank account was for: who paid or was paid, against which documents, and the kind of voucher (pure rules). */
export type CashDetail = {
  type: string;
  /** Customer, supplier, employee, petty cash holder, payee, or the other account when there is no person. */
  party: string;
  side: "customer" | "supplier" | "employee" | "";
  details: string;
  /** The other account(s) of the voucher. */
  account: string;
  /** Clock time of the entry, only when it was made on the voucher's own date. */
  time: string;
};
export type CashDoc = { kind: "receipt" | "payment" | "invoice" | "purchase" | "credit" | "debit"; party: string; refs: string[]; notes: string; cheque: string; cleared?: boolean };
export type CashOther = { code: string; name: string; type: string; cash: boolean; bank: boolean; party: string; side: "customer" | "supplier" | ""; narration: string };
export type CashVoucher = { sourceType: string; narration: string; lineNarration: string; time: string; own: "cash" | "bank"; dir: "in" | "out"; doc?: CashDoc; employee?: string; petty?: { person: string; kind: string; description: string }; others: CashOther[] };

/** The fixed words the program itself writes on a cash line; they say nothing about the entry. */
const FIXED = /^(cash\/bank( received| paid)?|bank\/cash|cash sale|cash purchase|expense payment|bank — pdc .*)$/i;
export const isFixedNarration = (text: string) => !text.trim() || FIXED.test(text.trim());

const join = (...parts: string[]) => parts.map((p) => p.trim()).filter(Boolean).join(" · ");
const some = (list: string[], most: number) => (list.length > most ? `${list.slice(0, most).join(", ")} + ${list.length - most} more` : list.join(", "));
const unique = (list: string[]) => Array.from(new Set(list.map((x) => x.trim()).filter(Boolean)));
const short = (text: string) => { const one = text.replace(/\s+/g, " ").trim(); return one.length > 120 ? `${one.slice(0, 119)}…` : one; };

export function describeCash(v: CashVoucher): CashDetail {
  const others = v.others, account = some(unique(others.map((o) => o.name || o.code)), 2);
  const out = (type: string, party: string, side: CashDetail["side"], details: string): CashDetail => ({ type, party: party.trim(), side, details: short(details), account, time: v.time });
  if (v.petty) return out("Petty cash", v.petty.person, "", join(v.petty.kind === "RECEIVED" ? "Petty cash given" : v.petty.kind === "RETURNED" ? "Petty cash returned" : "Petty cash", v.petty.description));
  if (v.doc) {
    const d = v.doc, many = d.refs.length > 1 ? "s" : "", cheque = d.cheque ? `Chq ${d.cheque}` : "", cash = v.own === "cash" ? "Cash " : "";
    const plain = (text: string) => (text ? text[0].toUpperCase() + text.slice(1) : text);
    switch (d.kind) {
      case "receipt": return out(d.cleared ? "Cheque cleared" : "Receipt", d.party, "customer", join(d.refs.length ? `Invoice${many} ${some(d.refs, 4)}` : "On account", cheque, d.notes));
      case "payment": return out(d.cleared ? "Cheque cleared" : "Payment", d.party, "supplier", join(d.refs.length ? `Bill${many} ${some(d.refs, 4)}` : "On account", cheque, d.notes));
      case "invoice": return out(plain(`${cash}sale`.toLowerCase()), d.party, "customer", join(`Invoice ${d.refs[0] || ""}`, d.notes));
      case "purchase": return out(plain(`${cash}purchase`.toLowerCase()), d.party, "supplier", join(`Bill ${d.refs[0] || ""}`, d.notes));
      case "credit": return out("Credit note", d.party, "customer", join(`Credit note ${d.refs[0] || ""}`, d.notes));
      default: return out("Debit note", d.party, "supplier", join(`Debit note ${d.refs[0] || ""}`, d.notes));
    }
  }
  const typed = unique([v.lineNarration, v.narration].filter((t) => !isFixedNarration(t))).filter((t, i, all) => !all.some((o, j) => j !== i && o.includes(t) && o.length > t.length)).join(" · ");
  if (v.employee !== undefined) return out(v.sourceType === "EmployeeAdvance" ? "Salary advance" : "Salary", v.employee, "employee", v.sourceType === "EmployeeAdvance" ? "Salary advance" : "Salary payment");
  if (/^Pos(Float|CashOut)$/.test(v.sourceType)) return out(v.sourceType === "PosFloat" ? "POS float" : "POS cash out", account, "", typed);
  if (/^TaxReturn/.test(v.sourceType)) return out("Tax", account, "", typed);
  if (/^opening/i.test(v.sourceType)) return out("Opening", "", "", typed || "Opening balance");
  const tagged = others.filter((o) => o.party);
  if (tagged.length) {
    const names = unique(tagged.map((o) => o.party));
    return out(v.dir === "in" ? "Receipt" : "Payment", some(names, 2), names.length === 1 ? tagged[0].side : "", typed);
  }
  if (others.length && others.every((o) => o.cash)) {
    const bank = others.every((o) => o.bank);
    return out(v.own === "cash" ? (bank ? (v.dir === "in" ? "From bank" : "To bank") : "Cash transfer") : bank ? "Bank transfer" : v.dir === "in" ? "From cash" : "To cash", account, "", typed);
  }
  const spent = others.filter((o) => !o.cash);
  if (spent.length && spent.every((o) => o.type === "EXPENSE")) {
    const lines = unique(spent.map((o) => o.narration)), payee = unique(lines.map((t) => /Paid to: ([^·]+)/.exec(t)?.[1] || ""));
    const rest = unique(lines.map((t) => t.split("·").map((p) => p.trim()).filter((p) => p && !/^Paid to: /.test(p)).join(" · ")));
    const words = rest.length ? some(rest, 3) : typed === "Expense entry" ? "" : typed;
    return payee.length ? out("Expense", some(payee, 2), "", words || account) : out("Expense", account, "", words);
  }
  return out("Journal", account, "", typed);
}

/** One readable line where a report has a single narration column. */
export const cashNarration = (d: CashDetail) => join(d.party || d.type, d.details);

export type PartyTotal = { party: string; vouchers: number; amount: number };
/** Money received from each customer and paid to each supplier, refunds taken off, largest first. */
export function partyTotals(lines: Array<{ debit: number; credit: number; detail?: CashDetail }>): { customers: PartyTotal[]; suppliers: PartyTotal[] } {
  const sum = (side: "customer" | "supplier") => {
    const map = new Map<string, PartyTotal>();
    for (const l of lines) {
      if (l.detail?.side !== side) continue;
      const party = l.detail.party || "(no name)", row = map.get(party) || { party, vouchers: 0, amount: 0 };
      row.vouchers += 1;
      row.amount = money(row.amount + (side === "customer" ? l.debit - l.credit : l.credit - l.debit));
      map.set(party, row);
    }
    return [...map.values()].sort((a, b) => b.amount - a.amount || a.party.localeCompare(b.party));
  };
  return { customers: sum("customer"), suppliers: sum("supplier") };
}
