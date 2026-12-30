/**
 * Fix 651 (General companies): the issue snapshot of an invoice / credit note, and the tax summary rows its print shows.
 * Other companies: nothing is written and no rows are made.
 */
import { money } from "@/lib/money";
import { allocateByWeights } from "@/lib/tax/gst-split";
import { activeRegime } from "@/lib/tax/meta";
import { parseGeneralTax } from "@/lib/tax/packs/gen/profile";
import { computeExtras, extrasFor, savedExtrasOf } from "@/lib/general-extras";
import { parseIssueSnapshot } from "@/lib/general-print-profile";
import { TAX_CATEGORY_LABEL, taxCodeOf } from "@/lib/tax-code";

type Sql = { query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]> };

async function hasColumn(sql: Sql, table: string): Promise<boolean> {
  const rows = await sql.query<{ n: number }>(
    "select count(*)::int as n from information_schema.columns where table_name = $1 and column_name = 'issue_snapshot'",
    [table],
  );
  return Number(rows[0]?.n || 0) > 0;
}

/** What the document is issued with now: print language, tax name, tax number label, title. */
export async function currentIssueSnapshot(sql: Sql): Promise<string> {
  const rows = await sql.query<Record<string, unknown>>(
    "select invoice_lang, invoice_title_en, general_tax, to_jsonb(s)->>'general_arabic' as arabic from settings s where id = 'company'",
  );
  const r = rows[0] || {};
  const setup = parseGeneralTax(r.general_tax);
  const lang = String(r.arabic) === "true" ? String(r.invoice_lang || "en") : "en";
  const title = String(r.invoice_title_en || "").trim();
  return JSON.stringify({ lang, taxName: setup.taxName, taxIdLabel: setup.taxIdLabel, ...(title ? { title } : {}) });
}

/**
 * Keeps the snapshot of a new General document (an edit keeps the first one: `keep` = the snapshot read before a credit note is
 * written again). Never changes a snapshot already there.
 */
export async function stampIssueSnapshot(sql: Sql, table: "invoices" | "credit_notes", id: string, keep?: unknown): Promise<void> {
  if (activeRegime() !== "GEN") return;
  if (!(await hasColumn(sql, table))) return;
  const value = typeof keep === "string" && keep ? keep : await currentIssueSnapshot(sql);
  await sql.query(`update ${table} set issue_snapshot = $1 where id = $2 and issue_snapshot is null`, [value, id]);
}

/** One rate of a printed document: its percent, what its lines weigh in the usual tax, and the name printed for customers. */
type RateGroup = { pct: number; weight: number; label: string };
export type GeneralDocTax = { ratePct: number; taxLines: { label: string; amount: number }[]; /** heading of the amount column when one percent does not fit all lines */ head?: string; /** one ordinary tax row: the sheet prints it itself (also in Arabic) */ plain?: boolean };

const pctWord = (n: number) => `${Math.round(n * 10000) / 10000}%`;

/**
 * Fix 954: the tax rows of a printed General document: one row per rate its lines use (split by part when the tax has parts), then each
 * extra tax. The rows always add up to the document's tax. (Fix 651 printed the document's own percent for every line.)
 */
export function generalTaxRows(input: { taxRaw: unknown; taxName?: string; vatAmount: number; groups: RateGroup[]; extras: { name: string; amount: number }[] }): GeneralDocTax {
  const setup = parseGeneralTax(input.taxRaw);
  const name = input.taxName || setup.taxName;
  const taxed = input.groups.filter((g) => g.pct > 0).sort((a, b) => b.pct - a.pct);
  const extraTotal = money(input.extras.reduce((a, x) => a + x.amount, 0));
  const main = money(input.vatAmount - extraTotal);
  if (!taxed.length) return { ratePct: 0, taxLines: [{ label: `${name}${Math.abs(main) > 0 ? "" : " 0%"}`, amount: main }], ...(Math.abs(main) > 0 ? {} : { plain: true }) };
  const amounts = allocateByWeights(main, taxed.map((g) => g.weight));
  const taxLines = taxed.flatMap((g, i) => {
    const label = `${name} ${pctWord(g.pct)}`;
    if (setup.parts.length < 2) return [{ label: g.label || label, amount: amounts[i] }];
    const shares = allocateByWeights(amounts[i], setup.parts.map((p) => p.sharePct));
    return setup.parts.map((p, k) => ({ label: `${label} (${p.name})`, amount: shares[k] ?? 0 }));
  });
  for (const x of input.extras) taxLines.push({ label: x.name, amount: x.amount });
  const plain = taxLines.length === 1 && !taxed[0].label;
  return { ratePct: taxed[0].pct, taxLines, ...(plain ? { plain } : {}), ...(input.extras.length ? { head: "Tax" } : taxed.length > 1 || input.groups.length > taxed.length ? { head: name } : {}) };
}

