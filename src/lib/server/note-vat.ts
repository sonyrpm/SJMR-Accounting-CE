import { savedExtrasOf } from "@/lib/general-extras";
import type { Sql } from "@/lib/db";
import { asNum, asStr } from "@/lib/app-db";
import { money, moneyHalfUnit } from "@/lib/money";
import { LIVE_VOUCHER_SQL } from "@/lib/journal";
import { activeRegime } from "@/lib/tax/meta";
import { inclRateOf, inclusiveLineNets, type CreditedReturn } from "@/lib/incl-vat-split";
import { ensureTaxRates } from "@/lib/tax-schema";
import { expectedNoteVat, noteDocPercent, settleNoteVat, type NoteLinkedDoc } from "@/lib/note-vat";
import { noteTaxPlan, usesComponentTax } from "@/lib/gst-context";

type Side = "sale" | "purchase";

const SOURCES = {
  sale: { head: "invoices", items: "invoice_items", fk: "invoice_id", note: "credit_notes", link: "invoice_id", noun: "credit note" },
  purchase: { head: "purchases", items: "purchase_items", fk: "purchase_id", note: "debit_notes", link: "purchase_id", noun: "debit note" },
} as const;

/** Saved item returns for a linked invoice, excluding the note being edited. */
export async function creditedInvoiceLines(sql: Sql, invoiceId: string, editId: string): Promise<Map<string, CreditedReturn>> {
  const rows = await sql.query<Record<string, unknown>>(
    `select cni.invoice_item_id, sum(cni.quantity) as quantity, sum(cni.amount) as net, sum(cni.vat_amount) as vat
       from credit_note_items cni join credit_notes cn on cn.id = cni.credit_note_id
       where cn.invoice_id = $1 and cn.id <> $2 and cni.invoice_item_id is not null group by cni.invoice_item_id`,
    [invoiceId, editId],
  );
  return new Map(rows.map((row) => [asStr(row.invoice_item_id), {
    quantity: asNum(row.quantity), net: money(row.net), vat: money(row.vat),
  }]));
}

/**
 * Server VAT of a credit note (sale) or debit note (purchase).
 * An already saved note that is saved again with the same amount and link keeps its stored VAT
 * (opening or editing a reason is not a recalculation).
 */
