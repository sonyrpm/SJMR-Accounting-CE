import { genExtrasOf, stampGenExtras } from "./line-taxes";
import { savedExtrasOf } from "@/lib/general-extras";
import { partyAddress, partyPhones } from "@/lib/party-contact";
import { recordCreator } from "@/lib/server/user-signature";
import { quotationReference } from "@/lib/quotation-reference";
import { quotationReferenceOn } from "@/lib/server/quotation-reference-setting";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { sqlListOrder } from "@/lib/list-order";
import { foundInRow, listSearchSql, partyFoundSql } from "@/lib/list-search";
import { applyLineTaxes, resolveDocumentVat, stampItemTax, stampVatRate } from "./tax-rates";
import { stampDiscountIncl, stampInclRate } from "./line-taxes";
import { inclRateOf } from "@/lib/incl-vat-split";
import { saleTaxOpts } from "@/lib/gst-context";
import { copyPlace, stampPlace } from "./places";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx, asNum, asStr } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { money } from "@/lib/money";
import { localTodayISO } from "@/lib/utils";
import { requireModule, writeAudit } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import { lineRows, insertRetryingDocNo } from "./helpers";
import { stampDocUnit } from "@/lib/server/item-catalog";
import { assertResolved, resolveDocumentLines, writeLineUnit } from "@/lib/server/item-units";
import { quotationFromRow, validateQuotationDetails, QUOTATION_TEXT_FIELDS, hasQuotationControl } from "@/lib/quotation";
import { standardTaxRatePct } from "@/lib/tax/accounts";

export const listQuotations = createServerFn({ method: "GET", name: "quotes.listQuotations" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string }) => ({
    q: String(d?.q || ""),
    sortBy: String(d?.sortBy || ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "quotations", "view");
    const q = String(data.q || "").trim();
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "q.quotation_no", kind: "doc" },
      date: { sql: "q.quotation_date", kind: "date" },
      customer: { sql: "c.name", kind: "text" },
      total: { sql: "q.total_amount", kind: "number" },
      status: { sql: "q.status", kind: "status" },
    }, "q.quotation_date desc nulls last, q.id asc");
    const search = listSearchSql(q, {
      text: ["q.quotation_no", "q.status", "to_jsonb(q)->>'notes'"], dates: ["q.quotation_date"], amounts: ["q.total_amount"], party: { kind: "customer", id: "q.customer_id" },
    });
    let rows: Record<string, unknown>[];
    try {
      rows = await sql.query<Record<string, unknown>>(
        `select q.*, c.name as customer_name${q ? `, ${partyFoundSql("c")}` : ""} from quotations q left join customers c on c.id = q.customer_id
         ${search.clause ? `where ${search.clause}` : ""} order by ${order} limit 200`, search.params,
      );
    } catch {
      rows = [];
    }
    return rows.map((r) => ({
      found: foundInRow(q, r, [["Notes", r.notes]]),
      id: asStr(r.id),
      quotationNo: asStr(r.quotation_no),
      quotationDate: asStr(r.quotation_date).slice(0, 10),
      customerId: asStr(r.customer_id),
      customerName: asStr(r.customer_name),
      totalAmount: asNum(r.total_amount),
      status: asStr(r.status),
      convertedToProformaId: r.converted_to_proforma_id ? asStr(r.converted_to_proforma_id) : null,
      convertedToInvoiceId: r.converted_to_invoice_id ? asStr(r.converted_to_invoice_id) : null,
    }));
  });

