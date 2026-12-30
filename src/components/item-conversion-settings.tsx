import { ResizableListTable } from "@/components/list-column-resize";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { listItemConversions, saveItemConversion } from "@/lib/server/item-units";
import { listItemUnits } from "@/lib/server/item-catalog";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { relationLabel } from "@/lib/item-units";

export function ItemConversionSettings() {
  const rows = useQuery({ queryKey: ["item-conversions"], queryFn: () => listItemConversions() });
  const units = useQuery({ queryKey: ["item-units"], queryFn: () => listItemUnits() });
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const [edit, setEdit] = useState<string>("");
  const [secondary, setSecondary] = useState("");
  const [leftQty, setLeftQty] = useState(1);
  const [leftUnit, setLeftUnit] = useState("");
  const [rightQty, setRightQty] = useState<number | "">("");
  const [rightUnit, setRightUnit] = useState("");
  const [salesUnit, setSalesUnit] = useState("");
  const [purchaseUnit, setPurchaseUnit] = useState("");
  const [salesPrice, setSalesPrice] = useState<number | "">("");
  const [purchasePrice, setPurchasePrice] = useState<number | "">("");

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (rows.data || []).filter((row) => {
      if (!needle) return true;
      return `${row.code} ${row.name} ${row.baseUnit} ${row.secondaryUnit} ${row.relation}`.toLowerCase().includes(needle);
    });
  }, [rows.data, q]);
  const current = (rows.data || []).find((row) => row.itemId === edit);

  function open(itemId: string) {
    const row = (rows.data || []).find((item) => item.itemId === itemId);
    if (!row) return;
    setErr("");
    setEdit(itemId);
    setSecondary(row.secondaryUnit || "");
    setLeftQty(1);
    if (row.factor && row.factor < 1 && row.secondaryUnit) {
      setLeftUnit(row.baseUnit);
      setRightUnit(row.secondaryUnit);
      setRightQty(Number((1 / row.factor).toFixed(6)));
    } else {
      setLeftUnit(row.secondaryUnit || "");
      setRightUnit(row.baseUnit);
      setRightQty(row.factor && row.factor > 0 ? row.factor : "");
    }
    setSalesUnit(row.defaultSalesUnit || row.baseUnit);
    setPurchaseUnit(row.defaultPurchaseUnit || row.baseUnit);
    setSalesPrice(row.salesPrice ?? "");
    setPurchasePrice(row.purchasePrice ?? "");
  }

  async function save() {
    if (!current) return;
    setErr("");
    try {
      await saveItemConversion({
        data: {
          itemId: current.itemId,
          secondaryUnit: secondary || "None",
          leftQty,
          leftUnit: leftUnit || secondary,
          rightQty: Number(rightQty),
          rightUnit: rightUnit || current.baseUnit,
          defaultSalesUnit: salesUnit || current.baseUnit,
          defaultPurchaseUnit: purchaseUnit || current.baseUnit,
          salesPrice: salesPrice === "" ? null : Number(salesPrice),
          purchasePrice: purchasePrice === "" ? null : Number(purchasePrice),
        },
      });
      setEdit("");
      await rows.refetch();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not save the conversion");
    }
  }

  const unitCodes = (units.data || []).filter((unit) => unit.isActive).map((unit) => unit.code);
  const summary = current && secondary
    ? relationLabel(current.baseUnit, secondary, leftUnit === current.baseUnit ? leftQty / Number(rightQty || 1) : Number(rightQty) / (leftQty || 1))
    : "";

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">Each item keeps its own pack size. None leaves the item on its stock unit. Changing a conversion does not rewrite stock or old documents. The stock unit stays locked when the item already has stock history.</p>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item, code or unit" />
      <div className="overflow-x-auto">
        <ResizableListTable listId="item-conversions" className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="py-1 pr-2">Code</th>
              <th className="py-1 pr-2">Item</th>
              <th className="py-1 pr-2">Stock unit</th>
              <th className="py-1 pr-2">Secondary</th>
              <th className="py-1 pr-2">Conversion</th>
              <th className="py-1 pr-2">Sales</th>
              <th className="py-1 pr-2">Purchase</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, 80).map((row) => (
              <tr key={row.itemId} className="border-t border-border">
                <td className="py-1.5 pr-2 font-mono text-xs">{row.code}</td>
                <td className="py-1.5 pr-2">{row.name}</td>
                <td className="py-1.5 pr-2">{row.baseUnit}</td>
                <td className="py-1.5 pr-2">{row.secondaryUnit || "None"}</td>
                <td className="py-1.5 pr-2">{row.relation || ""}</td>
                <td className="py-1.5 pr-2">{row.defaultSalesUnit}</td>
                <td className="py-1.5 pr-2">{row.defaultPurchaseUnit}</td>
                <td className="py-1.5 text-right"><button type="button" className="text-primary" onClick={() => open(row.itemId)}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </ResizableListTable>
      </div>
      {shown.length > 80 ? <p className="text-xs text-muted">Showing 80 of {shown.length}. Search to narrow the list.</p> : null}
      {current ? (
        <div className="grid gap-3 rounded border border-border p-3 sm:grid-cols-2">
          <p className="text-sm font-medium sm:col-span-2">{current.code} {current.name}. Stock unit {current.baseUnit}.</p>
          <Field label="Secondary unit">
            <Select value={secondary} onChange={(e) => { setSecondary(e.target.value); setLeftUnit(e.target.value); setRightUnit(current.baseUnit); }}>
              <option value="">None</option>
              {unitCodes.filter((code) => code !== current.baseUnit).map((code) => <option key={code} value={code}>{code}</option>)}
            </Select>
          </Field>
          {secondary ? (
            <Field label="Relation">
              <div className="flex items-center gap-1">
                <Input className="w-16" type="number" value={leftQty} onChange={(e) => setLeftQty(Number(e.target.value))} />
                <Select value={leftUnit || secondary} onChange={(e) => { setLeftUnit(e.target.value); setRightUnit(e.target.value === current.baseUnit ? secondary : current.baseUnit); }}>
                  <option value={current.baseUnit}>{current.baseUnit}</option>
                  <option value={secondary}>{secondary}</option>
                </Select>
                <span>=</span>
                <Input className="w-20" type="number" value={rightQty} onChange={(e) => setRightQty(e.target.value === "" ? "" : Number(e.target.value))} />
                <span className="text-xs text-muted">{rightUnit || current.baseUnit}</span>
              </div>
            </Field>
          ) : null}
          {summary ? <p className="text-xs text-muted sm:col-span-2">{summary}</p> : null}
          {secondary ? (
            <>
              <Field label="Default sales unit">
                <Select value={salesUnit || current.baseUnit} onChange={(e) => setSalesUnit(e.target.value)}>
                  <option value={current.baseUnit}>{current.baseUnit}</option>
                  <option value={secondary}>{secondary}</option>
                </Select>
              </Field>
              <Field label="Default purchase unit">
                <Select value={purchaseUnit || current.baseUnit} onChange={(e) => setPurchaseUnit(e.target.value)}>
                  <option value={current.baseUnit}>{current.baseUnit}</option>
                  <option value={secondary}>{secondary}</option>
                </Select>
              </Field>
              <Field label="Secondary sell price">
                <Input type="number" value={salesPrice} onChange={(e) => setSalesPrice(e.target.value === "" ? "" : Number(e.target.value))} />
              </Field>
              <Field label="Secondary purchase price">
                <Input type="number" value={purchasePrice} onChange={(e) => setPurchasePrice(e.target.value === "" ? "" : Number(e.target.value))} />
              </Field>
            </>
          ) : null}
          <div className="flex gap-2 sm:col-span-2">
            <Button type="button" onClick={() => void save()}>Save conversion</Button>
            <Button variant="secondary" type="button" onClick={() => setEdit("")}>Cancel</Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
