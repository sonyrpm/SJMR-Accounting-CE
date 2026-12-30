import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { requireModule, writeAudit } from "@/lib/staff";
import { hasPerm } from "@/lib/permissions";
import { requireLicenceScreen } from "@/lib/module-flags";
import { nid } from "@/lib/ids";
import { money, money4, allocateMoney } from "@/lib/money";
import { applyStockIn, applyStockOut, ensureStockSchema, reverseStockRef } from "@/lib/stock";
import { AC, postJournalEntry, reverseJournalBySource } from "@/lib/journal";
import { assertYearOpen } from "@/lib/year-open";
import type { ActionKey } from "@/lib/permissions";

const SOURCE = "Manufacturing";
type Row = Record<string, any> & { id: string };
export type ManufacturingInput = {
  id?: string;
  version?: number;
  requestId: string;
  kind: "BUILD" | "UNBUILD";
  date: string;
  bomId: string;
  quantity: number;
  sourceBuildId?: string;
  quotationId?: string;
  reference?: string;
  supervisor?: string;
  reason?: string;
  lossAccount?: string;
  recovered?: Record<string, number>;
};
async function requireManufacturing(sql: Sql, user: string, action: ActionKey, allowOff = false) {
  requireLicenceScreen("manufacturing", "Manufacturing"); // Fix 764: its own licence box
  const staff = await requireModule(sql, user, "inventory", "view");
  if (!hasPerm(staff.permissions, "manufacturing", action, staff.role))
    throw new Error("You do not have Manufacturing permission for this action");
  const settings = await sql.query<Row>(
    "select manufacturing_enabled from settings where id='company'",
  );
  if (!allowOff && !settings[0]?.manufacturing_enabled)
    throw new Error("Manufacturing is switched off. Admin or Developer can enable it here.");
  return staff;
}
async function goods(sql: Sql, id: string, assembly = false) {
  const rows = await sql.query<Row>(
    "select id,code,name,unit,stock_qty,cost_price,is_service,item_kind,is_assembly,is_active from items where id=$1",
    [id],
  );
  const row = rows[0];
  if (
    !row ||
    row.is_active === false ||
    row.is_service ||
    row.item_kind !== "INVENTORY" ||
    !row.unit ||
    (assembly && !row.is_assembly)
  )
    throw new Error(
      assembly
        ? "Choose an active Assembly stock item"
        : "Every component must be active inventory with a base unit",
    );
  return row;
}
const positive = (n: unknown) =>
  Number.isFinite(Number(n)) && Number(n) > 0 && Number(n) <= 1000000000;
