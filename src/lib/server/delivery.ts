import { recordCreator } from "@/lib/server/user-signature";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { sqlListOrder } from "@/lib/list-order";
import { foundInRow, listSearchSql, partyFoundSql } from "@/lib/list-search";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx, asDate, asNum, asStr } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { requireModule, writeAudit } from "@/lib/staff";
import { ensureItemUnitSchema } from "@/lib/item-catalog-seed";
import { copyPlace } from "@/lib/server/places";

export const listDeliveryNotes = createServerFn({ method: "GET", name: "delivery.listDeliveryNotes" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string }) => ({
    q: String(d?.q || ""),
    sortBy: String(d?.sortBy || ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "deliveryNotes", "view");
    const q = String(data.q || "").trim();
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "d.do_no", kind: "doc" },
      date: { sql: "d.do_date", kind: "date" },
      invoice: { sql: "i.invoice_no", kind: "doc" },
      customer: { sql: "c.name", kind: "text" },
      status: { sql: "d.status", kind: "status" },
    }, "d.do_date desc nulls last, d.id asc");
    const search = listSearchSql(q, {
      text: ["d.do_no", "d.status", "i.invoice_no", "to_jsonb(d)->>'notes'"], dates: ["d.do_date"], party: { kind: "customer", id: "d.customer_id" },
    });
    let rows: Record<string, unknown>[];
    try {
      rows = await sql.query<Record<string, unknown>>(
        `select d.*, c.name as customer_name, i.invoice_no${q ? `, ${partyFoundSql("c")}` : ""}
         from delivery_notes d
         join customers c on c.id = d.customer_id
         left join invoices i on i.id = d.invoice_id
         ${search.clause ? `where ${search.clause}` : ""}
         order by ${order} limit 200`,
        search.params,
      );
    } catch {
      rows = [];
    }
    return rows.map((r) => ({
      found: foundInRow(q, r, [["Notes", r.notes]]),
      id: asStr(r.id),
      doNo: asStr(r.do_no),
      doDate: asStr(r.do_date).slice(0, 10),
      invoiceNo: r.invoice_no ? asStr(r.invoice_no) : "",
      invoiceId: r.invoice_id ? asStr(r.invoice_id) : "",
      customerName: asStr(r.customer_name),
      customerId: asStr(r.customer_id),
      status: asStr(r.status),
    }));
  });

type InvoiceLine = { description: string; extraDesc: string; quantity: number; unitLabel: string | null; unitFactor: number | null; baseQty: number | null };

/** Fix 319: the lines a delivery note of this invoice must carry (same order). */
async function invoiceLines(sql: Awaited<ReturnType<typeof appSql>>, invoiceId: string): Promise<InvoiceLine[]> {
  await ensureItemUnitSchema(sql);
  const items = await sql.query<Record<string, unknown>>(
    "select description, extra_desc, quantity, unit_label, unit_factor, base_qty from invoice_items where invoice_id = $1 order by sort_order",
    [invoiceId],
  );
  return items.map((it) => ({
    description: asStr(it.description),
    extraDesc: it.extra_desc ? asStr(it.extra_desc) : "",
    quantity: asNum(it.quantity),
    unitLabel: it.unit_label ? asStr(it.unit_label) : null,
    unitFactor: it.unit_factor == null || it.unit_factor === "" ? null : asNum(it.unit_factor),
    baseQty: it.base_qty == null || it.base_qty === "" ? null : asNum(it.base_qty),
  }));
}