export const listOpenQuotations = createServerFn({ method: "GET", name: "quotes.listOpenQuotations" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "quotations", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select q.id, q.quotation_no, c.name as customer_name from quotations q
       join customers c on c.id = q.customer_id
       where q.status <> 'CONVERTED' and q.status <> 'CANCELLED' and q.tax_pending is null
       order by q.quotation_date desc limit 200`,
    );
    return rows.map((r) => ({ id: asStr(r.id), quotationNo: asStr(r.quotation_no), customerName: asStr(r.customer_name) }));
  });

export const getQuotation = createServerFn({ method: "GET", name: "quotes.getQuotation" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "quotations", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select q.*, c.customer_code, c.name as customer_name, c.phone1, c.phone2, c.trn, c.address, to_jsonb(c)->>'city' as party_city
       from quotations q left join customers c on c.id = q.customer_id where q.id = $1`,
      [data.id],
    );
    if (!rows[0]) throw new Error("Quotation not found");
    const items = await sql.query<Record<string, unknown>>(
      `select qi.*, it.code as item_code, coalesce(nullif(qi.unit_label, ''), it.unit) as item_unit
       from quotation_items qi left join items it on it.id = qi.item_id
       where qi.quotation_id = $1 order by qi.sort_order`,
      [data.id],
    );
    const r = rows[0];
    return {
      id: asStr(r.id),
      quotationNo: asStr(r.quotation_no),
      quotationDate: asStr(r.quotation_date).slice(0, 10),
      quotation: quotationFromRow(r),
      validUntil: r.valid_until ? asStr(r.valid_until).slice(0, 10) : "",
      customerId: asStr(r.customer_id),
      customerCode: asStr(r.customer_code),
      customerName: asStr(r.customer_name),
      customerPhone: partyPhones(r),
      customerTrn: r.trn ? asStr(r.trn) : "",
      customerAddress: partyAddress(r.address, r.party_city),
      terms: asStr(r.terms),
      salesPerson: r.sales_person ? asStr(r.sales_person) : "",
      subtotal: asNum(r.subtotal),
      discount: asNum(r.discount),
      discountIncl: inclRateOf(r.discount_incl), // Fix 487
      vatAmount: asNum(r.vat_amount),
      totalAmount: asNum(r.total_amount),
      status: asStr(r.status),
      notes: r.notes ? asStr(r.notes) : "",
      vatRatePct: r.vat_rate_pct == null || r.vat_rate_pct === "" ? null : asNum(r.vat_rate_pct),
      taxRateId: r.tax_rate_id ? asStr(r.tax_rate_id) : "",
      placeOfSupplyId: r.place_of_supply_id ? asStr(r.place_of_supply_id) : "",
      placeOfSupplyName: r.place_of_supply_name ? asStr(r.place_of_supply_name) : "",
      convertedToProformaId: r.converted_to_proforma_id ? asStr(r.converted_to_proforma_id) : null,
      convertedToInvoiceId: r.converted_to_invoice_id ? asStr(r.converted_to_invoice_id) : null,
      items: items.map((it, idx) => ({
        id: asStr(it.id),
        itemId: it.item_id ? asStr(it.item_id) : null,
        description: asStr(it.description),
        extraDesc: it.extra_desc ? asStr(it.extra_desc) : "",
        quantity: asNum(it.quantity),
        unitPrice: asNum(it.unit_price),
        unitPriceIncl: inclRateOf(it.unit_price_incl), // Fix 487
        amount: asNum(it.amount),
        vatAmount: asNum(it.vat_amount),
        taxRateId: it.tax_rate_id ? asStr(it.tax_rate_id) : "",
        code: it.item_code ? asStr(it.item_code) : "",
        unit: it.item_unit ? asStr(it.item_unit) : "",
        unitFactor: it.unit_factor == null || it.unit_factor === "" ? null : asNum(it.unit_factor),
        sort: idx,
      })),
    };
  });

