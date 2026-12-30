import { QuotationPdfOptions } from "./quotation-pdf-options";
import { quotationPdfOptions } from "@/lib/quotation-pdf-options";
import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { InvoiceFormState, Line, ItemOpt } from "./invoice-form";
import { Button, Card, Field, Input, Textarea } from "./ui";
import { SearchSelect } from "./search-select";
import { LineUnitSelect } from "./line-unit";
import { quotationSamples, sampleQuotationDetails } from "@/lib/quotation-samples";
import { quotationDetails, type QuotationTextField } from "@/lib/quotation";
import { nid } from "@/lib/ids";
import { formatCurrency } from "@/lib/utils";
import { switchKeepingPhysical } from "@/lib/item-units";
import { inclKeepsGross, rateShown } from "@/lib/incl-vat";

type Props = {
  savedId?: string;
  form: InvoiceFormState; setForm: Dispatch<SetStateAction<InvoiceFormState>>;
  customer: ReactNode; fields: ReactNode; taxes: ReactNode; configuration?: ReactNode;
  searchItems?: ItemOpt[]; onSearch?: (query: string) => void; searching?: boolean;
  catalog: ItemOpt[]; pickItem: (id: string, item: ItemOpt) => Promise<void>;
  updateLine: (id: string, patch: Partial<Line>) => void; commitRate: (id: string) => void; toggleInclusive: (id: string, on: boolean) => void;
  rates: { id: string; name: string; rate: number }[];
  totals: { subtotal: number; vatAmount: number; totalAmount: number };
};

