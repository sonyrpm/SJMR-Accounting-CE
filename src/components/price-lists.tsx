import { money } from "@/lib/money";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { confirmChoice } from "@/components/confirm-dialog";
import { Chips, ROW_BUTTON, ScreenHead, Tag, useAct, why } from "@/components/screen-parts";
import { Alert, Button, Card, Field, FormDialog, Input, Select } from "@/components/ui";
import { formatAmount } from "@/lib/amount-format";
import { LIST_NAME_MAX, pctWords } from "@/lib/price-lists";
import { deletePriceList, listPriceLists, priceListItems, savePriceList, setListPrice, type PriceListItem, type PriceListRow } from "@/lib/server/price-lists";
import { useApp } from "@/lib/use-app";
import { usePausedValue } from "@/lib/use-paused";

/** Fix 936: price lists on the left, the prices of the chosen list on the right. A price box saves when it is left. */
export function PriceListsScreen() {
  const { can } = useApp(), { act, busy, notes, errNote, setErr } = useAct("price-lists");
  const lists = useQuery({ queryKey: ["price-lists"], queryFn: () => listPriceLists() });
  const [chosen, setChosen] = useState(""), [edit, setEdit] = useState<PriceListRow | "new" | null>(null);
  const [q, setQ] = useState(""), find = usePausedValue(q), [own, setOwn] = useState<"all" | "own">("all"), [page, setPage] = useState(1);
  const all = lists.data || [], list = all.find((l) => l.id === chosen) || all[0];
  const items = useQuery({ queryKey: ["price-lists", "items", list?.id, find, own, page], enabled: Boolean(list), queryFn: () => priceListItems({ data: { id: list.id, q: find, own: own === "own", page } }), placeholderData: (old) => old });
  useEffect(() => setPage(1), [find, own, list?.id]);

  return (
    <div className="space-y-3" data-price-lists="">
      <ScreenHead title="Price lists" note="A list changes the price that is proposed on a new sales line. Saved documents never change.">
        {can("inventory", "add") ? <Button type="button" onClick={() => { setErr(""); setEdit("new"); }}>New price list</Button> : null}
      </ScreenHead>
      {notes}
      {lists.isError ? <Alert tone="danger">{why(lists.error, "The price lists could not be loaded.")}</Alert> : null}
      {!lists.isLoading && !all.length ? <Card className="text-sm text-muted">No price list yet. Make one, for example Dealers with 10% below the normal price, and choose it on the customers.</Card> : null}
      {list ? (
        <div className="grid gap-3 lg:grid-cols-[17rem_1fr] lg:items-start">
          <Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
            {all.map((l) => (
              <button key={l.id} type="button" aria-pressed={l.id === list.id} className={`flex min-h-14 w-full items-center justify-between gap-2 px-3 py-2 text-left ${l.id === list.id ? "bg-primary/10" : ""}`} onClick={() => setChosen(l.id)}>
                <span className="min-w-0"><span className="block break-words text-sm font-semibold">{l.name}</span><span className="text-xs text-muted">{pctWords(l.pct)}</span></span>
                {l.isActive ? <span className="whitespace-nowrap text-xs text-muted">{l.customers} {l.customers === 1 ? "customer" : "customers"}</span> : <Tag tone="quiet">Off</Tag>}
              </button>
            ))}
          </Card>
          <Card className="p-0 md:p-0">
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
              <h2 className="mr-auto font-semibold">{list.name} <span className="text-sm font-normal text-muted">· {pctWords(list.pct)}, {list.own} own {list.own === 1 ? "price" : "prices"}</span></h2>
              {can("inventory", "edit") ? <Button type="button" variant="secondary" className={ROW_BUTTON} onClick={() => { setErr(""); setEdit(list); }}>Change</Button> : null}
              {can("inventory", "delete") ? <Button type="button" variant="ghost" className={ROW_BUTTON} disabled={busy} onClick={async () => { if (await confirmChoice("Its own prices are removed too. Saved documents do not change.", { title: `Delete ${list.name}?`, confirmLabel: "Delete", cancelLabel: "Keep it", danger: true })) await act(() => deletePriceList({ data: { id: list.id } }), `${list.name} is deleted.`); }}>Delete</Button> : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <Input className="min-w-40 flex-1" aria-label="Search items" placeholder="Search code or name" value={q} onChange={(e) => setQ(e.target.value)} />
              <Chips value={own} onChange={setOwn} options={[{ id: "all", label: "All items" }, { id: "own", label: "Own price" }]} />
            </div>
            {items.isError ? <div className="px-3 pb-3"><Alert tone="danger">{why(items.error, "The items could not be loaded.")}</Alert></div> : null}
            <div className="hidden grid-cols-[1fr_7rem_7rem_9rem] gap-3 bg-sunken/60 px-3 py-1.5 text-xs font-semibold text-muted sm:grid"><span>Item</span><span className="text-right">Normal price</span><span className="text-right">This list</span><span className="text-right">Own price</span></div>
            <div className="divide-y divide-border">
              {(items.data?.rows || []).map((i) => <ItemRow key={`${list.id}-${i.id}`} item={i} list={list} readOnly={!can("inventory", "edit")} save={(price) => act(() => setListPrice({ data: { listId: list.id, itemId: i.id, price } }))} />)}
              {items.data && !items.data.rows.length ? <p className="px-3 py-3 text-sm text-muted">{own === "own" && !find ? "Every item follows the percentage of this list." : "No item found."}</p> : null}
            </div>
            {(items.data?.pages || 1) > 1 ? (
              <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2 text-sm">
                <Button type="button" variant="secondary" className={ROW_BUTTON} disabled={items.data!.page <= 1} onClick={() => setPage(items.data!.page - 1)}>Back</Button>
                <span className="text-muted">Page {items.data!.page} of {items.data!.pages} · {items.data!.total} items</span>
                <Button type="button" variant="secondary" className={ROW_BUTTON} disabled={items.data!.page >= items.data!.pages} onClick={() => setPage(items.data!.page + 1)}>Next</Button>
              </div>
            ) : null}
          </Card>
        </div>
      ) : null}
      {edit ? <ListDialog list={edit === "new" ? null : edit} all={all} busy={busy} onClose={() => setEdit(null)} onSave={async (d) => { const r = await act(() => savePriceList({ data: d }), `${d.name} is saved.`); if (r) { setChosen(r.id); setEdit(null); } }} notes={errNote} /> : null}
    </div>
  );
}

function ItemRow({ item, list, readOnly, save }: { item: PriceListItem; list: PriceListRow; readOnly: boolean; save: (price: string) => Promise<unknown> }) {
  const start = item.price === null ? "" : String(item.price), [value, setValue] = useState(start);
  useEffect(() => setValue(start), [start]);
  const now = item.price ?? money(item.normal * (1 + list.pct / 100));
  return (
    <div className="grid grid-cols-[1fr_8rem] items-center gap-x-3 px-3 py-1.5 text-sm sm:grid-cols-[1fr_7rem_7rem_9rem]" data-price-item={item.id}>
      <span className="min-w-0"><span className="block break-words">{item.name}</span><span className="text-xs text-muted">{[item.code, item.unit].filter(Boolean).join(" · ")}<span className="sm:hidden"> · normal {formatAmount(item.normal)} · now {formatAmount(now)}</span></span></span>
      <span className="hidden text-right tabular-nums text-muted sm:block">{formatAmount(item.normal)}</span>
      <span className="hidden text-right font-semibold tabular-nums sm:block">{formatAmount(now)}</span>
      <Input className="h-10 text-right" inputMode="decimal" aria-label={`Own price of ${item.name}`} placeholder="Follows the list" readOnly={readOnly} value={value} onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setValue(start); }}
        onBlur={() => { if (!readOnly && value.trim() !== start) void save(value).then((r) => { if (r === undefined) setValue(start); }); }} />
    </div>
  );
}