export const saveQuotation = createServerFn({ method: "POST", name: "quotes.saveQuotation" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "quotations", editId ? "edit" : "add");
    const customerId = String(data.customerId || "");
    const details = data.quotation == null ? null : validateQuotationDetails(data.quotation, { draft: true });
    const rawItems: Array<Record<string, unknown>> = (Array.isArray(data.items) ? data.items as Array<Record<string, unknown>> : []).map(line => ({ ...line, quantity: line.quantity === "" || line.quantity == null ? 1 : line.quantity, unitPrice: line.unitPrice === "" || line.unitPrice == null ? 0 : line.unitPrice }));
    if (rawItems.length > 1000 || JSON.stringify(rawItems).length > 2_000_000) throw new Error("Quotation exceeds the document size limit");
    const sourceLines = rawItems.filter((it) => String(it.description || "").trim());
    for (const line of sourceLines) {
      for (const key of ["description", "extraDesc"]) {
        const value = String(line[key] ?? "");
        if (value.length > (key === "description" ? 20000 : 30000) || hasQuotationControl(value)) throw new Error("Quotation line text is too long or contains unsupported control characters");
      }
      if (![Number(line.quantity), Number(line.unitPrice)].every(Number.isFinite)) throw new Error("Enter valid quotation quantities and rates");
      // Fix 344: a quantity of 0 is refused (it used to be saved as 1) and absurd amounts are refused
      if (!(Number(line.quantity) > 0) || Number(line.quantity) > 1_000_000_000 || Math.abs(Number(line.unitPrice)) > 1_000_000_000_000)
        throw new Error("Quantity must be more than 0 and amounts must be realistic");
    }
    const items = lineRows(rawItems as never[]);
    if (details && details.layoutMode !== "standard") items.forEach((line, index) => {
      line.extraDesc = String(sourceLines[index].extraDesc ?? "").replace(/\r\n?/g, "\n") || null;
    });
    const terms = details && details.layoutMode !== "standard" ? String(data.terms ?? "") : String(data.terms || "AS AGREED");
    if (!items.length) throw new Error("Please add at least one item");
    const typedDiscount = money(data.discount);
    const chosen = await resolveDocumentVat(sql, "quotations", editId, String(data.taxRateId || ""), String(data.vatKind || ""));
    const priced = await applyLineTaxes(sql, items, chosen, typedDiscount, "sale", { ...await saleTaxOpts(sql, "quotations", editId, data, customerId, String(data.quotationDate || localTodayISO())), allowIncomplete: true, saved: { table: "quotations", id: editId }, discountIncl: data.discountIncl });
    // Fix 487: VAT-inclusive lines are priced from the agreed gross, so the net amounts are known only after applyLineTaxes
    const subtotal = money(items.reduce((s, i) => s + i.amount, 0));
    const discount = priced.inclusive ? priced.netDiscount : typedDiscount;
    const vatAmount = priced.vatAmount;
    const totalAmount = priced.totalAmount;
    const date = String(data.quotationDate || localTodayISO());
    return withTx(sql, async () => {
      let id = editId;
      let quotationNo = String(data.quotationNo || "");
      let savedUnits: Array<{ id: string; unit: string; factor: number | null }> = [];
      if (editId) {
        try {
          const rows = await sql.query<Record<string, unknown>>(
            "select id, unit_label, unit_factor from quotation_items where quotation_id = $1",
            [editId],
          );
          savedUnits = rows.map((row) => ({
            id: asStr(row.id),
            unit: row.unit_label ? asStr(row.unit_label) : "",
            factor: row.unit_factor == null || row.unit_factor === "" ? null : asNum(row.unit_factor),
          }));
        } catch {
          savedUnits = [];
        }
      }
      const snaps = assertResolved(await resolveDocumentLines(
        sql,
        items.map((it) => ({ id: it.id, itemId: it.itemId, quantity: it.quantity, unitCode: it.unitCode })),
        savedUnits,
      ));
      if (!id) {
        id = nid();
        const insert = async (docNo:string) => {
          quotationNo=docNo;
          await sql.query(`insert into quotations (id, quotation_no, quotation_date, valid_until, customer_id, terms, sales_person, subtotal, discount, vat_amount, total_amount, status, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'DRAFT',$12,$13)`, [id,docNo,date,data.validUntil||null,customerId||null,terms,data.salesPerson||null,subtotal,discount,vatAmount,totalAmount,data.notes||null,staff.name]);
        };
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_quotation_no",
            prefixField: "quotation_prefix",
            defaultPrefix: "QT-",
            preferredNo: quotationNo,
            label: "Quotation",
            docDate: date,
          },
          async (docNo) => {
            quotationNo = docNo;
            await sql.query(
              `insert into quotations (id, quotation_no, quotation_date, valid_until, customer_id, terms, sales_person, subtotal, discount, vat_amount, total_amount, status, notes, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'DRAFT',$12,$13)`,
              [id, docNo, date, data.validUntil || null, customerId || null, terms, data.salesPerson || null, subtotal, discount, vatAmount, totalAmount, data.notes || null, staff.name],
            );
            await recordCreator(sql, "quotation", id, staff);
          },
        );
        quotationNo = assigned.no;
      } else {
        const existing = await sql.query<{ quotation_no: string; status: string }>(
          "select quotation_no, status from quotations where id = $1",
          [id],
        );
        if (!existing[0]) throw new Error("Quotation not found");
        if (asStr(existing[0].status) === "CONVERTED") throw new Error("Converted quotation cannot be edited");
        quotationNo = existing[0].quotation_no;
        await sql.query("delete from quotation_items where quotation_id = $1", [id]);
        await sql.query(
          `update quotations set quotation_date=$1, customer_id=$2, terms=$3, sales_person=$4, subtotal=$5, discount=$6, vat_amount=$7, total_amount=$8, notes=$9, valid_until=$11, updated_at=now() where id=$10`,
          [date, customerId || null, terms, data.salesPerson || null, subtotal, discount, vatAmount, totalAmount, data.notes || null, id, data.validUntil || null],
        );
      }
      await sql.query("update quotations set tax_pending=$1 where id=$2", [("pending" in priced ? priced.pending : "") || null, id]);
      if (details) {
        const entries = Object.entries(QUOTATION_TEXT_FIELDS);
        await sql.query(
          `update quotations set layout_mode=$1, pdf_letterhead=$2, ${entries.map(([, column], index) => `${column}=$${index + 3}`).join(", ")} where id=$${entries.length + 3}`,
          [details.layoutMode, details.pdfLetterhead, ...entries.map(([key]) => details[key as keyof typeof QUOTATION_TEXT_FIELDS]), id],
        );
      }
      if (details) await sql.query("update quotations set pdf_options=$1::jsonb where id=$2", [JSON.stringify(details.pdfOptions), id]);
      const taxRows = priced.components?.length
        ? priced.components.map((part) => ({ label: part.component, amount: part.amount }))
        : Array.from(items.reduce((rows, line) => {
            const label = line.taxName || (line.taxPercent ? `Tax ${line.taxPercent}%` : "Tax");
            rows.set(label, money((rows.get(label) || 0) + line.vatAmount));
            return rows;
          }, new Map<string, number>()), ([label, amount]) => ({ label, amount }));
      await sql.query("update quotations set tax_summary=$1::jsonb where id=$2", [JSON.stringify(taxRows), id]);
      for (const [index, it] of items.entries()) {
        const lineId = nid();
        await sql.query(
          `insert into quotation_items (id, quotation_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [lineId, id, it.itemId, it.description, it.extraDesc, it.quantity, it.unitPrice, it.amount, it.vatAmount, it.sort],
        );
        await stampDocUnit(sql, "quotation_items", lineId, it.itemId);
        await writeLineUnit(sql, "quotation_items", lineId, snaps[index]);
        await stampItemTax(sql, "quotation_items", lineId, it);
        await stampInclRate(sql, "quotation_items", lineId, it.unitPriceIncl);
      }
      await stampDiscountIncl(sql, "quotations", id, priced.discountIncl, priced.inclSchema); // Fix 487
      await writeAudit(sql, staff, { action: editId ? "EDIT_QUOTATION" : "ADD_QUOTATION", entityType: "Quotation", entityId: id, entityNo: quotationNo });
      await stampVatRate(sql, "quotations", id, chosen.percent, chosen.taxRateId);
      await stampGenExtras(sql, "quotations", id, genExtrasOf(priced)); // Fix 647
      if ("placeOfSupplyId" in data) await stampPlace(sql, "quotations", id, String(data.placeOfSupplyId || ""));
      return { id, quotationNo, quotationDate: date, taxPending: ("pending" in priced ? priced.pending : "") || "", normalizedItems: items.map(({quantity, unitPrice, amount, vatAmount, unitPriceIncl}) => ({quantity,unitPrice,amount,vatAmount,unitPriceIncl})) };
    });
  });

export const listOpenProformas = createServerFn({ method: "GET", name: "quotes.listOpenProformas" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "proformas", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select p.id, p.proforma_no, c.name as customer_name from proformas p
       join customers c on c.id = p.customer_id
       where p.status <> 'CONVERTED' and p.status <> 'CANCELLED'
       order by p.proforma_date desc limit 200`,
    );
    return rows.map((r) => ({ id: asStr(r.id), proformaNo: asStr(r.proforma_no), customerName: asStr(r.customer_name) }));
  });