const HEADS: Record<string, { head: string; line: string; fk: string; link?: { head: string; column: string; line: string; fk: string } }> = {
  invoice: { head: "invoices", line: "invoice_items", fk: "invoice_id" },
  proforma: { head: "proformas", line: "proforma_items", fk: "proforma_id" },
  quotation: { head: "quotations", line: "quotation_items", fk: "quotation_id" },
  purchase: { head: "purchases", line: "purchase_items", fk: "purchase_id" },
  "purchase-order": { head: "purchase_orders", line: "purchase_order_items", fk: "po_id" },
  "credit-note": { head: "credit_notes", line: "credit_note_items", fk: "credit_note_id", link: { head: "invoices", column: "invoice_id", line: "invoice_items", fk: "invoice_id" } },
  "debit-note": { head: "debit_notes", line: "", fk: "", link: { head: "purchases", column: "purchase_id", line: "purchase_items", fk: "purchase_id" } },
};

type PrintedLine = { pct: number; amount: number; quantity: number; vat: number; label: string; none: boolean; reason: string };

async function printedLines(sql: Sql, line: string, fk: string, id: string, head: { rate: unknown; rateId: unknown }, viaInvoiceLine = false): Promise<PrintedLine[]> {
  const src = viaInvoiceLine ? "s" : "l";
  const rows = await sql.query<Record<string, unknown>>(
    `select l.amount, l.vat_amount, l.quantity, to_jsonb(${src})->>'tax_rate_value' as rate, to_jsonb(t) as code
       from ${line} l ${viaInvoiceLine ? "left join invoice_items s on s.id = l.invoice_item_id" : ""}
       left join tax_rates t on t.id = coalesce(nullif(to_jsonb(${src})->>'tax_rate_id', ''), $2)
      where l.${fk} = $1 order by l.sort_order, l.id`,
    [id, head.rateId ? String(head.rateId) : ""],
  );
  return rows.map((r) => {
    const amount = Number(r.amount) || 0;
    // a purchase order saves no percent: it is read from its line
    const pct = Number(r.rate ?? head.rate ?? (amount ? Math.round((Number(r.vat_amount) / amount) * 10000) / 100 : 0)) || 0;
    const code = r.code && typeof r.code === "object" ? taxCodeOf(r.code as Record<string, unknown>) : null;
    const none = pct === 0 && (code ? code.category === "exempt" || code.category === "out_of_scope" : false);
    return { pct, amount, quantity: Number(r.quantity) || 0, vat: Number(r.vat_amount) || 0, label: pct > 0 ? code?.label || "" : "", none, reason: pct === 0 && code?.exemptReason ? `${TAX_CATEGORY_LABEL[code.category]}: ${code.exemptReason}` : "" };
  });
}

function groupsOf(lines: PrintedLine[], withExtras: boolean): RateGroup[] {
  const out: RateGroup[] = [];
  for (const l of lines) {
    // with extra taxes the saved tax of a line holds them too, so the line weighs by its amount and percent
    const weight = withExtras ? (l.amount * l.pct) / 100 : l.vat;
    const g = out.find((x) => x.pct === l.pct && x.label === l.label);
    if (g) g.weight += weight; else out.push({ pct: l.pct, weight, label: l.label });
  }
  return out;
}

/** A note without lines: the lines of its document that carry the note's own percent (all goods of one rate), if any. */
function sameRate(lines: PrintedLine[], vat: number, net: number): PrintedLine[] | undefined {
  if (!(net > 0)) return undefined;
  for (const pct of new Set(lines.map((l) => l.pct))) {
    const list = lines.filter((l) => l.pct === pct);
    const amount = list.reduce((a, l) => a + l.amount, 0);
    if (amount > 0 && Math.abs(list.reduce((a, l) => a + l.vat, 0) / amount - vat / net) < 0.0005) return list;
  }
  return undefined;
}

/**
 * Fix 954: what a General document prints about its tax: each line with its own percent (and the reason when it has no tax), one row
 * per rate and per extra tax. Read from the saved document; other companies and other documents pass unchanged.
 */