function clean(input: ManufacturingInput): ManufacturingInput {
  if (
    !input ||
    !["BUILD", "UNBUILD"].includes(input.kind) ||
    !positive(input.quantity) ||
    !Number.isSafeInteger(Number(input.quantity))
  )
    throw new Error("Enter a whole number of machines to build or unbuild");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(input.date) ||
    Number.isNaN(Date.parse(input.date)) ||
    new Date(input.date).toISOString().slice(0, 10) !== input.date
  )
    throw new Error("Enter a valid operation date");
  if (!input.requestId || input.requestId.length > 100 || !input.bomId)
    throw new Error("Reopen the manufacturing draft and choose a bill of materials");
  return {
    id: String(input.id || ""),
    version: Number(input.version || 0),
    requestId: input.requestId,
    kind: input.kind,
    date: input.date,
    bomId: input.bomId,
    quantity: Number(input.quantity),
    sourceBuildId: String(input.sourceBuildId || ""),
    quotationId: String(input.quotationId || ""),
    reference: String(input.reference || "").slice(0, 500),
    supervisor: String(input.supervisor || "").slice(0, 200),
    reason: String(input.reason || "").slice(0, 2000),
    lossAccount: String(input.lossAccount || ""),
    recovered: input.recovered || {},
  };
}
function fingerprint(d: ManufacturingInput) {
  return JSON.stringify({
    ...d,
    id: undefined,
    version: undefined,
    recovered: Object.fromEntries(Object.entries(d.recovered || {}).sort()),
  });
}
async function plan(sql: Sql, raw: ManufacturingInput, lock = false, preview = false) {
  const d = clean(raw);
  const boms = await sql.query<Row>("select * from manufacturing_boms where id=$1", [d.bomId]);
  const bom = boms[0];
  if (!bom || (bom.status !== "APPROVED" && !(d.kind === "UNBUILD" && bom.status === "RETIRED")))
    throw new Error("Select an approved bill of materials");
  const assembly = await goods(sql, bom.item_id, true);
  let source: Row | null = null;
  if (d.kind === "UNBUILD") {
    const rows = await sql.query<Row>("select * from manufacturing_operations where id=$1", [
      d.sourceBuildId,
    ]);
    source = rows[0];
    if (
      !source ||
      source.status !== "POSTED" ||
      source.kind !== "BUILD" ||
      source.bom_id !== bom.id
    )
      throw new Error("Select a posted source build with this bill of materials");
    // Fix 344: the reason is needed to save or post, not to look at the preview
    if (!preview && !d.reason?.trim()) throw new Error("Enter the reason for unbuilding");
    const used = await sql.query<Row>(
      "select coalesce(sum(quantity),0) as qty from manufacturing_operations where source_build_id=$1 and status='POSTED' and id<>$2",
      [source.id, d.id || ""],
    );
    if (Number(used[0]?.qty) + d.quantity > Number(source.quantity))
      throw new Error("Unbuild quantity exceeds the remaining source build quantity");
  }
  const original = source
    ? await sql.query<Row>(
        "select item_id,quantity,unit,cost from manufacturing_operation_lines where operation_id=$1 order by item_id",
        [source.id],
      )
    : await sql.query<Row>(
        "select item_id,quantity,unit from manufacturing_bom_lines where bom_id=$1 order by item_id",
        [bom.id],
      );
  if (!original.length || original.length > 200)
    throw new Error("A bill of materials needs 1 to 200 components");
  if (lock)
    for (const id of [...new Set([assembly.id, ...original.map((r) => r.item_id)])].sort())
      await sql.query("select id from items where id=$1 for update", [id]);
  const current = await goods(sql, assembly.id, true);
  const lines = [];
  let estimate = 0;
  for (const row of original) {
    const item = await goods(sql, row.item_id);
    if (item.id === assembly.id || item.is_assembly)
      throw new Error(
        "Nested assemblies are not supported in this release; use ordinary stock components",
      );
    if (item.unit !== row.unit)
      throw new Error(`The base unit changed for ${item.name}. Create a reviewed BOM version.`);
    const required = money4(
      (Number(row.quantity) * d.quantity) / (source ? Number(source.quantity) : 1),
    );
    if (!positive(required)) throw new Error("Component quantity exceeds the supported range");
    const recovered = d.kind === "UNBUILD" ? Number(d.recovered?.[item.id] ?? required) : required;
    if (!Number.isFinite(recovered) || recovered < 0 || recovered > required + 0.0000001)
      throw new Error(`Recovered quantity must be between 0 and ${required} for ${item.name}`);
    const unitCost = source ? Number(row.cost) / Number(row.quantity) : Number(item.cost_price);
    if (!Number.isFinite(unitCost) || unitCost < 0)
      throw new Error(`Invalid component cost for ${item.name}`);
    estimate = money(estimate + money(required * unitCost));
    lines.push({
      itemId: item.id,
      code: item.code,
      name: item.name,
      unit: item.unit,
      required,
      quantity: money4(recovered),
      onHand: Number(item.stock_qty),
      shortage: d.kind === "BUILD" ? money4(Math.max(0, required - Number(item.stock_qty))) : 0,
      estimatedCost: money(required * unitCost),
      sourceUnitCost: unitCost,
    });
  }
  const maxBuild = Math.max(
    0,
    Math.floor(Math.min(...lines.map((l) => l.onHand / (l.required / d.quantity)))),
  );
  if (d.quotationId) {
    const quote = await sql.query<Row>(
      "select quotation_no,quotation_date::text,customer_id from quotations where id=$1",
      [d.quotationId],
    );
    if (!quote[0]) throw new Error("Source quotation no longer exists");
  }
  return {
    d,
    bom,
    assembly: current,
    lines,
    estimate,
    maxBuild,
    newOnHand: Number(current.stock_qty) + (d.kind === "BUILD" ? d.quantity : -d.quantity),
    source,
  };
}