export async function resolveNoteVat(
  sql: Sql,
  input: {
    side: Side;
    editId: string;
    linkedId: string | null;
    amount: number;
    browserVat: unknown;
    preserveStored?: boolean;
    returned?: { itemId: string; quantity: number; invoiceItemId?: string }[];
    /** India GST: where the note's place of supply / supplier state come from when no document is linked. */
    gst?: { placeId?: string; supplierId?: string };
  },
): Promise<number> {
  const src = SOURCES[input.side];
  const amount = money(input.amount);
  if (input.editId && input.preserveStored !== false) {
    const old = await sql.query<Record<string, unknown>>(
      `select amount, vat_amount, ${src.link} as linked from ${src.note} where id = $1`,
      [input.editId],
    ).catch(() => []);
    if (old[0]) {
      const sameLink = (old[0].linked ? asStr(old[0].linked) : "") === (input.linkedId || "");
      const sentSame = input.browserVat != null && Math.abs(money(input.browserVat) - money(asNum(old[0].vat_amount))) < 0.001;
      if (sameLink && sentSame && Math.abs(money(asNum(old[0].amount)) - amount) < 0.001) return money(asNum(old[0].vat_amount));
    }
  }
  if (input.gst && usesComponentTax()) {
    // India GST (Fix 89): the tax is worked out by rate group from the linked document's stored line tax, never from one header rate.
    // The server figure is the one stored; the screen figure (one rate) is not compared.
    if (input.linkedId) {
      const head = await sql.query<Record<string, unknown>>(`select vat_kind from ${src.head} where id = $1`, [input.linkedId]).catch(() => []);
      const kind = asStr(head[0]?.vat_kind || "STANDARD").toUpperCase();
      if (kind === "ZERO" || kind === "EXEMPT" || kind === "REVERSE") return 0;
    }
    const plan = await noteTaxPlan(sql, { side: input.side, linkedId: input.linkedId, amount, returned: input.returned, placeId: input.gst.placeId, supplierId: input.gst.supplierId });
    return plan?.vat ?? 0;
  }
  await ensureTaxRates(sql);
  let linked: NoteLinkedDoc | null = null;
  if (input.linkedId) {
    const head = await sql.query<Record<string, unknown>>(`select vat_kind, vat_rate_pct, to_jsonb(h) -> 'discount' as discount, to_jsonb(h) -> 'vat_amount' as vat_amount, to_jsonb(h) -> 'subtotal' as subtotal from ${src.head} h where id = $1`, [input.linkedId]).catch(() => []);
    if (head[0]) {
      linked = {
        vatKind: asStr(head[0].vat_kind || "STANDARD"),
        vatRatePct: head[0].vat_rate_pct == null || head[0].vat_rate_pct === "" ? null : asNum(head[0].vat_rate_pct),
      };
      // Fix 647 / 956: a General document with extra taxes or several rates: a note on its amount takes back its share of all its tax
      if (activeRegime() === "GEN") linked.vatRatePct = noteDocPercent({ ...linked, net: money(asNum(head[0].subtotal) - asNum(head[0].discount)), vat: asNum(head[0].vat_amount) });
      if (input.returned?.length) {
        const lines = await sql.query<Record<string, unknown>>(
          `select id, item_id, quantity, amount, vat_amount, to_jsonb(x) -> 'unit_price_incl' as unit_price_incl from ${src.items} x where ${src.fk} = $1 order by sort_order, id`,
          [input.linkedId],
        ).catch(() => []);
        // Fix 487: a sale invoice with VAT-inclusive lines - each line's net after its exact discount share (credit-note-entry.ts)
        const inclusiveDoc = input.side === "sale" && lines.some((l) => inclRateOf(l.unit_price_incl) !== null);
        const nets = inclusiveDoc ? inclusiveLineNets(lines.map((l) => asNum(l.amount)), asNum(head[0].discount)) : null;
        const credited = inclusiveDoc ? await creditedInvoiceLines(sql, input.linkedId, input.editId) : null;
        linked.lines = lines.map((l, i) => ({
          invoiceItemId: asStr(l.id), itemId: asStr(l.item_id), quantity: asNum(l.quantity), amount: asNum(l.amount), vatAmount: asNum(l.vat_amount),
          ...(nets && inclRateOf(l.unit_price_incl) !== null ? { inclusive: true, net: nets[i], credited: credited?.get(asStr(l.id)) } : {}),
        }));
      }
    }
  }
  let defaultPct: number | null = null;
  if (!linked) {
    const rows = await sql.query<{ rate: number }>(
      "select rate from tax_rates where coalesce(is_active, true) = true order by is_default desc, name limit 1",
    ).catch(() => []);
    defaultPct = rows[0] ? asNum(rows[0].rate) : null;
  }
  const expected = expectedNoteVat({ amount, linked, defaultPct, returned: input.returned });
  return settleNoteVat({ amount, browserVat: input.browserVat, expected, noun: src.noun }).vat;
}

/**
 * Fix 956 (General): what a note of known lines takes back of each extra tax of its document, from the amounts kept per line. undefined
 * = not known (older document, an amount typed by hand, lines that do not match): the journal then shares the tax in proportion.
 * `pct` = the recovered part of a bill of which only a part was claimed back.
 */