function ListDialog({ list, all, busy, onClose, onSave, notes }: { list: PriceListRow | null; all: PriceListRow[]; busy: boolean; onClose: () => void; onSave: (d: { id?: string; name: string; pct: number; isActive?: boolean; copyFrom?: string }) => Promise<void>; notes: React.ReactNode }) {
  const [name, setName] = useState(list?.name || ""), [way, setWay] = useState(list && list.pct > 0 ? "above" : "below"), [pct, setPct] = useState(list ? String(Math.abs(list.pct)) : "0"), [active, setActive] = useState(list?.isActive !== false), [copy, setCopy] = useState("");
  const n = Number(pct || 0), ready = name.trim() !== "" && Number.isFinite(n) && n >= 0;
  return (
    <FormDialog title={list ? `Change ${list.name}` : "New price list"} busy={busy} onClose={onClose} footer={<Button type="button" disabled={busy || !ready} onClick={() => void onSave({ ...(list ? { id: list.id, isActive: active } : { copyFrom: copy }), name: name.trim(), pct: way === "below" ? -n : n })}>Save</Button>}>
      <div className="space-y-4">
        {notes}
        <Field label="Name"><Input value={name} maxLength={LIST_NAME_MAX} placeholder="Dealers" onChange={(e) => setName(e.target.value)} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Percent"><Input inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /></Field>
          <Field label="Against the normal price"><Select value={way} onChange={(e) => setWay(e.target.value)}><option value="below">Below (cheaper)</option><option value="above">Above (dearer)</option></Select></Field>
        </div>
        <p className="text-xs text-muted">Items without an own price follow this percentage. Zero keeps the normal price.</p>
        {list ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> In use</label>
          : all.length ? <Field label="Copy the own prices of"><Select value={copy} onChange={(e) => setCopy(e.target.value)}><option value="">No list</option>{all.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field> : null}
      </div>
    </FormDialog>
  );
}
