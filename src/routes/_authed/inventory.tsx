import { TaxDefaultField } from "@/components/tax-default-field";
import { exportAllowedForAdmin } from "@/lib/module-flags";
import { HsCodeHelper } from "@/components/hs-code-helper";
import { ServiceCodeHelper } from "@/components/service-code-helper";
import { guessServiceCategory, guessServiceCode, guessServiceUnit, sendItemForLine, serviceBackLabel } from "@/lib/service-item";
import { Money } from "@/components/money";
import { childSearchFlag } from "@/lib/ui-prefs";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Download, Plus, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { deleteItem, exportTable, listItems, saveItem } from "@/lib/server/masters";
import { saveItemConversion } from "@/lib/server/item-units";
import { factorFromRelation, relationLabel } from "@/lib/item-units";
import { listItemCategories, listItemUnits, previewItemCode } from "@/lib/server/item-catalog";
import { listAccounts } from "@/lib/server/ledger";
import { askHiSecPin, confirmHiSecDelete } from "@/lib/hi-sec";
import { downloadExcel } from "@/lib/report-export";
import { useApp } from "@/lib/use-app";
import { packFeatures } from "@/lib/tax/party-tax";
import { Alert, Button, FormDialog, Field, Input, Select } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { ExcelExportButton } from "@/components/excel-export-button";
import { MasterList } from "@/components/master-list";
import { BulkEditItemsDialog, type BulkDone } from "@/components/bulk-edit-items";
import { BulkBar, BulkGroupPicker, BulkHistoryDialog, BulkResultBar, type BulkGroup } from "@/components/bulk-select";
import { normalizeRegime } from "@/lib/tax/meta";
import { openAppPath } from "@/lib/doc-window";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import type { Item } from "@/lib/types";
import { fieldsText, type FoundField } from "@/lib/list-search";
import { stockChip } from "@/lib/phone-list";
import { compareInventoryDefault, itemHasStock } from "@/lib/inventory-list-order";

/** Fix 941: what an item is found by. The cost is never searched: not everyone may see it. */
function itemFields(i: Item): FoundField[] {
  const fields: Array<[string, unknown]> = [
    ["Code", i.code], ["Name", i.name], ["Arabic name", i.name_ar], ["Sales name", i.sales_description], ["Purchase name", i.purchase_description],
    ["Description", i.description], ["Category", i.category_name], ["HS / service code", i.hsn_code], ["Type", i.is_assembly ? "Assembly" : i.item_kind],
    ["Unit", i.unit], ["Rate", i.unit_price ? String(i.unit_price) : ""], ["Account", i.expense_account],
  ];
  return fields.filter(([, value]) => value).map(([label, value]): FoundField => [label, String(value)]);
}

export const Route = createFileRoute("/_authed/inventory")({ validateSearch: (s: Record<string, unknown>): { create?: boolean; name?: string; child?: "1"; kind?: "service"; back?: string; for?: "bill" | "order" } => ({ create: s.create === "1" || s.create === 1 || s.create === true ? true : undefined, name: typeof s.name === "string" ? s.name.slice(0, 1000) : undefined, child: childSearchFlag(s.child), kind: s.kind === "service" ? "service" : undefined, back: typeof s.back === "string" && /^[A-Za-z0-9:_-]{1,160}$/.test(s.back) ? s.back : undefined, for: s.for === "bill" || s.for === "order" ? s.for : undefined }), component: Page });

const emptyForm = {
  id: "",
  code: "",
  name: "",
  sales_description: "",
  unit_price: 0,
  cost_price: 0,
  unit: "",
  stock_qty: 0,
  min_stock: 0,
  item_type: "BOTH",
  is_service: false,
  is_assembly: false,
  item_kind: "INVENTORY",
  expense_account: "",
  category_id: "",
  hsn_code: "",
  override_code: false,
  secondary_unit: "",
  rel_left_qty: 1,
  rel_left_unit: "",
  rel_right_qty: "" as number | "",
  rel_right_unit: "",
  default_sales_unit: "",
  default_purchase_unit: "",
  secondary_sales_price: "" as number | "",
  secondary_purchase_price: "" as number | "",
};