export async function withGeneralTax<T extends object>(sql: Sql, kind: string, id: string, doc: T): Promise<T> {
  const cfg = HEADS[kind];
  if (!cfg || activeRegime() !== "GEN") return doc;
  const head = (await sql.query<{ h: Record<string, unknown>; g: unknown }>(`select to_jsonb(d) as h, (select general_tax from settings where id = 'company') as g from ${cfg.head} d where d.id = $1`, [id]))[0];
  if (!head) return doc;
  const h = head.h;
  const vatAmount = Number(h.vat_amount) || 0;
  const setup = parseGeneralTax(head.g);
  if (!setup.taxOn && !(Math.abs(vatAmount) > 0)) return doc;
  const taxName = parseIssueSnapshot(h.issue_snapshot)?.taxName;
  let own = cfg.line ? await printedLines(sql, cfg.line, cfg.fk, id, { rate: h.vat_rate_pct, rateId: h.tax_rate_id }, kind === "credit-note") : [];
  let extras = savedExtrasOf(h.gen_extra_tax).map((x) => ({ name: x.name, amount: x.amount }));
  let groups = groupsOf(own, extras.length > 0);
  if (kind === "purchase-order" && extrasFor(setup.extras, "purchases").length && vatAmount > 0) {
    // an order saves its tax in one figure: the rate of each line is the one that gives that figure with today's levies
    const rates = (await sql.query<Record<string, unknown>>("select * from tax_rates order by is_default desc, name")).map((r) => ({ pct: Number(r.rate) || 0, code: taxCodeOf(r).code }));
    const lineOf = (l: PrintedLine, r: { pct: number; code: string }) => ({ amount: l.amount, quantity: l.quantity, tax: money((l.amount * r.pct) / 100), ratePct: r.pct, code: r.code });
    const found = own.map((l) => rates.find((r) => Math.abs(lineOf(l, r).tax + computeExtras(setup.extras, "purchases", [lineOf(l, r)], 0).total - l.vat) < 0.011));
    const all = found.every((r) => r !== undefined);
    own = own.map((l, i) => ({ ...l, pct: all ? found[i]!.pct : 0, none: !all }));
    extras = all ? computeExtras(setup.extras, "purchases", own.map((l, i) => lineOf(l, found[i]!)), 0).taxes.map((x) => ({ name: x.name, amount: x.amount })) : [];
    groups = groupsOf(own, true);
  }
  // Fix 956: a note that kept what it took back of each levy prints those figures
  const noted = cfg.link && typeof h.gen_extra_tax === "string" ? (JSON.parse(h.gen_extra_tax) as Array<{ name: string; amount: number }>) : null;
  if (cfg.link) {
    const link = h[cfg.link.column] ? (await sql.query<{ h: Record<string, unknown> }>(`select to_jsonb(d) as h from ${cfg.link.head} d where d.id = $1`, [String(h[cfg.link.column])]))[0]?.h : undefined;
    if (link) {
      const linked = savedExtrasOf(link.gen_extra_tax);
      const lines = await printedLines(sql, cfg.link.line, cfg.link.fk, String(link.id), { rate: link.vat_rate_pct, rateId: link.tax_rate_id });
      const net = Number(h.amount) - vatAmount - (Number(h.round_off_amount) || 0);
      const used = own.length ? own : sameRate(lines, vatAmount, net);
      groups = groupsOf(used ?? lines, linked.length > 0);
      // the levies of a note: what is left after the usual tax of its own lines, else the same proportion as on its document
      const usual = own.length ? own.reduce((a, l) => a + money((l.amount * l.pct) / 100), 0) : used ? money((net * used[0].pct) / 100) : 0;
      const shares = used ? allocateByWeights(Math.max(0, money(vatAmount - usual)), linked.map((x) => x.amount)) : linked.map((x) => (Number(link.vat_amount) ? money((x.amount * vatAmount) / Number(link.vat_amount)) : 0));
      extras = (noted ?? linked.map((x, i) => ({ name: x.name, amount: shares[i] ?? 0 }))).map((x) => ({ name: String(x.name), amount: money(x.amount) })).filter((x) => x.amount > 0);
    } else {
      // no document behind the note: its own percent when it has one, else no percent is printed
      const net = Number(h.amount) - vatAmount - (Number(h.round_off_amount) || 0);
      const pct = net > 0 ? Math.round((vatAmount / net) * 10000) / 100 : 0;
      const known = await sql.query<{ rate: number }>("select rate::float8 as rate from tax_rates where abs(rate - $1) < 0.05 order by abs(rate - $1) limit 1", [pct]);
      own = [];
      groups = known[0] && Number(known[0].rate) > 0 ? [{ pct: Number(known[0].rate), weight: 1, label: "" }] : [];
    }
  }
  // Fix 956: the certificate of a tax-free customer prints once, under the last line
  const freeText = kind === "invoice" && typeof h.tax_free_note === "string" ? h.tax_free_note : "";
  const reasonOf = (i: number) => [own[i].reason, freeText && i === own.length - 1 ? freeText : ""].filter(Boolean).join(". ");
  const items = Array.isArray((doc as { items?: unknown }).items) ? (doc as unknown as { items: Record<string, unknown>[] }).items : null;
  return {
    ...doc,
    genTax: generalTaxRows({ taxRaw: head.g, taxName, vatAmount, groups, extras }),
    ...(items && own.length === items.length ? { items: items.map((it, i) => ({ ...it, vatRate: own[i].none ? null : own[i].pct, ...(reasonOf(i) ? { taxReason: reasonOf(i) } : {}) })) } : {}),
  };
}