export const manufacturingOverview = createServerFn({
  method: "GET",
  name: "manufacturing.manufacturingOverview",
})
  .middleware([authMiddleware])
  .validator((d?: { settingsOnly?: boolean }) => ({ settingsOnly: d?.settingsOnly === true }))
  .handler(async ({ data, context }) => {
    const sql = await appSql(),
      staff = await requireManufacturing(sql, context.userId, "view", true);
    const settings = await sql.query<Row>(
      "select manufacturing_enabled from settings where id='company'",
    );
    const enabled = Boolean(settings[0]?.manufacturing_enabled),
      canManage = ["ADMIN", "SUPERADMIN"].includes(staff.role);
    if (!enabled || data.settingsOnly)
      return {
        enabled,
        canManage,
        boms: [] as Row[],
        operations: [] as Row[],
        items: [] as Row[],
        accounts: [] as Row[],
      };
    const boms = await sql.query<Row>(
      "select b.*,i.code,i.name as item_name,(select coalesce(jsonb_agg(jsonb_build_object('itemId',l.item_id,'quantity',l.quantity,'unit',l.unit,'name',it.name) order by it.code), '[]'::jsonb) from manufacturing_bom_lines l join items it on it.id=l.item_id where l.bom_id=b.id) as lines from manufacturing_boms b join items i on i.id=b.item_id order by b.created_at desc",
    );
    const operations = await sql.query<Row>(
      "select o.*,i.name as item_name,i.code from manufacturing_operations o join items i on i.id=o.item_id order by o.created_at desc limit 500",
    );
    const items = await sql.query<Row>(
      "select id,code,name,unit,is_assembly,stock_qty,cost_price from items where coalesce(is_service,false)=false and item_kind='INVENTORY' and coalesce(is_active,true)=true order by code,name",
    );
    const accounts = await sql.query<Row>(
      "select code,name from accounts where type='EXPENSE' and coalesce(is_active,true)=true order by code",
    );
    return { enabled, canManage, boms, operations, items, accounts };
  });
