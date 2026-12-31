import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { money, money4 } from "@/lib/money";
import { ensureStockSchema, stockValuationMethod } from "@/lib/stock";
import { ensureAdjustTables } from "@/lib/inventory-adjust-post";
import { replayStock, walkMovingAverage, STOCK_ENGINE, type CostEvent, type MovingAverageStep } from "@/lib/stock-cost";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { buildItemByParty, buildStockDetail, ITEM_PARTY_HEADERS, STOCK_DETAIL_HEADERS, type DetailLine } from "@/lib/stock-detail";
import { stockReportReads } from "@/lib/perf-guard";

const KINDS = ["summary", "valuation", "ledger", "layers", "average", "profit", "moves", "age", "low", "reconcile", "detail", "party"] as const;
export type StockReportKind = (typeof KINDS)[number];

function iso(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

/** Fix 712: rows by item id, in their original order, each with its position in the full list. */
function groupByItem(list: Record<string, unknown>[]): Map<string, Array<{ row: Record<string, unknown>; index: number }>> {
  const out = new Map<string, Array<{ row: Record<string, unknown>; index: number }>>();
  list.forEach((row, index) => {
    const id = asStr(row.item_id);
    const bucket = out.get(id);
    if (bucket) bucket.push({ row, index });
    else out.set(id, [{ row, index }]);
  });
  return out;
}

export const stockReport = createServerFn({ method: "GET", name: "stock-reports.stockReport" })
  .middleware([authMiddleware])
  .validator((d?: { kind?: string; from?: string; to?: string; itemId?: string }) => ({
    kind: KINDS.includes(d?.kind as StockReportKind) ? (d?.kind as StockReportKind) : "summary",
    from: iso(String(d?.from || "")) || "2000-01-01",
    to: iso(String(d?.to || "")) || new Date().toISOString().slice(0, 10),
    itemId: String(d?.itemId || "").trim(),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    await ensureStockSchema(sql);
    await ensureAdjustTables(sql);
    const method = await stockValuationMethod(sql);
    const items = await sql.query<Record<string, unknown>>(
      `select i.id, coalesce(i.code, '') as code, i.name, coalesce(i.sales_description, '') as sales_name,
              coalesce(i.unit, '') as unit, coalesce(i.stock_qty, 0) as stock_qty, coalesce(i.cost_price, 0) as cost_price,
              coalesce(i.min_stock, 0) as min_stock, coalesce(i.is_service, false) as is_service,
              coalesce(i.item_kind, 'INVENTORY') as item_kind, coalesce(c.name, '') as category
       from items i left join inventory_categories c on c.id = i.category_id
       order by i.code, i.name`,
    ).catch(async () => sql.query<Record<string, unknown>>(
      `select id, coalesce(code, '') as code, name, '' as sales_name, coalesce(unit, '') as unit,
              coalesce(stock_qty, 0) as stock_qty, coalesce(cost_price, 0) as cost_price, coalesce(min_stock, 0) as min_stock,
              coalesce(is_service, false) as is_service, coalesce(item_kind, 'INVENTORY') as item_kind, '' as category
       from items order by name`,
    ));
    const stockItems = items.filter((row) => !row.is_service && String(row.item_kind || "INVENTORY") !== "SERVICE" && String(row.item_kind || "") !== "EXPENSE");
    const reads = stockReportReads(data.kind, method, data.itemId);
    const ledgerItem = reads.moves === "item"
      ? stockItems.find((row) => asStr(row.id) === data.itemId) || stockItems.find((row) => asStr(row.code) === data.itemId)
      : undefined;
    const moveId = ledgerItem ? asStr(ledgerItem.id) : "";
    // Fix 751: each report asks only for the movements it can use, in the same order as before. Every JS filter below stays,
    // so the figures do not change when a row is read that is not needed (the tests stub the SQL and return every row).
    const fullCols = `id, item_id, type, quantity, coalesce(unit_cost, 0) as unit_cost, coalesce(cost_amount, quantity * coalesce(unit_cost, 0)) as cost_amount,
              reference, remarks, move_date::text as move_date, coalesce(source_type, '') as source_type, coalesce(source_id, '') as source_id`;
    const leanCols = "id, item_id, type, quantity, coalesce(unit_cost, 0) as unit_cost, move_date::text as move_date";
    const order = "order by move_date, created_at, id";
    let moveSql = `select ${fullCols} from stock_movements ${order}`;
    let moveParams: unknown[] = [];
    // value events: [sql where part, params]
    let valueWhere = "";
    let valueParams: unknown[] = [];
    const untilTo = data.kind === "summary" || data.kind === "valuation" || data.kind === "detail";
    if (reads.moves === "item") {
      moveSql = `select ${fullCols} from stock_movements where item_id = $1 ${order}`;
      moveParams = [moveId];
      valueWhere = "where item_id = $1";
      valueParams = [moveId];
    } else if (untilTo) {
      moveSql = `select ${leanCols} from stock_movements where move_date <= $1 ${order}`;
      moveParams = [data.to];
      valueWhere = "where event_date <= $1";
      valueParams = [data.to];
    } else if (data.kind === "average") {
      moveSql = `select ${fullCols} from stock_movements where move_date <= $1 ${order}`;
      moveParams = [data.to];
      valueWhere = "where event_date <= $1";
      valueParams = [data.to];
    } else if (data.kind === "moves") {
      moveSql = `select ${fullCols} from stock_movements where move_date >= $1 and move_date <= $2 ${order}`;
      moveParams = [data.from, data.to];
      valueWhere = "where event_date >= $1 and event_date <= $2";
      valueParams = [data.from, data.to];
    } else if (data.kind === "profit") {
      moveSql = `select item_id, type, coalesce(cost_amount, quantity * coalesce(unit_cost, 0)) as cost_amount, move_date::text as move_date
             from stock_movements where type = 'OUT' and move_date >= $1 and move_date <= $2 ${order}`;
      moveParams = [data.from, data.to];
    } else if (data.kind === "age") {
      // moving average age needs only the last receipt of each item
      moveSql = `select distinct on (item_id) ${leanCols} from stock_movements where type = 'IN' order by item_id, move_date desc, created_at desc, id desc`;
    }
    const moves = reads.moves === "none" || (reads.moves === "item" && !moveId)
      ? []
      : await sql.query<Record<string, unknown>>(moveSql, moveParams).catch(() => []);
    // summary and valuation: an item whose movements are all after the report date still "has movements"
    const hasMoveIds = new Set<string>();
    if ((data.kind === "summary" || data.kind === "valuation") && reads.moves === "all") {
      const ids = await sql.query<Record<string, unknown>>("select distinct item_id from stock_movements").catch(() => [] as Record<string, unknown>[]);
      for (const row of ids) hasMoveIds.add(asStr(row.item_id));
    }
    const valueEvents = !reads.values
      ? []
      : await sql.query<Record<string, unknown>>(
        `select id, item_id, event_date::text as event_date, amount from stock_value_events ${valueWhere} order by event_date, created_at, id`,
        valueParams,
      );
    const purchaseRows = !reads.purchases
      ? []
      : await sql.query<Record<string, unknown>>(
        "select id, purchase_no, supplier_inv_no from purchases",
      ).catch(() => [] as Record<string, unknown>[]);
    const purchaseById = new Map(purchaseRows.map((row) => [asStr(row.id), supplierBillLabel(row.supplier_inv_no)]));
    const purchaseByNo = new Map(purchaseRows.map((row) => [asStr(row.purchase_no), supplierBillLabel(row.supplier_inv_no)]));
    const shownMoveRef = (move: Record<string, unknown>) => {
      const source = asStr(move.source_type);
      const remarks = asStr(move.remarks);
      if (source !== "Purchase" && remarks !== "Purchase") return asStr(move.reference);
      return purchaseById.get(asStr(move.source_id)) || purchaseByNo.get(asStr(move.reference)) || supplierBillLabel("");
    };

    // Fix 712: movements and value events grouped by item once, in their original order and keeping their original position
    // (the replay uses it as the tie-break), instead of scanning every movement once per item (2,000 items x 200,000 moves).
    const movesByItem = groupByItem(moves);
    const valuesByItem = groupByItem(valueEvents);
    const itemMoves = (id: string) => (movesByItem.get(id) || []).map((entry) => entry.row);

    const headers: string[] = [];
    const rows: string[][] = [];
    let note = `Method ${method === "FIFO" ? "FIFO" : "Moving average"} · ${STOCK_ENGINE}. This report does not post.`;

    if (data.kind === "detail" || data.kind === "party") {
      // Fix 446 / 447: document lines without tax, cancelled documents left out (same rule as the sales / purchase reports)
      const saleRows = await sql.query<Record<string, unknown>>(
        `select ii.item_id, i.invoice_date::text as d, ii.quantity, ii.amount, i.customer_id as party_id, coalesce(c.name, '') as party_name
         from invoice_items ii join invoices i on i.id = ii.invoice_id left join customers c on c.id = i.customer_id
         where ii.item_id is not null and coalesce(i.status, '') <> 'CANCELLED' and i.invoice_date >= $1 and i.invoice_date <= $2`,
        [data.from, data.to],
      ).catch(() => [] as Record<string, unknown>[]);
      const buyRows = await sql.query<Record<string, unknown>>(
        `select pi.item_id, p.purchase_date::text as d, pi.quantity, pi.amount, p.supplier_id as party_id, coalesce(s.name, '') as party_name
         from purchase_items pi join purchases p on p.id = pi.purchase_id left join suppliers s on s.id = p.supplier_id
         where pi.item_id is not null and coalesce(p.status, '') <> 'CANCELLED' and p.purchase_date >= $1 and p.purchase_date <= $2`,
        [data.from, data.to],
      ).catch(() => [] as Record<string, unknown>[]);
      // Fix 476: sales returns (credit note item lines, without tax) are netted from the sales; amount-only notes have no item
      const returnRows = await sql.query<Record<string, unknown>>(
        `select cni.item_id, cn.credit_date::text as d, cni.quantity, cni.amount, cn.customer_id as party_id, coalesce(c.name, '') as party_name
         from credit_note_items cni join credit_notes cn on cn.id = cni.credit_note_id left join customers c on c.id = cn.customer_id
         where cni.item_id is not null and cn.credit_date >= $1 and cn.credit_date <= $2`,
        [data.from, data.to],
      ).catch(() => [] as Record<string, unknown>[]);
      const lineOf = (row: Record<string, unknown>): DetailLine => ({
        itemId: asStr(row.item_id), date: asStr(row.d), quantity: asNum(row.quantity), amount: asNum(row.amount),
        partyId: asStr(row.party_id), partyName: asStr(row.party_name),
      });
      const detailItems = (data.kind === "detail" ? stockItems : items).map((row) => ({ id: asStr(row.id), code: asStr(row.code), name: asStr(row.name), unit: asStr(row.unit) }));
      if (data.kind === "detail") {
        headers.push(...STOCK_DETAIL_HEADERS);
        const detailMoves = moves.map((move) => ({ itemId: asStr(move.item_id), date: asStr(move.move_date), type: asStr(move.type), quantity: asNum(move.quantity) }));
        rows.push(...buildStockDetail(detailItems, detailMoves, saleRows.map(lineOf), buyRows.map(lineOf), data.from, data.to, returnRows.map(lineOf)));
        note += " Quantities are stock movements (sales, purchases, returns, adjustments). Amounts are invoice and bill lines without tax, sale amount net of credit note item lines (sales returns); cancelled documents are left out.";
      } else {
        headers.push(...ITEM_PARTY_HEADERS);
        rows.push(...buildItemByParty(detailItems, saleRows.map(lineOf), buyRows.map(lineOf), data.from, data.to, data.itemId, returnRows.map(lineOf)));
        note += " Amounts are invoice and bill lines without tax; sold quantity and amount are net of credit note item lines (sales returns); cancelled documents are left out. Choose an item to see only that item.";
      }
    } else if (data.kind === "low") {
      headers.push("Code", "Name", "On hand", "Minimum", "Short");
      for (const item of stockItems) {
        const qty = asNum(item.stock_qty);
        const min = asNum(item.min_stock);
        if (min <= 0 || qty > min) continue;
        rows.push([asStr(item.code), asStr(item.name), String(qty), String(min), String(money4(min - qty))]);
      }
    } else if (data.kind === "reconcile") {
      const sub = money(stockItems.reduce((sum, item) => sum + asNum(item.stock_qty) * asNum(item.cost_price), 0));
      const gl = await sql.query<{ bal: number }>(
        `select coalesce(sum(l.debit),0) - coalesce(sum(l.credit),0) as bal
         from voucher_lines l join vouchers v on v.id = l.voucher_id
         where l.account_code = '3000'`,
      ).catch(() => [{ bal: 0 }]);
      const ledger = money(gl[0]?.bal);
      headers.push("Bridge", "Amount");
      rows.push(["Stock subledger (quantity × carrying cost)", sub.toFixed(2)]);
      rows.push(["Inventory account 3000", ledger.toFixed(2)]);
      rows.push(["Difference (subledger − ledger)", money(sub - ledger).toFixed(2)]);
      note += " A difference is shown. It is not posted as a balancing entry.";
    } else if (data.kind === "layers") {
      headers.push("Item", "Date", "Source", "Quantity left", "Unit cost", "Value");
      if (method !== "FIFO") note += " Layers are the FIFO record. This company is on moving average, so issues do not consume these layers.";
      const layers = await sql.query<Record<string, unknown>>(
        `select l.layer_date, l.source_ref, l.qty_left, l.unit_cost, l.value_left, i.code, i.name
         from stock_layers l join items i on i.id = l.item_id
         where l.qty_left > 0.0000001 order by i.code, l.layer_date, l.seq`,
      ).catch(() => []);
      for (const layer of layers) {
        rows.push([
          `${asStr(layer.code)} ${asStr(layer.name)}`.trim(),
          asStr(layer.layer_date).slice(0, 10),
          asStr(layer.source_ref),
          String(asNum(layer.qty_left)),
          money4(layer.unit_cost).toFixed(4),
          money(layer.value_left).toFixed(2),
        ]);
      }
    } else if (data.kind === "age") {
      headers.push("Item", "Bucket", "Quantity", "Value", "Basis");
      const asOf = new Date(`${data.to}T00:00:00Z`).getTime();
      const bucket = (days: number) => (days <= 30 ? "0–30" : days <= 60 ? "31–60" : days <= 90 ? "61–90" : days <= 180 ? "91–180" : "Over 180");
      if (method === "FIFO") {
        const layers = await sql.query<Record<string, unknown>>(
          `select l.layer_date, l.qty_left, l.value_left, i.code, i.name from stock_layers l join items i on i.id = l.item_id where l.qty_left > 0.0000001`,
        ).catch(() => []);
        for (const layer of layers) {
          const when = new Date(`${asStr(layer.layer_date).slice(0, 10)}T00:00:00Z`).getTime();
          const days = Number.isFinite(when) ? Math.max(0, Math.round((asOf - when) / 86400000)) : 0;
          rows.push([`${asStr(layer.code)} ${asStr(layer.name)}`.trim(), bucket(days), String(asNum(layer.qty_left)), money(layer.value_left).toFixed(2), "FIFO receipt age"]);
        }
      } else {
        note += " Age under moving average uses the last receipt date for the whole quantity. It is not a FIFO valuation.";
        for (const item of stockItems) {
          if (asNum(item.stock_qty) <= 0.0001) continue;
          const last = itemMoves(asStr(item.id)).filter((move) => asStr(move.type) === "IN").at(-1);
          const when = last ? new Date(`${asStr(last.move_date).slice(0, 10)}T00:00:00Z`).getTime() : asOf;
          const days = Math.max(0, Math.round((asOf - when) / 86400000));
          rows.push([`${asStr(item.code)} ${asStr(item.name)}`.trim(), bucket(days), String(asNum(item.stock_qty)), money(asNum(item.stock_qty) * asNum(item.cost_price)).toFixed(2), "Average, last receipt"]);
        }
      }
    } else if (data.kind === "ledger") {
      const item = stockItems.find((row) => asStr(row.id) === data.itemId) || stockItems.find((row) => asStr(row.code) === data.itemId);
      headers.push("Date", "Source", "In", "Out", "Cost", "Balance qty", "Balance value");
      if (!item) {
        note = "Choose an item. The inventory list opens this ledger for the item you click.";
      } else {
        const mine = moves.filter((move) => asStr(move.item_id) === asStr(item.id));
        const mineValues = valueEvents.filter((row) => asStr(row.item_id) === asStr(item.id));
        type Step =
          | { day: string; seq: number; kind: "move"; move: Record<string, unknown> }
          | { day: string; seq: number; kind: "value"; amount: number };
        const timeline: Step[] = [];
        mine.forEach((move, index) => timeline.push({ day: asStr(move.move_date).slice(0, 10), seq: index, kind: "move", move }));
        mineValues.forEach((row, index) => timeline.push({ day: asStr(row.event_date).slice(0, 10), seq: 100000 + index, kind: "value", amount: asNum(row.amount) }));
        timeline.sort((a, b) => a.day.localeCompare(b.day) || a.seq - b.seq);
        let qty = 0;
        let value = 0;
        function apply(step: Step) {
          if (step.kind === "value") {
            value = money(value + step.amount);
            return { inn: false, q: 0, v: step.amount, source: "Value adjustment", valueOnly: true };
          }
          const q = asNum(step.move.quantity);
          const v = money(step.move.cost_amount || asNum(step.move.unit_cost) * q);
          const inn = asStr(step.move.type) === "IN";
          if (inn) { qty += q; value = money(value + v); }
          else { qty -= q; value = money(value - v); }
          return { inn, q, v, source: `${(asStr(step.move.source_type) || asStr(step.move.remarks)).replace(/^Tax invoice$/, "Invoice")} ${shownMoveRef(step.move)}`.trim(), valueOnly: false };
        }
        for (const step of timeline.filter((row) => row.day < data.from)) apply(step);
        rows.push([data.from, "Opening", "", "", "", money4(qty).toString(), value.toFixed(2)]);
        for (const step of timeline.filter((row) => row.day >= data.from && row.day <= data.to)) {
          const applied = apply(step);
          rows.push([
            step.day,
            applied.source,
            applied.inn ? String(applied.q) : "",
            applied.valueOnly || applied.inn ? "" : String(applied.q),
            applied.v.toFixed(2),
            money4(qty).toString(),
            value.toFixed(2),
          ]);
        }
        note = `${asStr(item.code)} ${asStr(item.name)} · ${asStr(item.unit)} · ${method}. Posted movement cost, not today's master cost. A value row changes carrying value only.`;
      }
    } else if (data.kind === "valuation" || data.kind === "summary") {
      headers.push("Code", "Name", "Category", "Qty", "Value", "Carrying cost");
      for (const item of stockItems) {
        const events: CostEvent[] = [];
        for (const { row: move, index } of movesByItem.get(asStr(item.id)) || []) {
          const day = asStr(move.move_date).slice(0, 10);
          if (day > data.to) continue;
          const qty = asNum(move.quantity);
          if (asStr(move.type) === "IN") events.push({ kind: "in", id: asStr(move.id) || String(index), date: day, seq: index, qty, unitCost: asNum(move.unit_cost) });
          else events.push({ kind: "out", id: asStr(move.id) || String(index), date: day, seq: index, qty });
        }
        for (const { row, index } of valuesByItem.get(asStr(item.id)) || []) {
          const day = asStr(row.event_date).slice(0, 10);
          if (day > data.to) continue;
          events.push({ kind: "value", id: asStr(row.id) || `v${index}`, date: day, seq: 100000 + index, amount: asNum(row.amount) });
        }
        const replay = events.length ? replayStock(method, events) : null;
        const hasMoves = hasMoveIds.has(asStr(item.id)) || movesByItem.has(asStr(item.id));
        // Receipt layers describe carrying value, not the signed quantity when stock is short.
        const qty = events.length || hasMoves
          ? money4(events.reduce((sum, event) => sum + (event.kind === "in" ? event.qty : event.kind === "out" ? -event.qty : 0), 0))
          : asNum(item.stock_qty);
        const value = replay ? (qty > 0 ? replay.value : 0) : hasMoves ? 0 : money(asNum(item.stock_qty) * asNum(item.cost_price));
        if (data.kind === "summary" && qty === 0 && value === 0 && asNum(item.stock_qty) === 0) continue;
        rows.push([asStr(item.code), asStr(item.name), asStr(item.category), String(qty), value.toFixed(2), (qty > 0 ? money4(value / qty) : 0).toFixed(4)]);
      }
      if (!moves.length && !hasMoveIds.size) note += " No movements were found, so the value is the quantity and cost stored on the item.";
    } else if (data.kind === "profit") {
      headers.push("Code", "Name", "Sold qty", "Net sales", "COGS", "Gross profit");
      const sales = await sql.query<Record<string, unknown>>(
        `select ii.item_id, coalesce(sum(ii.quantity),0) as qty, coalesce(sum(ii.amount),0) as amount
         from invoice_items ii join invoices i on i.id = ii.invoice_id
         where i.invoice_date >= $1 and i.invoice_date <= $2 and ii.item_id is not null
         group by ii.item_id`,
        [data.from, data.to],
      ).catch(() => []);
      for (const item of stockItems) {
        const sale = sales.find((row) => asStr(row.item_id) === asStr(item.id));
        const outs = itemMoves(asStr(item.id)).filter((move) => asStr(move.type) === "OUT" && asStr(move.move_date).slice(0, 10) >= data.from && asStr(move.move_date).slice(0, 10) <= data.to);
        const cogs = money(outs.reduce((sum, move) => sum + asNum(move.cost_amount), 0));
        const net = money(sale?.amount);
        if (!sale && cogs === 0) continue;
        rows.push([asStr(item.code), asStr(item.name), String(asNum(sale?.qty)), net.toFixed(2), cogs.toFixed(2), money(net - cogs).toFixed(2)]);
      }
      note += " Sales exclude VAT. COGS is the cost posted on stock issues in the period.";
    } else if (data.kind === "average") {
      headers.push("Date", "Item", "Quantity", "Average", "Source");
      if (method === "FIFO") note += " Moving-average history is not the posting method. FIFO layers are on the layer report.";
      const movesByItem = new Map<string, Record<string, unknown>[]>();
      for (const move of moves) {
        const id = asStr(move.item_id);
        const list = movesByItem.get(id);
        if (list) list.push(move);
        else movesByItem.set(id, [move]);
      }
      const valuesByItem = new Map<string, Array<{ row: Record<string, unknown>; index: number }>>();
      valueEvents.forEach((row, index) => {
        const id = asStr(row.item_id);
        const entry = { row, index };
        const list = valuesByItem.get(id);
        if (list) list.push(entry);
        else valuesByItem.set(id, [entry]);
      });
      for (const item of stockItems) {
        const id = asStr(item.id);
        const mine = movesByItem.get(id) || [];
        const mineValues = valuesByItem.get(id) || [];
        if (!mine.length && !mineValues.length) continue;
        const steps: MovingAverageStep[] = [];
        mine.forEach((move, index) => {
          const qty = asNum(move.quantity);
          const day = asStr(move.move_date).slice(0, 10);
          const event: CostEvent = asStr(move.type) === "IN"
            ? { kind: "in", id: String(index), date: day, seq: index, qty, unitCost: asNum(move.unit_cost) }
            : { kind: "out", id: String(index), date: day, seq: index, qty };
          steps.push({ day, seq: index, id: String(index), label: shownMoveRef(move), event });
        });
        for (const { row, index } of mineValues) {
          const day = asStr(row.event_date).slice(0, 10);
          const eventId = asStr(row.id) || `v${index}`;
          steps.push({
            day,
            seq: 100000 + index,
            id: eventId,
            label: "Value adjustment",
            event: { kind: "value", id: eventId, date: day, seq: 100000 + index, amount: asNum(row.amount) },
          });
        }
        for (const snap of walkMovingAverage(steps, data.from, data.to)) {
          rows.push([snap.day, asStr(item.code), String(snap.qty), snap.average.toFixed(4), snap.label]);
        }
      }
    } else {
      headers.push("Date", "Item", "Type", "Quantity", "Cost", "Reference");
      for (const move of moves) {
        const day = asStr(move.move_date).slice(0, 10);
        if (day < data.from || day > data.to) continue;
        const item = items.find((row) => asStr(row.id) === asStr(move.item_id));
        rows.push([day, item ? `${asStr(item.code)} ${asStr(item.name)}`.trim() : asStr(move.item_id), asStr(move.type), String(asNum(move.quantity)), money(move.cost_amount).toFixed(2), shownMoveRef(move)]);
      }
      for (const row of valueEvents) {
        const day = asStr(row.event_date).slice(0, 10);
        if (day < data.from || day > data.to) continue;
        const item = items.find((entry) => asStr(entry.id) === asStr(row.item_id));
        rows.push([day, item ? `${asStr(item.code)} ${asStr(item.name)}`.trim() : asStr(row.item_id), "VALUE", "", money(row.amount).toFixed(2), "Value adjustment"]);
      }
    }

    const totals = rows.reduce((sum, row) => sum + (Number(row[row.length - 1]) || 0), 0);
    return { kind: data.kind, method, from: data.from, to: data.to, note, headers, rows, count: rows.length, amountHint: money(totals) };
  });