export async function noteExtraShare(
  sql: Sql,
  input: { side: Side; linkedId: string | null; vat: number; returned: { itemId: string; quantity: number; invoiceItemId?: string }[]; pct?: number | null },
): Promise<Array<{ code: string; amount: number }> | undefined> {
  if (activeRegime() !== "GEN" || !input.linkedId || !input.returned.length) return undefined;
  const src = SOURCES[input.side];
  const head = (await sql.query<{ g: string | null }>(`select to_jsonb(h) ->> 'gen_extra_tax' as g from ${src.head} h where id = $1`, [input.linkedId]))[0];
  const extras = savedExtrasOf(head?.g);
  const lines = await sql.query<{ id: string; item_id: string | null; quantity: number; vat_amount: number }>(`select id, item_id, quantity, vat_amount from ${src.items} where ${src.fk} = $1 order by sort_order, id`, [input.linkedId]);
  if (!extras.length || extras.some((x) => x.lines?.length !== lines.length)) return undefined;
  const taken = lines.map(() => 0);
  for (const row of input.returned) {
    let need = row.quantity;
    lines.forEach((line, i) => {
      if (need <= 1e-9 || (row.invoiceItemId ? asStr(line.id) !== row.invoiceItemId : asStr(line.item_id) !== row.itemId)) return;
      const take = Math.min(need, asNum(line.quantity) - taken[i]);
      if (take > 0) { taken[i] += take; need -= take; }
    });
    if (need > 1e-9) return undefined;
  }
  const part = (amount: number, i: number) => (taken[i] > 0 ? money((amount * taken[i]) / asNum(lines[i].quantity)) : 0);
  const vat = lines.reduce((a, l, i) => a + part(asNum(l.vat_amount), i), 0);
  if (Math.abs(vat - input.vat) > moneyHalfUnit() * 2 * (taken.filter((t) => t > 0).length + 1)) return undefined;
  const side = input.side === "sale" ? "output" : "input";
  return extras.map((x) => {
    const amount = money(x.lines!.reduce((a, v, i) => a + part(v, i), 0));
    return { code: x[side], amount: input.pct == null ? amount : money((amount * input.pct) / 100) };
  });
}

/**
 * Fix 956: keeps on a note what its journal took back of each extra tax, so its print shows the posted figures. Notes of a bill whose
 * tax was not claimed back in full post only a part and keep nothing here.
 */
export async function stampNoteExtras(sql: Sql, side: Side, noteId: string, linkedId: string | null): Promise<void> {
  if (activeRegime() !== "GEN") return;
  const src = SOURCES[side];
  const linked = linkedId ? savedExtrasOf((await sql.query<{ g: string | null }>(`select to_jsonb(h) ->> 'gen_extra_tax' as g from ${src.head} h where id = $1`, [linkedId]))[0]?.g) : [];
  const io = side === "sale" ? "output" : "input";
  const posted = linked.length
    ? await sql.query<{ code: string; n: number }>(
      `select a.code, sum(l.debit + l.credit)::float8 as n from voucher_lines l join vouchers v on v.id = l.voucher_id join accounts a on a.id = l.account_id
        where v.source_type = $1 and v.source_id = $2 and ${LIVE_VOUCHER_SQL} and a.code = any($3::text[]) group by a.code`,
      [side === "sale" ? "CreditNote" : "DebitNote", noteId, linked.map((x) => x[io])])
    : [];
  const rows = linked.map((x) => ({ name: x.name, output: x.output, input: x.input, base: 0, amount: money(asNum(posted.find((p) => p.code === x[io])?.n)) }));
  await sql.query(`update ${src.note} set gen_extra_tax = $1 where id = $2`, [linked.length ? JSON.stringify(rows) : null, noteId]);
}

export function returnedLines(items: unknown): { itemId: string; quantity: number; invoiceItemId?: string }[] {
  if (!Array.isArray(items)) return [];
  return (items as Array<{ itemId?: unknown; quantity?: unknown } | null>)
    .map((row) => ({ itemId: String(row?.itemId || ""), quantity: Number(row?.quantity) || 0 }))
    .filter((row) => row.itemId && row.quantity > 0);
}