export const setManufacturingEnabled = createServerFn({
  method: "POST",
  name: "manufacturing.setManufacturingEnabled",
})
  .middleware([authMiddleware])
  .validator((d: { enabled: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql(),
      staff = await requireModule(sql, context.userId, "settings", "edit");
    if (!["ADMIN", "SUPERADMIN"].includes(staff.role))
      throw new Error("Only Admin or Developer can enable Manufacturing");
    return withTx(sql, async () => {
      await sql.query("update settings set manufacturing_enabled=$1 where id='company'", [
        data.enabled === true,
      ]);
      await writeAudit(sql, staff, {
        action: "MANUFACTURING_ACCESS",
        entityType: "Settings",
        newData: { enabled: data.enabled === true },
      });
      return { enabled: data.enabled === true };
    });
  });
export const saveManufacturingBOM = createServerFn({
  method: "POST",
  name: "manufacturing.saveManufacturingBOM",
})
  .middleware([authMiddleware])
  .validator(
    (d: {
      itemId: string;
      name: string;
      lines: Array<{ itemId: string; quantity: number }>;
      approve?: boolean;
    }) => d,
  )
  .handler(async ({ data, context }) => {
    const sql = await appSql(),
      staff = await requireManufacturing(sql, context.userId, "edit");
    if (data.approve && !hasPerm(staff.permissions, "manufacturingApprove", "view", staff.role))
      throw new Error("BOM approval permission is required");
    return withTx(sql, async () => {
      const enabledNow = await sql.query<Row>(
        "select manufacturing_enabled from settings where id='company' for update",
      );
      if (!enabledNow[0]?.manufacturing_enabled) throw new Error("Manufacturing is switched off");
      await goods(sql, data.itemId, true);
      if (
        !data.name?.trim() ||
        !Array.isArray(data.lines) ||
        !data.lines.length ||
        data.lines.length > 200
      )
        throw new Error("Name the BOM and add 1 to 200 components");
      const seen = new Set<string>(),
        lines = [];
      for (const line of data.lines) {
        if (
          seen.has(line.itemId) ||
          line.itemId === data.itemId ||
          !positive(line.quantity) ||
          money4(line.quantity) <= 0
        )
          throw new Error(
            "Use unique components with positive quantities; an assembly cannot contain itself",
          );
        const item = await goods(sql, line.itemId);
        if (item.is_assembly)
          throw new Error("Use ordinary components; nested assemblies are not supported");
        seen.add(item.id);
        lines.push({ itemId: item.id, quantity: money4(line.quantity), unit: item.unit });
      }
      const versions = await sql.query<Row>(
        "select coalesce(max(version),0)+1 as version from manufacturing_boms where item_id=$1",
        [data.itemId],
      );
      const id = nid(),
        version = Number(versions[0].version);
      await sql.query(
        "insert into manufacturing_boms(id,item_id,name,version,status,created_by,approved_by) values($1,$2,$3,$4,$5,$6,$7)",
        [
          id,
          data.itemId,
          data.name.trim().slice(0, 200),
          version,
          data.approve ? "APPROVED" : "DRAFT",
          staff.name,
          data.approve ? staff.name : null,
        ],
      );
      for (const l of lines)
        await sql.query(
          "insert into manufacturing_bom_lines(id,bom_id,item_id,quantity,unit) values($1,$2,$3,$4,$5)",
          [nid(), id, l.itemId, l.quantity, l.unit],
        );
      await writeAudit(sql, staff, {
        action: "MANUFACTURING_BOM",
        entityType: "BOM",
        entityId: id,
        newData: { version, approved: Boolean(data.approve), lines },
      });
      return { id, version };
    });
  });
export const previewManufacturing = createServerFn({
  method: "GET",
  name: "manufacturing.previewManufacturing",
})
  .middleware([authMiddleware])
  .validator((d: ManufacturingInput) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireManufacturing(sql, context.userId, "view");
    const p = await plan(sql, data, false, true);
    return {
      lines: p.lines,
      estimate: p.estimate,
      maxBuild: p.maxBuild,
      onHand: Number(p.assembly.stock_qty),
      newOnHand: p.newOnHand,
      itemName: p.assembly.name,
    };
  });