function Page() {
  const { can, settings, staff } = useApp();
  const showIe = settings?.show_import_export !== false;
  const manualCodes = settings?.allow_manual_item_code === true;
  const features = packFeatures("");
  const list = useQuery({ queryKey: ["items"], queryFn: () => listItems({ data: { q: "" } }) });
  const categories = useQuery({ queryKey: ["item-categories"], queryFn: () => listItemCategories() });
  const units = useQuery({ queryKey: ["item-units"], queryFn: () => listItemUnits() });
  // Fix 276: bulk edit. Tick items (or whole groups), then Bulk edit. The selection stays while you search or sort.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [onlySelected, setOnlySelected] = useState(false);
  const [groupActiveOnly, setGroupActiveOnly] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [bulkOpen, setBulkOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [bulkDone, setBulkDone] = useState<BulkDone | null>(null);
  const einvoiceOn = normalizeRegime(settings?.tax_regime) === "AE" && settings?.einvoice_enabled === true;
  const hsLabel = features.itemTaxCodeLabel || (einvoiceOn ? "HS code" : "");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const requested = Route.useSearch();
  const createHandled = useRef(false);
  const canCreate = can("inventory", "add");
  useEffect(() => {
    if (!requested.create) { createHandled.current = false; return; }
    if (!canCreate || createHandled.current) return;
    createHandled.current = true;
    const service = requested.kind === "service";
    // Fix 460: from an invoice line "Add as service item": Service, NOS, suggested service code; category and unit follow when the lists load.
    setForm({ ...emptyForm, name: requested.name || "", ...(service ? { item_kind: "SERVICE", is_service: true, unit: "NOS", hsn_code: guessServiceCode(requested.name || "") } : {}) });
    setErr(""); setSavedForLine(null); setOpen(true);
  }, [requested.create, requested.name, requested.kind, canCreate]);
  const [savedForLine, setSavedForLine] = useState<{ id: string; name: string } | null>(null);
  const servicePrefill = useRef(false);
  useEffect(() => {
    if (!open || form.id || requested.kind !== "service" || servicePrefill.current) return;
    if (!categories.data || !units.data) return;
    servicePrefill.current = true;
    const categoryId = guessServiceCategory(categories.data);
    const unit = guessServiceUnit(units.data);
    setForm((f) => ({ ...f, category_id: f.category_id || categoryId, unit: f.unit === "NOS" ? unit : f.unit || unit }));
  }, [open, form.id, requested.kind, categories.data, units.data]);
  const editing = Boolean(form.id);
  const [accounts, setAccounts] = useState<Array<{ id: string; code: string; name: string }>>([]);
  useEffect(() => {
    listAccounts({ data: { q: "" } }).then((rows) => setAccounts(rows.map((a) => ({ id: a.code, code: a.code, name: a.name })))).catch(() => {});
  }, []);
  useEffect(() => {
    if (!open || form.id || form.override_code) return;
    const categoryId = form.category_id;
    if (!categoryId) return;
    let cancel = false;
    previewItemCode({ data: { categoryId } })
      .then((r) => {
        if (cancel) return;
        setForm((f) => (f.category_id === categoryId && !f.id && !f.override_code ? { ...f, code: r.code } : f));
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [open, form.id, form.category_id, form.override_code]);

  const kind = form.is_assembly ? "ASSEMBLY" : form.item_kind || "INVENTORY";
  const stockKind = kind === "INVENTORY" || kind === "ASSEMBLY";
  const categoryChoices = (categories.data || []).filter((c) => c.isActive || c.id === form.category_id);
  const unitChoices = (units.data || []).filter((u) => u.isActive || u.code === form.unit).map((u) => ({ ...u, id: u.code }));
  if (form.unit && !unitChoices.some((u) => u.id === form.unit)) {
    unitChoices.unshift({ id: form.unit, name: form.unit, code: form.unit, isActive: true, itemCount: 0, nextNo: undefined } as never);
  }
  const allItems = list.data || [];
  const canBulk = can("inventory", "edit") && can("bulkEdit", "view"); // Fix 281: one tick in Users
  const visibleItems = allItems.filter((i) => (statusFilter === "all" ? true : statusFilter === "active" ? i.is_active !== false : i.is_active === false) && (!onlySelected || selected.has(i.id)));
  const selectedItems = allItems.filter((i) => selected.has(i.id));
  const groupOf = (i: { category_id?: string | null }) => i.category_id || "";
  const groups: BulkGroup[] = [
    ...(categories.data || []).map((c) => ({ id: c.id, name: c.name })),
    { id: "", name: "No category" },
  ].map((g) => {
    const members = allItems.filter((i) => groupOf(i) === g.id && (!groupActiveOnly || i.is_active !== false));
    return { ...g, count: members.length, selected: members.filter((i) => selected.has(i.id)).length };
  }).filter((g) => g.count > 0);
  const toggleGroup = (gid: string, on: boolean) => {
    const members = allItems.filter((i) => groupOf(i) === gid && (!groupActiveOnly || i.is_active !== false));
    setSelected((cur) => {
      const next = new Set(cur);
      for (const m of members) { if (on) next.add(m.id); else next.delete(m.id); }
      return next;
    });
  };
  const chips = groups.filter((g) => g.selected === g.count && g.count > 0).map((g) => ({ id: g.id || "none", label: `${g.name} · ${g.count}` }));
  const salesLen = form.sales_description.length;
  const fileTools = showIe || staff?.role === "SUPERADMIN" || (staff?.role === "ADMIN" && exportAllowedForAdmin(settings?.export_admin_flags, "inventory"));
  const canSave = Boolean(form.category_id && form.name.trim() && form.unit);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Inventory</h1>
        <div className="flex flex-wrap gap-2">
          {canBulk ? <Button variant="secondary" type="button" onClick={() => setHistoryOpen(true)}>Bulk edit history</Button> : null}
          {fileTools && <details className="relative"><summary className="cursor-pointer rounded-md border border-border px-3 py-2 text-sm">File actions</summary>
            <div className="absolute right-0 z-20 grid min-w-40 gap-1 rounded-md border border-border bg-surface p-2">
              <ExcelExportButton screen="inventory" />
              {showIe ? <Button variant="secondary" type="button" onClick={async () => { let hiSecPin = ""; if (staff?.role === "ADMIN") { const pin = await askHiSecPin("Enter the Hi-Sec PIN to export this list."); if (!pin) return; hiSecPin = pin; } const d = await exportTable({ data: { table: "inventory", hiSecPin } }); await downloadExcel("inventory", [{ name: "Inventory", headers: d.headers, rows: d.rows as never[][] }]); }}><Download className="h-4 w-4" /> Export to Excel</Button> : null}
            </div>
          </details>}
          {can("inventory", "add") && (
            <>
              <Button type="button" variant="secondary" onClick={() => openAppPath("/inventory-adjustments", "sjmr-adjust", "Inventory adjustments")}>Adjust stock</Button>
              <Button type="button" onClick={() => { setForm(emptyForm); setErr(""); setOpen(true); }}><Plus className="h-4 w-4" /> New item</Button>
            </>
          )}
        </div>
      </div>
      {err && !open ? <Alert tone="danger">{err}</Alert> : null}
      {bulkDone ? <BulkResultBar done={bulkDone} role={staff?.role} onUndone={() => list.refetch()} onDismiss={() => setBulkDone(null)} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        {canBulk ? <BulkGroupPicker groups={groups} onToggle={toggleGroup} onlyActive={groupActiveOnly} onOnlyActive={setGroupActiveOnly} /> : null}
        <label className="flex items-center gap-2 text-sm text-muted">
          Status
          <Select className="h-9 w-32" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "inactive")} aria-label="Status filter">
            <option value="all">All</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
        </label>
      </div>
      {canBulk ? (
        <BulkBar
          count={selectedItems.length}
          total={allItems.length}
          chips={chips}
          noun="item"
          onlySelected={onlySelected}
          onOnlySelected={setOnlySelected}
          onClear={() => { setSelected(new Set()); setOnlySelected(false); }}
          onEdit={() => setBulkOpen(true)}
        />
      ) : null}
      <MasterList
        listId="inventory"
        defaultSort={compareInventoryDefault}
        phoneSimple={{
          name: (i) => i.name,
          line: (i) => [i.code, i.category_name].filter(Boolean).join(" · "),
          amount: (i) => <Money value={i.unit_price} />,
          chip: (i) => stockChip(Number(i.stock_qty), Number(i.min_stock), i.unit || "", i.item_kind !== "EXPENSE" && !i.is_service),
          noun: { one: "item", many: "items" },
          order: compareInventoryDefault,
          group: (i) => (itemHasStock(i) ? { key: "in", label: "In stock" } : { key: "out", label: "No stock" }),
        }}
        selection={canBulk ? { selected, onChange: setSelected } : undefined}
        rows={visibleItems}
        placeholder="Search name, code, category, HS code, rate"
        searchOf={(i) => fieldsText(itemFields(i))}
        fieldsOf={itemFields}
        columns={[
          { key: "code", label: "Code", pt: 72, minPt: 56, maxPt: 120, kind: "doc", plain: (i) => i.code || "", sort: (i) => i.code || "", render: (i) => (
            <button type="button" className="font-mono text-xs text-primary hover:underline" onClick={() => { void openAppPath(`/reports?tab=stk-ledger&item=${encodeURIComponent(i.id)}`, `sjmr-stock-${i.id}`, `${i.code || i.name} stock ledger`, true); }}>{i.code}</button>
          ) },
          { key: "name", label: "Item Name", flex: true, lock: true, pt: 260, minPt: 135, plain: (i) => `${i.name} ${i.sales_description || ""}`, sort: (i) => i.name, render: (i) => <>{i.name}{i.sales_description ? <span className="mt-0.5 block text-[11px] text-muted">Sales: {i.sales_description}</span> : null}{Number(i.stock_qty) <= Number(i.min_stock) && i.min_stock > 0 ? <span className="ml-2 text-[11px] text-warn">low</span> : null}</> },
          { key: "category", label: "Category", pt: 90, oldPt: 110, minPt: 80, maxPt: 180, plain: (i) => i.category_name || "", sort: (i) => i.category_name || "", render: (i) => <span className="text-muted">{i.category_name || "—"}</span> },
          ...(hsLabel ? [{ key: "hs", label: hsLabel, pt: 80, oldPt: 96, minPt: 72, maxPt: 160, plain: (i: Item) => i.hsn_code || "", sort: (i: Item) => i.hsn_code || "", render: (i: Item) => <span className="text-muted">{i.hsn_code || "—"}</span> }] : []),
          { key: "sales", label: "Sales name", hidden: true, pt: 160, plain: (i) => i.sales_description || "", sort: (i) => i.sales_description || "", render: (i) => <span className="text-muted">{i.sales_description || ""}</span> },
          { key: "kind", label: "Type", pt: 72, oldPt: 84, plain: (i) => i.is_assembly ? "Assembly" : i.item_kind || "", sort: (i) => i.is_assembly ? "Assembly" : i.item_kind || "", render: (i) => <span className="text-muted">{i.is_assembly ? "Assembly" : i.item_kind === "EXPENSE" ? "Non-Stock" : i.is_service || i.item_kind === "SERVICE" ? "Service" : "Inventory"}</span> },
          { key: "rate", label: "Rate", align: "right", pt: 78, minPt: 68, maxPt: 120, sort: (i) => Number(i.unit_price) || 0, render: (i) => <Money value={i.unit_price} /> },
          { key: "cost", label: "Cost", align: "right", pt: 78, minPt: 68, maxPt: 120, sort: (i) => Number(i.cost_price) || 0, render: (i) => <Money value={i.cost_price} /> },
          { key: "qty", label: "Quantity", align: "right", pt: 100, oldPt: 120, minPt: 68, maxPt: 180, sort: (i) => Number(i.stock_qty) || 0, render: (i) => <>{i.stock_qty} {i.unit}{i.pack_label ? <span className="mt-0.5 block text-[11px] text-muted">{i.pack_label}</span> : null}</> },
          { key: "act", label: "Actions", lock: true, pt: 120, minPt: 60, maxPt: 320, render: (i) => (
            <RowMenu
              label={`Actions for item ${i.code || i.name}`}
              items={[
                can("inventory", "edit")
                  ? {
                      key: "edit",
                      label: "Edit",
                      onSelect: () => {
                        setForm({
                          id: i.id, code: i.code || "", name: i.name, sales_description: i.sales_description || "",
                          unit_price: i.unit_price, cost_price: i.cost_price, unit: i.unit, stock_qty: i.stock_qty,
                          min_stock: i.min_stock, item_type: i.item_type, is_service: Boolean(i.is_service),
                          item_kind: i.item_kind || (i.is_service ? "SERVICE" : "INVENTORY"),
                          is_assembly: Boolean(i.is_assembly),
                          expense_account: i.expense_account || "", category_id: i.category_id || "", hsn_code: i.hsn_code || "", override_code: false,
                          secondary_unit: i.secondary_unit || "",
                          rel_left_qty: 1,
                          rel_left_unit: i.secondary_unit && i.secondary_factor && i.secondary_factor < 1 ? i.unit : (i.secondary_unit || ""),
                          rel_right_qty: i.secondary_factor ? (i.secondary_factor >= 1 ? i.secondary_factor : Number((1 / i.secondary_factor).toFixed(6))) : "",
                          rel_right_unit: i.secondary_unit && i.secondary_factor && i.secondary_factor < 1 ? i.secondary_unit : i.unit,
                          default_sales_unit: i.default_sales_unit || i.unit,
                          default_purchase_unit: i.default_purchase_unit || i.unit,
                          secondary_sales_price: i.secondary_sales_price ?? "",
                          secondary_purchase_price: i.secondary_purchase_price ?? "",
                        });
                        setErr(""); setOpen(true);
                      },
                    }
                  : null,
                { key: "stk", label: "Stock Ledger", onSelect: () => openAppPath(`/reports?tab=stk-ledger&item=${encodeURIComponent(i.id)}`, `sjmr-stock-${i.id}`, `${i.code || i.name} stock ledger`, true) },
                i.item_kind !== "EXPENSE" && i.item_kind !== "SERVICE" && !i.is_service && can("inventory", "add")
                  ? { key: "adj", label: "Adjust", onSelect: () => openAppPath(`/inventory-adjustments?item=${encodeURIComponent(i.id)}`, `sjmr-adjust-${i.id}`, `${i.code || i.name} adjustment`, true) }
                  : null,
                rowDeleteAllowed(can, settings, "inventory")
                  ? {
                      key: "del",
                      label: "Delete",
                      destructive: true,
                      onSelect: async () => {
                        const pin = await confirmHiSecDelete(`Delete ${i.name}?`);
                        if (!pin) return;
                        try { await deleteItem({ data: { id: i.id, hiSecPin: pin } }); list.refetch(); }
                        catch (e) { setErr(e instanceof Error ? e.message : "Delete failed"); }
                      },
                    }
                  : null,
              ]}
            />
          ) },
        ]}
      />
      {bulkOpen ? (
        <BulkEditItemsDialog
          items={selectedItems}
          categories={(categories.data || []).filter((c) => c.isActive)}
          hsLabel={hsLabel}
          role={staff?.role}
          onClose={() => setBulkOpen(false)}
          onDone={(done) => { setBulkOpen(false); setBulkDone(done); void list.refetch(); void categories.refetch(); }}
        />
      ) : null}
      {historyOpen ? <BulkHistoryDialog role={staff?.role} onClose={() => setHistoryOpen(false)} onChanged={() => void list.refetch()} /> : null}
      {savedForLine && requested.back ? (
        <FormDialog title="Item saved" onClose={() => setSavedForLine(null)} footer={<>
          <Button variant="secondary" type="button" onClick={() => setSavedForLine(null)}>Stay here</Button>
          <Button type="button" onClick={() => {
            sendItemForLine(requested.back || "", savedForLine.id);
            setSavedForLine(null);
            try { window.close(); } catch { /* not a window opened by the program */ }
          }}>Go to the {serviceBackLabel(requested.for)}</Button>
        </>}>
          <p className="text-sm">“{savedForLine.name}” was saved. <strong>Go to the {serviceBackLabel(requested.for)}</strong> puts it in the line you typed it in and closes this window.</p>
          <p className="text-xs text-muted">If this window stays open, switch back to the {serviceBackLabel(requested.for)}: the line is already filled.</p>
        </FormDialog>
      ) : null}
      {open && (
        <FormDialog title={editing ? "Edit item" : requested.kind === "service" ? "New service item" : "New item"} busy={saving} onClose={() => { if (!savingRef.current) setOpen(false); }} footer={<>

              <Button variant="secondary" type="button" disabled={saving} onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="button" disabled={!canSave || saving} onClick={async () => {
                if (savingRef.current) return;
                savingRef.current = true; setSaving(true);
                try {
                  setErr("");
                  const saved = await saveItem({ data: form });
                  await saveItemConversion({
                    data: {
                      itemId: saved.id,
                      secondaryUnit: stockKind ? form.secondary_unit || "None" : "None",
                      leftQty: Number(form.rel_left_qty) || 1,
                      leftUnit: form.rel_left_unit || form.secondary_unit,
                      rightQty: Number(form.rel_right_qty),
                      rightUnit: form.rel_right_unit || form.unit,
                      defaultSalesUnit: form.default_sales_unit || form.unit,
                      defaultPurchaseUnit: form.default_purchase_unit || form.unit,
                      salesPrice: form.secondary_sales_price === "" ? null : Number(form.secondary_sales_price),
                      purchasePrice: form.secondary_purchase_price === "" ? null : Number(form.secondary_purchase_price),
                    },
                  });
                  setOpen(false);
                  list.refetch();
                  if (requested.back && !editing) setSavedForLine({ id: saved.id, name: form.name });
                } catch (e) {
                  setErr(e instanceof Error ? e.message : "Save failed");
                } finally { savingRef.current = false; setSaving(false); }
              }}>{saving ? "Saving…" : "Save"}</Button>

        </>}>

            {err && <Alert tone="danger">{err}</Alert>}
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Item identity</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Category" className="sm:col-span-2">
                  <SearchSelect
                    items={categoryChoices}
                    value={form.category_id}
                    onChange={(id) => setForm({ ...form, category_id: id })}
                    placeholder="Search category"
                    getLabel={(c) => `${c.name} (${c.prefix})`}
                  />
                </Field>
                <Field label="Code" className="sm:col-span-2">
                  <Input
                    value={form.code}
                    readOnly={editing || !form.override_code}
                    placeholder={form.category_id ? "" : "Select category first"}
                    onChange={(e) => setForm({ ...form, code: e.target.value })}
                  />
                  {!editing && manualCodes ? (
                    <label className="mt-1 flex items-center gap-2 text-xs text-muted">
                      <input type="checkbox" checked={form.override_code} onChange={(e) => setForm({ ...form, override_code: e.target.checked })} />
                      Override code
                    </label>
                  ) : null}
                  {editing ? <p className="mt-1 text-xs text-muted">The code does not change after save, even if the category changes.</p> : null}
                </Field>
                <Field label="Name" className="sm:col-span-2">
                  <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </Field>
                <Field label="Sales name" className="sm:col-span-2">
                  <Input maxLength={75} value={form.sales_description} onChange={(e) => setForm({ ...form, sales_description: e.target.value.slice(0, 75) })} />
                  <p className="mt-1 flex justify-between text-xs text-muted"><span>Appears on customer documents.</span><span>{salesLen} / 75</span></p>
                </Field>
                {!features.itemTaxCodeLabel && settings?.einvoice_enabled === true && !stockKind ? (
                  <Field label="Service code (e-invoice)">
                    <Input maxLength={20} value={form.hsn_code} placeholder="Service accounting code, required for a service" onChange={(e) => setForm({ ...form, hsn_code: e.target.value.replace(/[^A-Za-z0-9 ._/-]/g, "").slice(0, 20) })} />
                    <ServiceCodeHelper onPick={(code) => setForm({ ...form, hsn_code: code })} />
                  </Field>
                ) : null}
                {!features.itemTaxCodeLabel && settings?.einvoice_enabled === true && stockKind ? (
                  <Field label="HS code (e-invoice)">
                    <Input inputMode="numeric" maxLength={10} value={form.hsn_code} placeholder="4 to 10 digits, goods only" onChange={(e) => setForm({ ...form, hsn_code: e.target.value.replace(/\D/g, "").slice(0, 10) })} />
                    <HsCodeHelper onPick={(code) => setForm({ ...form, hsn_code: code })} />
                  </Field>
                ) : null}
                {features.itemTaxCodeLabel ? (
                  <Field label={features.itemTaxCodeLabel}>
                    <Input inputMode="numeric" maxLength={8} value={form.hsn_code} placeholder="4, 6 or 8 digits" onChange={(e) => setForm({ ...form, hsn_code: e.target.value.replace(/\D/g, "").slice(0, 8) })} />
                    {stockKind ? <HsCodeHelper onPick={(code) => setForm({ ...form, hsn_code: code })} /> : <ServiceCodeHelper onPick={(code) => setForm({ ...form, hsn_code: code })} />}
                  </Field>
                ) : null}
                <TaxDefaultField kind="item" id={form.id} />
              </div>
            </div>
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Pricing</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Cost price">
                  <Input type="number" value={form.cost_price} onChange={(e) => setForm({ ...form, cost_price: Number(e.target.value) })} />
                </Field>
                <Field label="Sell price">
                  <Input type="number" value={form.unit_price} onChange={(e) => setForm({ ...form, unit_price: Number(e.target.value) })} />
                </Field>
              </div>
            </div>
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Inventory</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Unit" className="sm:col-span-2">
                  <SearchSelect
                    items={unitChoices}
                    value={form.unit}
                    onChange={(id) => setForm({ ...form, unit: id })}
                    placeholder="Search unit"
                    getLabel={(u) => `${u.name} (${u.code})`}
                  />
                </Field>
                <Field label="Item type">
                  <Select value={kind} onChange={(e) => setForm({ ...form, item_kind: e.target.value === "ASSEMBLY" ? "INVENTORY" : e.target.value, is_assembly: e.target.value === "ASSEMBLY", is_service: !["INVENTORY", "ASSEMBLY"].includes(e.target.value) })}>
                    <option value="INVENTORY">Inventory</option>
                    <option value="ASSEMBLY">Assembly</option>
                    <option value="SERVICE">Service</option>
                    <option value="EXPENSE">Non-Stock</option>
                  </Select>
                </Field>
                {kind === "EXPENSE" || kind === "SERVICE" ? (
                  <Field label={kind === "SERVICE" ? "Service purchase expense account (blank uses Purchases)" : "Expense account"} className="sm:col-span-2">
                    <SearchSelect
                      items={accounts}
                      value={form.expense_account}
                      onChange={(id) => setForm({ ...form, expense_account: id })}
                      placeholder="Search account…"
                      getLabel={(a) => `${a.code} – ${a.name}`}
                      getCode={(a) => a.code}
                    />
                  </Field>
                ) : null}
                {stockKind ? (
                  <Field label={editing ? "Stock (qty)" : "Opening stock"}>
                    <Input type="number" value={form.stock_qty} onChange={(e) => setForm({ ...form, stock_qty: Number(e.target.value) })} />
                  </Field>
                ) : null}
                <Field label="Min stock alert">
                  <Input type="number" value={form.min_stock} onChange={(e) => setForm({ ...form, min_stock: Number(e.target.value) })} />
                </Field>
              </div>
            </div>
            {stockKind ? (
              <div>
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Units and conversion</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Secondary unit">
                    <Select
                      value={form.secondary_unit}
                      onChange={(e) => {
                        const next = e.target.value;
                        setForm({
                          ...form,
                          secondary_unit: next,
                          rel_left_unit: next,
                          rel_left_qty: 1,
                          rel_right_unit: form.unit,
                          default_sales_unit: form.default_sales_unit === next || !form.default_sales_unit ? form.unit : form.default_sales_unit,
                          default_purchase_unit: form.default_purchase_unit === next || !form.default_purchase_unit ? form.unit : form.default_purchase_unit,
                        });
                      }}
                    >
                      <option value="">None</option>
                      {unitChoices.filter((u) => u.code !== form.unit).map((u) => <option key={u.code} value={u.code}>{u.code}</option>)}
                    </Select>
                  </Field>
                  {form.secondary_unit ? (
                    <>
                      <Field label="Relation">
                        <div className="flex items-center gap-1">
                          <Input className="w-16" type="number" value={form.rel_left_qty} onChange={(e) => setForm({ ...form, rel_left_qty: Number(e.target.value) })} />
                          <Select className="w-20" value={form.rel_left_unit || form.secondary_unit} onChange={(e) => setForm({ ...form, rel_left_unit: e.target.value, rel_right_unit: e.target.value === form.unit ? form.secondary_unit : form.unit })}>
                            <option value={form.unit}>{form.unit}</option>
                            <option value={form.secondary_unit}>{form.secondary_unit}</option>
                          </Select>
                          <span className="text-sm">=</span>
                          <Input className="w-20" type="number" value={form.rel_right_qty} onChange={(e) => setForm({ ...form, rel_right_qty: e.target.value === "" ? "" : Number(e.target.value) })} />
                          <span className="text-xs text-muted">{form.rel_right_unit || (form.rel_left_unit === form.unit ? form.secondary_unit : form.unit)}</span>
                        </div>
                      </Field>
                      <Field label="Default sales unit">
                        <Select value={form.default_sales_unit || form.unit} onChange={(e) => setForm({ ...form, default_sales_unit: e.target.value })}>
                          <option value={form.unit}>{form.unit}</option>
                          <option value={form.secondary_unit}>{form.secondary_unit}</option>
                        </Select>
                      </Field>
                      <Field label="Default purchase unit">
                        <Select value={form.default_purchase_unit || form.unit} onChange={(e) => setForm({ ...form, default_purchase_unit: e.target.value })}>
                          <option value={form.unit}>{form.unit}</option>
                          <option value={form.secondary_unit}>{form.secondary_unit}</option>
                        </Select>
                      </Field>
                      <Field label={`Sell price / ${form.secondary_unit}`}>
                        <Input type="number" value={form.secondary_sales_price} onChange={(e) => setForm({ ...form, secondary_sales_price: e.target.value === "" ? "" : Number(e.target.value) })} />
                      </Field>
                      <Field label={`Purchase price / ${form.secondary_unit}`}>
                        <Input type="number" value={form.secondary_purchase_price} onChange={(e) => setForm({ ...form, secondary_purchase_price: e.target.value === "" ? "" : Number(e.target.value) })} />
                      </Field>
                    </>
                  ) : <p className="text-xs text-muted sm:col-span-2">No secondary unit. Sales and purchases stay in {form.unit || "the stock unit"}.</p>}
                </div>
                {form.secondary_unit && form.unit ? <p className="mt-2 text-xs text-muted">{(() => {
                  const related = factorFromRelation(
                    form.unit,
                    form.secondary_unit,
                    Number(form.rel_left_qty) || 0,
                    form.rel_left_unit || form.secondary_unit,
                    Number(form.rel_right_qty) || 0,
                    form.rel_right_unit || form.unit,
                  );
                  return related.ok ? relationLabel(form.unit, form.secondary_unit, related.factor) : "Enter the conversion.";
                })()}</p> : null}
              </div>
            ) : null}
            {editing ? <p className="text-xs text-muted">Once this item has a stock movement, quantity, cost, unit and item type stay as they are. Sell price, name and a secondary unit can still change. Posted documents keep the conversion they were saved with.</p> : <p className="text-xs text-muted">Opening stock posts one stock receipt and one journal: debit Inventory, credit Opening Balance Equity. Opening stock stays in the stock unit.</p>}
        </FormDialog>
      )}
    </div>
  );
}
