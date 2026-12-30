import { ResizableListTable } from "@/components/list-column-resize";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  deleteItemCategory,
  deleteItemUnit,
  listItemCategories,
  listItemUnits,
  saveItemCategory,
  saveItemUnit,
} from "@/lib/server/item-catalog";
import { Alert, Button, Field, Input } from "@/components/ui";
import { ScopeCard } from "@/components/scope-card";
import { SettingRow } from "@/components/setting-row";
import { RowMenu } from "@/components/row-menu";
import { useApp } from "@/lib/use-app";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { ItemConversionSettings } from "@/components/item-conversion-settings";

type Cat = { id: string; name: string; prefix: string; isActive: boolean; itemCount: number };
type Unit = { id: string; name: string; code: string; isActive: boolean; itemCount: number };

export function InventoryCatalogSettings() {
  const { can, settings } = useApp();
  const allowDelete = rowDeleteAllowed(can, settings, "settings");
  const cats = useQuery({ queryKey: ["item-categories"], queryFn: () => listItemCategories() });
  const units = useQuery({ queryKey: ["item-units"], queryFn: () => listItemUnits() });
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<"" | "categories" | "units" | "conversions">("");
  const toggle = (list: typeof open, label: string) => (
    <Button type="button" variant="secondary" aria-expanded={open === list} aria-label={`${open === list ? "Close" : "Open"} list: ${label}`} onClick={() => { setErr(""); setOpen(open === list ? "" : list); }}>{open === list ? "Close list" : "Open list"}</Button>
  );
  const active = (rows: { isActive: boolean }[] | undefined) => (rows ? `${rows.filter((row) => row.isActive).length} active` : "");
  const [catForm, setCatForm] = useState({ id: "", name: "", prefix: "", isActive: true });
  const [unitForm, setUnitForm] = useState({ id: "", name: "", code: "", isActive: true });

  const reload = () => {
    void cats.refetch();
    void units.refetch();
  };

  return (
    <ScopeCard id="item-lists" title="Categories and units" scope="company">
      {err ? <Alert tone="danger">{err}</Alert> : null}
      <SettingRow title="Item categories" hint={active(cats.data)}>{toggle("categories", "Item categories")}</SettingRow>
      {open === "categories" ? <div className="py-3">
        <p className="mt-1 text-xs text-muted">New item codes use the category prefix, for example EL-0001. The prefix cannot be changed after the category is created. An inactive category stays on old items and is hidden from new items.</p>
        <div className="mt-3 overflow-x-auto">
          <ResizableListTable listId="inventory-categories" className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="py-1 pr-3">Name</th>
                <th className="py-1 pr-3">Prefix</th>
                <th className="py-1 pr-3">Items</th>
                <th className="py-1 pr-3">Active</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(cats.data || []).map((c: Cat) => (
                <tr key={c.id} className="border-t border-border">
                  <td className="py-1.5 pr-3">{c.name}</td>
                  <td className="py-1.5 pr-3 font-mono text-xs">{c.prefix}</td>
                  <td className="py-1.5 pr-3">{c.itemCount}</td>
                  <td className="py-1.5 pr-3">{c.isActive ? "Yes" : "No"}</td>
                  <td className="py-1.5 text-right whitespace-nowrap">
                    <RowMenu
                      label={`Actions for category ${c.name}`}
                      items={[
                        { key: "edit", label: "Edit", onSelect: () => { setErr(""); setCatForm({ id: c.id, name: c.name, prefix: c.prefix, isActive: c.isActive }); } },
                        allowDelete ? { key: "del", label: "Delete", destructive: true, onSelect: async () => {
                          setErr("");
                          try {
                            await deleteItemCategory({ data: { id: c.id } });
                            if (catForm.id === c.id) setCatForm({ id: "", name: "", prefix: "", isActive: true });
                            reload();
                          } catch (e) {
                            setErr(e instanceof Error ? e.message : "Could not delete category");
                          }
                        } } : null,
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </ResizableListTable>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Category name">
            <Input value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} />
          </Field>
          <Field label="Prefix">
            <Input value={catForm.prefix} disabled={Boolean(catForm.id)} maxLength={4} onChange={(e) => setCatForm({ ...catForm, prefix: e.target.value.toUpperCase() })} placeholder="EL" />
          </Field>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={catForm.isActive} onChange={(e) => setCatForm({ ...catForm, isActive: e.target.checked })} />
            Active
          </label>
          {catForm.id ? <p className="text-xs text-muted sm:col-span-2">Prefix is locked so existing item codes stay the same.</p> : null}
        </div>
        <div className="mt-2 flex gap-2">
          <Button type="button" onClick={async () => {
            setErr("");
            try {
              await saveItemCategory({ data: { id: catForm.id || undefined, name: catForm.name, prefix: catForm.prefix, isActive: catForm.isActive } });
              setCatForm({ id: "", name: "", prefix: "", isActive: true });
              reload();
            } catch (e) {
              setErr(e instanceof Error ? e.message : "Could not save category");
            }
          }}>{catForm.id ? "Update category" : "Add category"}</Button>
          {catForm.id ? <Button variant="secondary" type="button" onClick={() => setCatForm({ id: "", name: "", prefix: "", isActive: true })}>Cancel</Button> : null}
        </div>
      </div> : null}
      <SettingRow title="Units" hint={active(units.data)}>{toggle("units", "Units")}</SettingRow>
      {open === "units" ? <div className="py-3">
        <p className="mt-1 text-xs text-muted">Short codes are 2 to 5 letters. If you change a short code, saved documents keep the code they were printed with. New documents use the new code. An inactive unit is hidden from new items.</p>
        <div className="mt-3 overflow-x-auto">
          <ResizableListTable listId="inventory-subcategories" className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="py-1 pr-3">Name</th>
                <th className="py-1 pr-3">Code</th>
                <th className="py-1 pr-3">Items</th>
                <th className="py-1 pr-3">Active</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(units.data || []).map((u: Unit) => (
                <tr key={u.id} className="border-t border-border">
                  <td className="py-1.5 pr-3">{u.name}</td>
                  <td className="py-1.5 pr-3 font-mono text-xs">{u.code}</td>
                  <td className="py-1.5 pr-3">{u.itemCount}</td>
                  <td className="py-1.5 pr-3">{u.isActive ? "Yes" : "No"}</td>
                  <td className="py-1.5 text-right whitespace-nowrap">
                    <RowMenu
                      label={`Actions for unit ${u.code}`}
                      items={[
                        { key: "edit", label: "Edit", onSelect: () => { setErr(""); setUnitForm({ id: u.id, name: u.name, code: u.code, isActive: u.isActive }); } },
                        allowDelete ? { key: "del", label: "Delete", destructive: true, onSelect: async () => {
                          setErr("");
                          try {
                            await deleteItemUnit({ data: { id: u.id } });
                            if (unitForm.id === u.id) setUnitForm({ id: "", name: "", code: "", isActive: true });
                            reload();
                          } catch (e) {
                            setErr(e instanceof Error ? e.message : "Could not delete unit");
                          }
                        } } : null,
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </ResizableListTable>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Unit name">
            <Input value={unitForm.name} onChange={(e) => setUnitForm({ ...unitForm, name: e.target.value })} />
          </Field>
          <Field label="Short code">
            <Input value={unitForm.code} maxLength={5} onChange={(e) => setUnitForm({ ...unitForm, code: e.target.value.toUpperCase() })} placeholder="PCS" />
          </Field>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={unitForm.isActive} onChange={(e) => setUnitForm({ ...unitForm, isActive: e.target.checked })} />
            Active
          </label>
        </div>
        <div className="mt-2 flex gap-2">
          <Button type="button" onClick={async () => {
            setErr("");
            try {
              await saveItemUnit({ data: { id: unitForm.id || undefined, name: unitForm.name, code: unitForm.code, isActive: unitForm.isActive } });
              setUnitForm({ id: "", name: "", code: "", isActive: true });
              reload();
            } catch (e) {
              setErr(e instanceof Error ? e.message : "Could not save unit");
            }
          }}>{unitForm.id ? "Update unit" : "Add unit"}</Button>
          {unitForm.id ? <Button variant="secondary" type="button" onClick={() => setUnitForm({ id: "", name: "", code: "", isActive: true })}>Cancel</Button> : null}
        </div>
      </div> : null}
      <SettingRow title="Second units and conversions" hint="Pack size of an item, for example 1 carton = 12 pieces.">{toggle("conversions", "Second units and conversions")}</SettingRow>
      {open === "conversions" ? <div className="py-3"><ItemConversionSettings /></div> : null}
    </ScopeCard>
  );
}