export function QuotationProfessionalForm({ savedId, form, setForm, customer, fields, taxes, configuration, catalog, searchItems, onSearch, searching, pickItem, updateLine, commitRate, toggleInclusive, rates, totals }: Props) {
  const [tab, setTab] = useState("details");
  const [sampleId, setSampleId] = useState("");
  const [replaceItems, setReplaceItems] = useState(false);
  const [sampleMessage, setSampleMessage] = useState("");
  const [linking, setLinking] = useState<string[]>([]);
  const [error, setError] = useState("");
  const details = quotationDetails(form.quotation);
  const textField = (key: QuotationTextField, label: string, rows = 3) => <Field key={key} label={label}><Textarea aria-label={label} rows={rows} value={details[key]} maxLength={key === "subject" || key === "siteLocation" ? 500 : 20000} onChange={(e) => setForm((p) => ({ ...p, quotation: { ...quotationDetails(p.quotation), [key]: e.target.value } }))} /></Field>;
  const move = (index: number, step: number) => setForm((p) => {
    const items = [...p.items];
    [items[index], items[index + step]] = [items[index + step], items[index]];
    return { ...p, items };
  });
  return <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_280px]" data-professional-quotation="1">
    <div className="min-w-0 space-y-4">
      <Card className="space-y-3"><h2 className="font-semibold">Start with a sample</h2><p className="text-sm text-muted">Editable descriptions and terms. Prices stay yours. Only one item description is needed to save a draft.</p><div className="flex flex-wrap gap-2"><select aria-label="Quotation sample" className="min-w-0 flex-1 rounded-lg border border-border bg-white p-2" value={sampleId} onChange={e => setSampleId(e.target.value)}><option value="">Choose a sample…</option>{quotationSamples().map(sample => <option key={sample.id} value={sample.id}>{sample.label}</option>)}</select><Button type="button" disabled={!sampleId} onClick={() => {
          const sample = quotationSamples().find(s => s.id === sampleId);
          if (!sample) return;
          setForm(p => ({ ...p, quotation: sampleQuotationDetails(p.quotation, sample), paymentTerms: sample.terms || p.paymentTerms,
            items: replaceItems || p.items.every(i => !i.description.trim()) ? [{id: nid(), description: sample.description, extraDesc: sample.specification, quantity: 1, unitCode: "SET", unitPrice: 0, amount: 0, vatAmount: 0}] : p.items }));
          setSampleMessage("Sample applied. Review the specification, terms and prices before sending.");
        }}>Use sample</Button></div>{form.items.some(i => i.description.trim()) ? <label className="flex gap-2 text-sm"><input type="checkbox" checked={replaceItems} onChange={e => setReplaceItems(e.target.checked)} />Replace current lines with the sample (resets their prices)</label> : null}{sampleMessage ? <p role="status" className="text-sm text-primary">{sampleMessage}</p> : null}</Card>
      <Card><h2 className="mb-2 text-lg font-semibold">Customer & quotation details</h2><p className="mb-3 text-sm text-muted">Optional while drafting. Add the customer and validity before sending.</p>{customer}<div className="mt-4 grid gap-3 sm:grid-cols-3">{fields}</div></Card>
      {configuration}
      <Card>
        <h2 className="text-lg font-semibold">Items & specifications</h2><p className="mb-4 text-sm text-muted">Selected inventory names print first, followed by your description and specifications. Free-text lines do not create inventory records.</p>
        {error ? <p className="mb-3 text-sm text-danger" role="alert">{error}</p> : null}
        <div className="space-y-4">{form.items.map((line, index) => <section key={line.id} className="min-w-0 rounded-xl border border-border p-3" data-quotation-line={index + 1}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><strong>Line {index + 1}</strong><div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={index === 0} aria-label={`Move line ${index + 1} up`} onClick={() => move(index, -1)}>↑</Button><Button type="button" variant="secondary" disabled={index === form.items.length - 1} aria-label={`Move line ${index + 1} down`} onClick={() => move(index, 1)}>↓</Button>
            <Button type="button" variant="secondary" onClick={() => setForm((p) => ({ ...p, items: [...p.items.slice(0, index + 1), { ...line, id: nid() }, ...p.items.slice(index + 1)] }))}>Duplicate</Button><Button type="button" variant="secondary" disabled={form.items.length === 1} onClick={() => setForm((p) => ({ ...p, items: p.items.filter((it) => it.id !== line.id) }))}>Remove</Button>
          </div></div>
          <div className="mb-3 flex flex-wrap items-center gap-3"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(line.itemId || linking.includes(line.id))} onChange={(e) => {
            if (e.target.checked) setLinking((p) => [...p, line.id]);
            else { setLinking((p) => p.filter((id) => id !== line.id)); updateLine(line.id, { itemId: null, unitFactor: 1 }); }
          }} />Use an existing inventory / service item</label></div>
          {line.itemId || linking.includes(line.id) ? <div className="mb-3"><SearchSelect items={searchItems ?? catalog} onSearch={onSearch} searching={searching} value={line.itemId || ""} displayValue={line.itemId ? line.description : undefined} getLabel={(it) => it.sales_description || it.name} getCode={(it) => it.code || ""} placeholder="Select an existing item (optional)" onChange={(id, item) => {
            if (!id || !item) { updateLine(line.id, { itemId: null, unitFactor: 1 }); return; }
            setError(""); void pickItem(line.id, item).catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not select item"));
          }} /></div> : null}
          <div className="space-y-3"><Field label={`Description · line ${index + 1}`}><Textarea aria-label={`Description · line ${index + 1}`} rows={2} value={line.description} maxLength={20000} onChange={(e) => updateLine(line.id, { description: e.target.value })} /></Field><details><summary className="cursor-pointer text-sm text-primary">Specifications · optional</summary><Field label={`Specifications · line ${index + 1}`}><Textarea aria-label={`Specifications · line ${index + 1}`} rows={3} value={line.extraDesc || ""} maxLength={30000} placeholder="Model, material, dimensions, inclusions…" onChange={(e) => updateLine(line.id, { extraDesc: e.target.value })} /></Field></details></div>
          <div className="mt-3 grid grid-cols-2 items-start gap-3 sm:grid-cols-4">
            <Field label="Quantity"><Input type="number" min="0.0001" step="any" value={line.quantity} onChange={(e) => updateLine(line.id, { quantity: Number(e.target.value) })} /></Field>
            <div data-missing-unit={line.description.trim() && !line.unitCode ? "" : undefined}><Field label="Unit (optional)">{line.itemId ? <LineUnitSelect item={catalog.find((item) => item.id === line.itemId)} value={line.unitCode || ""} onPick={(unit, factor) => {
              const switched = switchKeepingPhysical(line.quantity, line.unitPrice, line.unitFactor || 1, factor);
              if (switched.ok) updateLine(line.id, { unitCode: unit, unitFactor: factor, quantity: switched.quantity, unitPrice: switched.unitPrice });
            }} /> : <Input value={line.unitCode || ""} maxLength={30} onChange={(e) => updateLine(line.id, { unitCode: e.target.value })} />}</Field></div>
            <Field label="Rate"><Input data-line-field="price" type="number" min="0" step="any" value={rateShown(line.unitPrice, !inclKeepsGross() && Boolean(line.inclTick) && !line.inclDirty)} onBlur={() => commitRate(line.id)} onChange={(e) => updateLine(line.id, { unitPrice: Number(e.target.value), ...(line.inclTick ? { inclDirty: true } : {}) })} /></Field>
            <Field label="Tax"><select className="w-full rounded-lg border border-border bg-white p-2 text-sm" value={line.taxManual && line.taxRateId ? line.taxRateId : form.taxRateId} onChange={(e) => updateLine(line.id, { taxRateId: e.target.value, taxManual: e.target.value !== form.taxRateId })}>{rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
          </div>
          <div className="mt-3 flex flex-wrap justify-between gap-2 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={Boolean(line.priceIncludesVat || line.inclTick)} onChange={(e) => toggleInclusive(line.id, e.target.checked)} />Rate includes tax</label><strong>{formatCurrency(line.amount)}</strong></div>
        </section>)}</div>
        <Button className="mt-4" type="button" variant="secondary" onClick={() => setForm((p) => ({ ...p, items: [...p.items, { id: nid(), description: "", extraDesc: "", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0 }] }))}>+ Add line</Button>
      </Card>
      <Card><details><summary className="cursor-pointer font-semibold">Scope, terms & internal notes · optional</summary>
        <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Quotation sections">{[["details", "Details & scope"], ["terms", "Commercial terms"], ["notes", "Internal notes"]].map(([key, label]) => <Button key={key} type="button" variant={tab === key ? "primary" : "secondary"} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</Button>)}</div>
        {tab === "details" ? <div className="space-y-3">{textField("subject", "Subject", 2)}{textField("siteLocation", "Site / project", 2)}{textField("introduction", "Introduction")}{textField("scopeNotes", "Scope of work")}</div> : null}
        {tab === "terms" ? <div className="space-y-3"><p className="text-sm text-muted">Only enter commercial terms agreed for this quotation. Blank sections are omitted from exports.</p><Field label="Payment terms"><Textarea rows={3} value={form.paymentTerms} onChange={(e) => setForm((p) => ({ ...p, paymentTerms: e.target.value }))} /></Field>{textField("deliveryTerms", "Delivery / completion")}{textField("warrantyTerms", "Warranty")}{textField("exclusions", "Exclusions")}{textField("additionalTerms", "Additional terms")}<Field label="Prepared by"><Input value={form.salesPerson} onChange={(e) => setForm((p) => ({ ...p, salesPerson: e.target.value }))} /></Field></div> : null}
        {tab === "notes" ? <Field label="Internal notes · never printed or exported"><Textarea rows={5} value={form.notes} onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))} /></Field> : null}
      </details></Card>
    </div>
    <aside className="space-y-4 xl:sticky xl:top-24">
      <Card><h2 className="mb-4 font-semibold">Quotation summary</h2><div className="space-y-3 text-sm"><div className="flex justify-between"><span>Subtotal</span><b>{formatCurrency(totals.subtotal)}</b></div><Field label="Discount"><Input type="number" min="0" step="any" value={form.discount} onChange={(e) => setForm((p) => ({ ...p, discount: Number(e.target.value) }))} /></Field>{form.discount ? <div className="flex justify-between"><span>Taxable amount</span><b>{formatCurrency(totals.subtotal - form.discount)}</b></div> : null}{taxes}<div className="flex justify-between"><span>Tax</span><b>{formatCurrency(totals.vatAmount)}</b></div><div className="flex justify-between border-t border-border pt-3 text-lg"><span>Grand total</span><b>{formatCurrency(totals.totalAmount)}</b></div></div></Card>
      <Card><h2 className="mb-3 font-semibold">Document output</h2><QuotationPdfOptions value={quotationPdfOptions(details.pdfOptions,details.pdfLetterhead)} savedId={savedId} onChange={pdfOptions=>setForm(p=>({...p,quotation:{...quotationDetails(p.quotation),pdfOptions,pdfLetterhead:pdfOptions.mode!=="newcw"}}))}/><p className="mt-3 text-sm text-muted">Word and Excel always leave blank space for letterhead. Save before exporting. Editing an exported file does not change SJMR.</p></Card>
    </aside>
  </div>;
}