async function writeLines(sql: Awaited<ReturnType<typeof appSql>>, noteId: string, lines: InvoiceLine[]) {
  let n = 0;
  for (const it of lines) {
    await sql.query(
      `insert into delivery_note_items (id, delivery_note_id, description, quantity, sort_order, unit_label, unit_factor, base_qty, extra_desc)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [nid(), noteId, it.description, it.quantity, n, it.unitLabel, it.unitFactor, it.baseQty, it.extraDesc],
    );
    n += 1;
  }
}

/** Fix 319: a delivery note line set equals the invoice lines (description, quantity, unit) in order. */
type ComparedLine = Pick<InvoiceLine, "description" | "quantity" | "unitLabel"> & Partial<Pick<InvoiceLine, "extraDesc" | "unitFactor" | "baseQty">>;
export function sameDeliveryLines(note: ComparedLine[], invoice: ComparedLine[]) {
  if (note.length !== invoice.length) return false;
  return note.every((row, i) => {
    const inv = invoice[i];
    return row.description === inv.description
      && (row.extraDesc || "") === (inv.extraDesc || "")
      && Math.abs(Number(row.quantity) - Number(inv.quantity)) < 1e-9
      && (row.unitLabel || "") === (inv.unitLabel || "")
      && (row.unitFactor ?? null) === (inv.unitFactor ?? null)
      && (row.baseQty ?? null) === (inv.baseQty ?? null);
  });
}

/** Fix 319: a cancelled or void invoice gets no delivery note. */
export function deliveryRefusal(status: string) {
  const s = String(status || "").toUpperCase();
  if (s === "CANCELLED" || s === "VOID" || s === "REVERSED") return `This invoice is ${s.toLowerCase()}: no delivery note is made for it.`;
  return "";
}

export const ensureDeliveryNote = createServerFn({ method: "POST", name: "delivery.ensureDeliveryNote" })
  .middleware([authMiddleware])
  .validator((d: { invoiceId: string }) => ({ invoiceId: String(d?.invoiceId || "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "deliveryNotes", "add");
    return withTx(sql, async () => {
      const inv = await sql.query<Record<string, unknown>>(
        "select id, invoice_no, invoice_date, customer_id, place_of_supply_id, place_of_supply_name, coalesce(status, '') as status from invoices where id = $1",
        [data.invoiceId],
      );
      if (!inv[0]) throw new Error("Invoice not found");
      const refusal = deliveryRefusal(asStr(inv[0].status));
      if (refusal) throw new Error(refusal);
      const lines = await invoiceLines(sql, data.invoiceId);
      const header = { customerId: asStr(inv[0].customer_id), date: asDate(inv[0].invoice_date), placeId: asStr(inv[0].place_of_supply_id), placeName: asStr(inv[0].place_of_supply_name) };
      const existing = await sql.query<Record<string, unknown>>(
        "select id, do_no, do_date, customer_id, place_of_supply_id, place_of_supply_name from delivery_notes where invoice_id = $1 order by created_at nulls last, id limit 1",
        [data.invoiceId],
      );
      if (existing[0]) {
        const noteId = asStr(existing[0].id);
        const rows = await sql.query<Record<string, unknown>>(
          "select description, extra_desc, quantity, unit_label, unit_factor, base_qty from delivery_note_items where delivery_note_id = $1 order by sort_order",
          [noteId],
        );
        const current = rows.map((r) => ({ description: asStr(r.description), extraDesc: asStr(r.extra_desc), quantity: asNum(r.quantity), unitLabel: r.unit_label ? asStr(r.unit_label) : null, unitFactor: r.unit_factor == null ? null : asNum(r.unit_factor), baseQty: r.base_qty == null ? null : asNum(r.base_qty) }));
        const oldHeader = { customerId: asStr(existing[0].customer_id), date: asDate(existing[0].do_date), placeId: asStr(existing[0].place_of_supply_id), placeName: asStr(existing[0].place_of_supply_name) };
        const headerChanged = Object.keys(header).some((key) => header[key as keyof typeof header] !== oldHeader[key as keyof typeof oldHeader]);
        const linesChanged = !sameDeliveryLines(current, lines);
        if (!headerChanged && !linesChanged) return { id: noteId, doNo: asStr(existing[0].do_no), created: false, refreshed: false };
        // The note follows the invoice's header and lines on this explicit refresh (no stock, no journal).
        if (headerChanged) await sql.query(
          "update delivery_notes set customer_id=$1, do_date=$2, place_of_supply_id=$3, place_of_supply_name=$4 where id=$5",
          [header.customerId, header.date, header.placeId || null, header.placeName || null, noteId],
        );
        if (linesChanged) {
          await sql.query("delete from delivery_note_items where delivery_note_id = $1", [noteId]);
          await writeLines(sql, noteId, lines);
        }
        await writeAudit(sql, staff, {
          action: "UPDATE_DELIVERY_NOTE",
          entityType: "DeliveryNote",
          entityId: noteId,
          entityNo: asStr(existing[0].do_no),
          oldData: oldHeader,
          newData: header,
          notes: `${headerChanged ? "Header" : ""}${headerChanged && linesChanged ? " and lines" : linesChanged ? "Lines" : ""} taken again from invoice ${asStr(inv[0].invoice_no)}`,
        });
        return { id: noteId, doNo: asStr(existing[0].do_no), created: false, refreshed: true };
      }
      const invoiceNo = asStr(inv[0].invoice_no);
      const doNo = `DO-${invoiceNo.trim()}`;
      const dup = await sql.query<{ id: string }>("select id from delivery_notes where do_no = $1", [doNo]);
      const id = nid();
      const finalNo = dup[0] ? `${doNo}-${id.slice(0, 4)}` : doNo;
      await sql.query(
        `insert into delivery_notes (id, do_no, do_date, customer_id, invoice_id, status)
         values ($1,$2,$3,$4,$5,'DELIVERED')`,
        [id, finalNo, header.date, header.customerId, data.invoiceId],
      );
      await recordCreator(sql, "delivery-note", id, staff);
      await copyPlace(sql, "invoices", data.invoiceId, "delivery_notes", id);
      await writeLines(sql, id, lines);
      await writeAudit(sql, staff, { action: "ADD_DELIVERY_NOTE", entityType: "DeliveryNote", entityId: id, entityNo: finalNo });
      return { id, doNo: finalNo, created: true, refreshed: false };
    });
  });