export const saveManufacturingOperation = createServerFn({
  method: "POST",
  name: "manufacturing.saveManufacturingOperation",
})
  .middleware([authMiddleware])
  .validator((d: { draft: ManufacturingInput; post?: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql(),
      staff = await requireManufacturing(sql, context.userId, data?.draft?.id ? "edit" : "add");
    if (data.post && !hasPerm(staff.permissions, "manufacturingPost", "view", staff.role))
      throw new Error("Manufacturing posting permission is required");
    if (
      data.draft.kind === "UNBUILD" &&
      !hasPerm(staff.permissions, "manufacturingUnbuild", "view", staff.role)
    )
      throw new Error("Unbuild permission is required");
    await ensureStockSchema(sql);
    return withTx(sql, async () => {
      const enabledNow = await sql.query<Row>(
        "select manufacturing_enabled from settings where id='company' for update",
      );
      if (!enabledNow[0]?.manufacturing_enabled) throw new Error("Manufacturing is switched off");
      const d = clean(data.draft),
        fp = fingerprint(d);
      const rows = await sql.query<Row>(
        "select * from manufacturing_operations where request_id=$1",
        [d.requestId],
      );
      const old = rows[0];
      if (old?.status === "POSTED") {
        if (old.fingerprint !== fp)
          throw new Error("This request was already posted with different values");
        return { id: old.id, number: old.number, status: old.status };
      }
      if (old && (old.status !== "DRAFT" || old.id !== d.id || old.version !== d.version))
        throw new Error("This draft changed. Reopen it before saving");
      if (d.id && !old) throw new Error("Manufacturing draft not found");
      const p = await plan(sql, d, true),
        id = old?.id || nid();
      if (data.post) {
        await assertYearOpen(sql, d.date, "a manufacturing operation");
        for (const itemId of [p.assembly.id, ...p.lines.map((l) => l.itemId)]) {
          const later = await sql.query<Row>(
            "select id from stock_movements where item_id=$1 and move_date>$2::date limit 1",
            [itemId, d.date],
          );
          if (later[0])
            throw new Error("Later-dated stock activity exists. Choose a current production date.");
        }
        if (p.source && d.date < String(p.source.operation_date).slice(0, 10))
          throw new Error("Unbuild date cannot precede its source build");
      }
      let number: string | null = old?.number || null;
      if (data.post) {
        const seq = await sql.query<Row>(
          "update settings set manufacturing_seq=manufacturing_seq+1 where id='company' returning manufacturing_seq-1 as n",
        );
        number = `${d.kind === "BUILD" ? "ASB" : "UNB"}-${String(seq[0].n).padStart(6, "0")}`;
      }
      const snapshot = {
        draft: d,
        assembly: { code: p.assembly.code, name: p.assembly.name, unit: p.assembly.unit },
        bom: { name: p.bom.name, version: p.bom.version },
        lines: p.lines,
      };
      if (old)
        await sql.query(
          "update manufacturing_operations set operation_date=$1,quantity=$2,bom_id=$3,item_id=$4,kind=$5,source_build_id=$6,quotation_id=$7,reference=$8,supervisor=$9,reason=$10,loss_account=$11,fingerprint=$12,snapshot=$13::jsonb,version=version+1,number=$14 where id=$15",
          [
            d.date,
            d.quantity,
            p.bom.id,
            p.assembly.id,
            d.kind,
            d.sourceBuildId || null,
            d.quotationId || null,
            d.reference,
            d.supervisor,
            d.reason,
            d.lossAccount,
            fp,
            JSON.stringify(snapshot),
            number,
            id,
          ],
        );
      else
        await sql.query(
          "insert into manufacturing_operations(id,request_id,fingerprint,number,kind,status,operation_date,item_id,quantity,bom_id,source_build_id,quotation_id,reference,supervisor,reason,loss_account,snapshot,created_by) values($1,$2,$3,$4,$5,'DRAFT',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17)",
          [
            id,
            d.requestId,
            fp,
            number,
            d.kind,
            d.date,
            p.assembly.id,
            d.quantity,
            p.bom.id,
            d.sourceBuildId || null,
            d.quotationId || null,
            d.reference,
            d.supervisor,
            d.reason,
            d.lossAccount,
            JSON.stringify(snapshot),
            staff.name,
          ],
        );
      if (!data.post)
        return { id, number, status: "DRAFT", version: Number(old?.version || 0) + 1 };
      const opts = { sourceType: SOURCE, sourceId: id, blockNegative: true };
      let cost = 0,
        recoveredCost = 0,
        loss = 0;
      const actual = [];
      if (d.kind === "BUILD") {
        if (p.lines.some((l) => l.shortage > 0))
          throw new Error("Not enough components. Nothing was posted; review shortages.");
        if (Number(p.assembly.stock_qty) < 0)
          throw new Error("Resolve this assembly's negative stock before building");
        for (const l of p.lines) {
          const value = await applyStockOut(
            sql,
            l.itemId,
            l.required,
            number!,
            d.date,
            SOURCE,
            opts,
          );
          cost = money(cost + value);
          actual.push({ ...l, cost: value });
        }
        if (cost <= 0)
          throw new Error(
            "Components have no carrying cost. Review stock costing before posting a build.",
          );
        await applyStockIn(
          sql,
          p.assembly.id,
          d.quantity,
          cost / d.quantity,
          number!,
          d.date,
          SOURCE,
          true,
          opts,
        );
        recoveredCost = cost;
      } else {
        if (Number(p.assembly.stock_qty) < d.quantity)
          throw new Error("The finished machines are not available in stock to unbuild");
        for (const l of p.lines)
          if (l.onHand < 0) throw new Error("Resolve negative component stock before unbuilding");
        cost = await applyStockOut(sql, p.assembly.id, d.quantity, number!, d.date, SOURCE, opts);
        const sourceTotal = money(p.lines.reduce((n, l) => n + l.required * l.sourceUnitCost, 0));
        if (cost <= 0 || sourceTotal <= 0)
          throw new Error("Review the source build and finished-stock cost before unbuilding");
        const shares = allocateMoney(
          cost,
          p.lines.map((l) => l.required * l.sourceUnitCost),
        );
        for (let i = 0; i < p.lines.length; i++) {
          const l = p.lines[i];
          const fullShare = shares[i];
          const value =
            l.quantity === l.required ? fullShare : money((fullShare * l.quantity) / l.required);
          recoveredCost = money(recoveredCost + value);
          actual.push({ ...l, cost: value });
          if (l.quantity > 0)
            await applyStockIn(
              sql,
              l.itemId,
              l.quantity,
              value / l.quantity,
              number!,
              d.date,
              SOURCE,
              true,
              opts,
            );
        }
        loss = money(cost - recoveredCost);
        if (loss > 0) {
          const a = await sql.query<Row>(
            "select code from accounts where code=$1 and type='EXPENSE' and coalesce(is_active,true)=true",
            [d.lossAccount],
          );
          if (!a[0])
            throw new Error("Choose an active expense account for unrecovered component value");
        }
      }
      await sql.query("delete from manufacturing_operation_lines where operation_id=$1", [id]);
      for (const l of actual)
        await sql.query(
          "insert into manufacturing_operation_lines(id,operation_id,item_id,quantity,unit,cost) values($1,$2,$3,$4,$5,$6)",
          [nid(), id, l.itemId, l.quantity, l.unit, l.cost],
        );
      const journal = await postJournalEntry(sql, {
        date: d.date,
        voucherType: d.kind,
        refNo: number!,
        sourceType: SOURCE,
        sourceId: id,
        narration: `${d.kind} ${p.assembly.name}. Material cost only. ${d.reason || ""}`,
        createdBy: staff.name,
        lines: [
          {
            code: AC.INVENTORY,
            debit: d.kind === "BUILD" ? cost : recoveredCost,
            credit: 0,
            narration: d.kind === "BUILD" ? "Finished assembly" : "Recovered components",
          },
          {
            code: AC.INVENTORY,
            debit: 0,
            credit: cost,
            narration: d.kind === "BUILD" ? "Components consumed" : "Assembly dismantled",
          },
          ...(loss > 0
            ? [
                {
                  code: d.lossAccount!,
                  debit: loss,
                  credit: 0,
                  narration: "Unrecovered component value",
                },
              ]
            : []),
        ],
      });
      await sql.query(
        "update manufacturing_operations set status='POSTED',cost=$1,recovered_cost=$2,loss=$3,journal_id=$4,posted_at=now(),snapshot=$5::jsonb where id=$6",
        [cost, recoveredCost, loss, journal.id, JSON.stringify({ ...snapshot, lines: actual }), id],
      );
      await writeAudit(sql, staff, {
        action: `MANUFACTURING_${d.kind}`,
        entityType: "Manufacturing",
        entityId: id,
        entityNo: number!,
        newData: { cost, recoveredCost, loss, lines: actual },
      });
      return { id, number, status: "POSTED" };
    });
  });
export const reverseManufacturingOperation = createServerFn({
  method: "POST",
  name: "manufacturing.reverseManufacturingOperation",
})
  .middleware([authMiddleware])
  .validator((d: { id: string; reason: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql(),
      staff = await requireManufacturing(sql, context.userId, "delete");
    if (!hasPerm(staff.permissions, "manufacturingUnbuild", "view", staff.role))
      throw new Error("Unbuild/reversal permission is required");
    if (!data.reason?.trim()) throw new Error("Enter the correction reason");
    return withTx(sql, async () => {
      const enabledNow = await sql.query<Row>(
        "select manufacturing_enabled from settings where id='company' for update",
      );
      if (!enabledNow[0]?.manufacturing_enabled) throw new Error("Manufacturing is switched off");
      const rows = await sql.query<Row>(
        "select * from manufacturing_operations where id=$1 for update",
        [data.id],
      );
      const op = rows[0];
      if (!op || op.status !== "POSTED") throw new Error("Only a posted operation can be reversed");
      await assertYearOpen(sql, String(op.operation_date).slice(0, 10), "a manufacturing reversal");
      const dependent = await sql.query<Row>(
        "select id from manufacturing_operations where source_build_id=$1 and status<>'REVERSED' limit 1",
        [op.id],
      );
      if (dependent[0]) throw new Error("Reverse the dependent unbuild first");
      const lines = await sql.query<Row>(
        "select item_id from manufacturing_operation_lines where operation_id=$1",
        [op.id],
      );
      for (const item of [op.item_id, ...lines.map((l) => l.item_id)].sort()) {
        await sql.query("select id from items where id=$1 for update", [item]);
        const later = await sql.query<Row>(
          "select id from stock_movements where item_id=$1 and coalesce(source_id,'')<>$2 and (move_date>$3::date or created_at>$4::timestamptz) limit 1",
          [item, op.id, op.operation_date, op.posted_at],
        );
        const values = await sql.query<Row>(
          "select id from stock_value_events where item_id=$1 and (event_date>$2 or created_at>$3::timestamptz) limit 1",
          [item, String(op.operation_date).slice(0, 10), op.posted_at],
        );
        if (later[0] || values[0])
          throw new Error(
            "Later stock activity exists. Reverse that activity first or use a new physical unbuild.",
          );
      }
      await reverseStockRef(sql, op.number, SOURCE, op.id);
      // Fix 344: a reversal must never leave any item of this operation below zero (a later sale or a manual
      // adjustment can hide behind the date checks above); the transaction rolls back and nothing changes.
      for (const item of [op.item_id, ...lines.map((l) => l.item_id)]) {
        const after = await sql.query<Row>("select name,stock_qty from items where id=$1", [item]);
        if (Number(after[0]?.stock_qty) < 0)
          throw new Error(
            `Reversal refused: ${after[0]?.name || "an item"} would go below zero stock. Nothing was changed.`,
          );
      }
      await reverseJournalBySource(sql, SOURCE, op.id);
      await sql.query(
        "update manufacturing_operations set status='REVERSED',reversed_by=$1,reversed_at=now(),reversal_reason=$2 where id=$3",
        [staff.name, data.reason.trim(), op.id],
      );
      await writeAudit(sql, staff, {
        action: "MANUFACTURING_REVERSED",
        entityType: "Manufacturing",
        entityId: op.id,
        entityNo: op.number,
        notes: data.reason,
      });
      return { id: op.id };
    });
  });

export const setManufacturingBOMStatus = createServerFn({
  method: "POST",
  name: "manufacturing.setManufacturingBOMStatus",
})
  .middleware([authMiddleware])
  .validator((d: { id: string; status: "APPROVED" | "RETIRED" }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql(),
      staff = await requireManufacturing(sql, context.userId, "edit");
    if (!hasPerm(staff.permissions, "manufacturingApprove", "view", staff.role))
      throw new Error("BOM approval permission is required");
    if (!["APPROVED", "RETIRED"].includes(data.status)) throw new Error("Invalid BOM status");
    return withTx(sql, async () => {
      const rows = await sql.query<Row>("select * from manufacturing_boms where id=$1 for update", [
        data.id,
      ]);
      const bom = rows[0];
      if (
        !bom ||
        (data.status === "APPROVED" && bom.status !== "DRAFT") ||
        (data.status === "RETIRED" && bom.status !== "APPROVED")
      )
        throw new Error("This BOM status changed. Refresh before continuing.");
      await goods(sql, bom.item_id, true);
      const lines = await sql.query<Row>(
        "select item_id from manufacturing_bom_lines where bom_id=$1",
        [bom.id],
      );
      if (!lines.length) throw new Error("A BOM needs components");
      for (const line of lines) await goods(sql, line.item_id);
      await sql.query("update manufacturing_boms set status=$1,approved_by=$2 where id=$3", [
        data.status,
        staff.name,
        bom.id,
      ]);
      await writeAudit(sql, staff, {
        action: `MANUFACTURING_BOM_${data.status}`,
        entityType: "BOM",
        entityId: bom.id,
        newData: { version: bom.version, status: data.status },
      });
      return { id: bom.id };
    });
  });