export const convertQuotation = createServerFn({ method: "POST", name: "quotes.convertQuotation" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "proformas", "add");
    return withTx(sql, async () => {
      const q = await sql.query<Record<string, unknown>>("select * from quotations where id = $1", [data.id]);
      if (!q[0]) throw new Error("Quotation not found");
      if (!q[0].customer_id || q[0].tax_pending) throw new Error("Complete the customer and tax details before converting this quotation");
      if (asStr(q[0].status) === "CONVERTED") throw new Error("This quotation is already converted");
      const items = await sql.query<Record<string, unknown>>(
        "select * from quotation_items where quotation_id = $1 order by sort_order",
        [data.id],
      );
      const id = nid();
      const date = localTodayISO();
      let proformaNo: string;
      const assigned = await insertRetryingDocNo(
        sql,
        {
          nextField: "next_proforma_no",
          prefixField: "proforma_prefix",
          defaultPrefix: "PF-",
          label: "Proforma",
          docDate: date,
        },
        async (docNo) => {
          proformaNo = docNo;
          await sql.query(
            `insert into proformas (id, proforma_no, proforma_date, customer_id, terms, sales_person, subtotal, discount, vat_amount, total_amount, paid_amount, balance, status, notes, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,$10,'ISSUED',$11,$12)`,
            [
              id,
              docNo,
              date,
              q[0].customer_id,
              q[0].terms,
              q[0].sales_person,
              q[0].subtotal,
              q[0].discount,
              q[0].vat_amount,
              q[0].total_amount,
              q[0].notes,
              staff.name,
            ],
          );
          await recordCreator(sql, "proforma", id, staff);
        },
      );
      proformaNo = assigned.no;
      await stampVatRate(sql, "proformas", id, q[0].vat_rate_pct == null || q[0].vat_rate_pct === "" ? standardTaxRatePct() : asNum(q[0].vat_rate_pct), q[0].tax_rate_id ? asStr(q[0].tax_rate_id) : null);
      await copyPlace(sql, "quotations", data.id, "proformas", id);
      await stampGenExtras(sql, "proformas", id, savedExtrasOf(q[0].gen_extra_tax)); // Fix 647: the quotation's extra taxes
      try {
        await sql.query("update proformas set quotation_id = $1 where id = $2", [data.id, id]);
      } catch {
        /* older books without column */
      }
      const copied = assertResolved(await resolveDocumentLines(
        sql,
        items.map((it) => ({
          id: asStr(it.id),
          itemId: it.item_id ? asStr(it.item_id) : null,
          quantity: asNum(it.quantity),
          unitCode: it.unit_label ? asStr(it.unit_label) : "",
        })),
        items.map((it) => ({
          id: asStr(it.id),
          unit: it.unit_label ? asStr(it.unit_label) : "",
          factor: it.unit_factor == null || it.unit_factor === "" ? null : asNum(it.unit_factor),
        })),
      ));
      const referenceOn = await quotationReferenceOn(sql);
      for (const [index, it] of items.entries()) {
        const lineId = nid();
        await sql.query(
          `insert into proforma_items (id, proforma_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            lineId,
            id,
            it.item_id,
            asStr(it.description),
            index === 0 && referenceOn ? quotationReference(asStr(it.extra_desc), asStr(q[0].quotation_no), asStr(q[0].quotation_date).slice(0,10)) : it.extra_desc || null,
            asNum(it.quantity),
            asNum(it.unit_price),
            asNum(it.amount),
            asNum(it.vat_amount),
            asNum(it.sort_order),
          ],
        );
        await stampDocUnit(sql, "proforma_items", lineId, it.item_id ? asStr(it.item_id) : null);
        await writeLineUnit(sql, "proforma_items", lineId, copied[index]);
        await stampItemTax(sql, "proforma_items", lineId, { taxRateId: it.tax_rate_id ? asStr(it.tax_rate_id) : null, taxName: it.tax_rate_name ? asStr(it.tax_rate_name) : null, taxPercent: it.tax_rate_value == null || it.tax_rate_value === "" ? null : asNum(it.tax_rate_value) });
        await stampInclRate(sql, "proforma_items", lineId, inclRateOf(it.unit_price_incl)); // Fix 487: the proforma keeps the rate incl. VAT
      }
      if (inclRateOf(q[0].discount_incl) !== null) await stampDiscountIncl(sql, "proformas", id, inclRateOf(q[0].discount_incl), true);
      await sql.query(
        "update quotations set status = 'CONVERTED', converted_to_proforma_id = $1, updated_at = now() where id = $2",
        [id, data.id],
      );
      await writeAudit(sql, staff, {
        action: "CONVERT_QUOTATION",
        entityType: "Quotation",
        entityId: data.id,
        entityNo: asStr(q[0].quotation_no),
      });
      return { id, proformaNo };
    });
  });

export const deleteQuotation = createServerFn({ method: "POST", name: "quotes.deleteQuotation" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "quotations", "delete");
    return withTx(sql, async () => {
      const existing = await sql.query<Record<string, unknown>>("select * from quotations where id = $1", [data.id]);
      if (!existing[0]) throw new Error("Quotation not found");
      if (asStr(existing[0].status) === "CONVERTED") throw new Error("Converted quotation cannot be deleted");
      await sql.query("delete from quotation_items where quotation_id = $1", [data.id]);
      await sql.query("delete from quotations where id = $1", [data.id]);
      await writeAudit(sql, staff, {
        action: "DELETE_QUOTATION",
        entityType: "Quotation",
        entityId: data.id,
        entityNo: asStr(existing[0].quotation_no),
      });
      return { ok: true };
    });
  });
