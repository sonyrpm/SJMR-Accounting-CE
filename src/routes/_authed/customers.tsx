import { listPriceLists } from "@/lib/server/price-lists";
import { pctWords } from "@/lib/price-lists";
import { TaxDefaultField } from "@/components/tax-default-field";
import { TaxFreeFieldset } from "@/components/tax-free-fields";
import { Money } from "@/components/money";
import { readPartyDetails } from "@/lib/party-details";
import { PartyDetailsFields } from "@/components/party-details-fields";
import { PartyTreatmentField } from "@/components/party-treatment-field";
import { PartyTermsFields, emptyPartyTerms, partyTermsForm } from "@/components/party-terms-field";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { loadIfChanged } from "@/lib/party-stamp";
import { ArrowLeft, Download, Plus, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { customersStamp, deleteCustomer, exportTable, listCustomers, saveCustomer } from "@/lib/server/masters";
import { listPlaces, type PlaceRow } from "@/lib/server/places";
import { packFeatures } from "@/lib/tax/party-tax";
import { sendCustomerWhatsApp } from "@/lib/server/whatsapp";
import { WhatsAppSendMeButton } from "@/components/whatsapp-send";
import { downloadExcel } from "@/lib/report-export";
import type { Customer } from "@/lib/types";
import { fieldsText, partyFields } from "@/lib/list-search";
import { useApp } from "@/lib/use-app";
import { isModuleEnabled } from "@/lib/module-flags";
import { Alert, Button, Card, FormDialog, Field, Input, Select, Textarea } from "@/components/ui";
import { askHiSecPin, confirmHiSecDelete } from "@/lib/hi-sec";
import { ExcelExportButton } from "@/components/excel-export-button";
import { PartyImportPanel } from "@/components/party-import-panel";
import { MasterList } from "@/components/master-list";
import { PartyBulkTools } from "@/components/bulk-parties";
import { GstinVerify } from "@/components/gstin-verify";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import { openAppPath, openAppPathReported } from "@/lib/doc-window";
import { getNextCode, isManualPartyNumbering } from "@/lib/party-code";
import { compareBalanceHigh } from "@/lib/party-list-order";
import { childSearchFlag } from "@/lib/ui-prefs";

export const Route = createFileRoute("/_authed/customers")({
  validateSearch: (search: Record<string, unknown>): { create?: true; name?: string; import?: true; child?: "1" } => ({ create: search.create === "1" || search.create === 1 || search.create === true ? true : undefined, name: typeof search.name === "string" ? search.name.slice(0, 1000) : undefined, import: search.import === "1" || search.import === 1 || search.import === true ? true : undefined, child: childSearchFlag(search.child) }),
  component: Page,
});

const empty = {
  party_details: readPartyDetails(), customer_code: "", name: "", name_ar: "", phone1: "", phone2: "", fax: "", email: "", address: "", trn: "", notes: "",
  whatsapp_number: "", whatsapp_enabled: false, whatsapp_auto: false, place_of_supply_id: "", city: "", pincode: "", tax_treatment: "", buyer_type: "", price_list_id: "", no_reminders: false, tax_free: false, tax_free_cert: "", tax_free_until: "",
  ...emptyPartyTerms,
};

function Page() {
  const { can, settings, staff } = useApp();
  const priceLists = useQuery({ queryKey: ["price-lists"], enabled: settings?.price_lists_on === true, queryFn: () => listPriceLists() }); // Fix 936
  // Fix 713: the full list is loaded again only when a customer changed
  const list = useQuery({ queryKey: ["customers"], queryFn: () => loadIfChanged("customers", () => customersStamp(), () => listCustomers({ data: { q: "" } })) });
  // Fix 282: bulk edit (tick rows, then Bulk edit). Needs the Edit tick of this list and the Bulk edit tick in Users.
  const [bulkSelected, setBulkSelected] = useState<Set<string>>(new Set());
  const [bulkOnly, setBulkOnly] = useState(false);
  const canBulk = can("customers", "edit") && can("bulkEdit", "view");
  const [form, setForm] = useState(empty);
  const [editId, setEditId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const createRequested = Route.useSearch().create;
  const createName = Route.useSearch().name;
  const importOpen = Route.useSearch().import && (staff?.role === "ADMIN" || staff?.role === "SUPERADMIN");
  const createHandled = useRef(false);
  const canCreate = can("customers", "add");
  useEffect(() => {
    if (!createRequested) { createHandled.current = false; return; }
    if (!canCreate || createHandled.current) return;
    createHandled.current = true;
    setEditId(null); setForm({ ...empty, name: createName || "" }); setErr(""); setOpen(true);
  }, [createRequested, createName, canCreate]);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [msg, setMsg] = useState("");
  const [openErr, setOpenErr] = useState("");
  const [waOpen, setWaOpen] = useState(false);
  const [waText, setWaText] = useState("");
  const [places, setPlaces] = useState<PlaceRow[]>([]);
  const features = packFeatures("");
  // Fix 941: everything saved about a customer can be searched
  const placeNames = useMemo(() => new Map(places.map((place) => [place.id, place.name])), [places]);
  const fieldsOf = useCallback((row: Customer) => partyFields(row, placeNames.get(row.place_of_supply_id || ""), true), [placeNames]);
  const autoNew = open && !editId && !isManualPartyNumbering(settings?.customer_numbering);
  const previewCode = autoNew && form.name.trim()
    ? getNextCode(form.name, "C", (list.data || []).map((c) => c.customer_code))
    : "";
  const codeValue = autoNew ? previewCode : form.customer_code;

  useEffect(() => {
    // Fix 941: read at the start as well, so the list can be searched by emirate / state
    void listPlaces().then(setPlaces).catch(() => setPlaces([]));
  }, [open]);

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true; setSaving(true);
    setErr("");
    try {
      await saveCustomer({ data: { ...form, customer_code: codeValue, id: editId || undefined } });
      setOpen(false);
      list.refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Save failed");
    } finally { savingRef.current = false; setSaving(false); }
  };

  if (importOpen) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <Link to="/customers" className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-primary hover:underline" onClick={() => void list.refetch()}><ArrowLeft aria-hidden="true" className="h-4 w-4" /> Back to the list</Link>
        <PartyImportPanel side="customer" />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Customers</h1>
        <div className="flex flex-wrap gap-2">
          <ExcelExportButton screen="customers" />
          {settings?.show_import_export !== false ? (
            <>
          <Button variant="secondary" type="button" onClick={async () => {
            let hiSecPin = "";
            if (staff?.role === "ADMIN") {
              const pin = await askHiSecPin("Enter the Hi-Sec PIN to export this list.");
              if (!pin) return;
              hiSecPin = pin;
            }
            const data = await exportTable({ data: { table: "customers", hiSecPin } });
            await downloadExcel("customers", [{ name: "Customers", headers: data.headers, rows: data.rows as never[][] }]);
          }}><Download className="h-4 w-4" /> Export to Excel</Button>
            </>
          ) : null}
          {can("customers", "add") && (
            <>
              {/* CE Fix 9: the import opens in this screen, for administrators. No switch: the free edition has no Developer page. */}
              {staff?.role === "ADMIN" || staff?.role === "SUPERADMIN" ? (
                <Link to="/customers" search={{ import: true }} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border-strong bg-surface px-3.5 text-sm font-medium hover:bg-sunken"><Upload className="h-4 w-4" /> Import</Link>
              ) : null}
              <Button type="button" onClick={() => { setEditId(null); setForm(empty); setOpen(true); }}><Plus className="h-4 w-4" /> New</Button>
            </>
          )}
        </div>
      </div>
      {openErr ? <Alert tone="danger">{openErr}</Alert> : null}
      {msg && <Alert tone="success">{msg}</Alert>}
      {canBulk ? (
        <PartyBulkTools
          side="customer"
          rows={(list.data || []).map((r) => ({ ...r, code: r.customer_code }))}
          selected={bulkSelected}
          onSelected={setBulkSelected}
          onlySelected={bulkOnly}
          onOnlySelected={setBulkOnly}
          role={staff?.role}
          taxIdLabel={features.taxIdLabel}
          onChanged={() => void list.refetch()}
        />
      ) : null}
      <MasterList
        listId="customers"
        defaultSort={compareBalanceHigh}
        phone={{
          name: (c) => c.name,
          balance: (c) => Number(c.balance) || 0,
          line: (c) => [c.customer_code, c.phone1].filter(Boolean).join(" · "),
          owes: "OWES YOU",
          credit: "CREDIT",
          owingLabel: "To collect",
          noun: { one: "customer", many: "customers" },
          amount: (c) => <Money value={c.balance} />,
          order: compareBalanceHigh,
        }}
        selection={canBulk ? { selected: bulkSelected, onChange: setBulkSelected } : undefined}
        rows={(list.data || []).filter((r) => !bulkOnly || bulkSelected.has(r.id))}
        placeholder="Search name, code, city, address, phone"
        searchOf={(c) => fieldsText(fieldsOf(c))}
        fieldsOf={fieldsOf}
        columns={[
          { key: "code", label: "Code", pt: 68, minPt: 52, maxPt: 120, kind: "doc", plain: (c) => c.customer_code, sort: (c) => c.customer_code, render: (c) => <span className="font-mono text-xs">{c.customer_code}</span> },
          { key: "name", label: "Name", flex: true, lock: true, pt: 240, minPt: 160, plain: (c) => c.name, sort: (c) => c.name, render: (c) => c.name },
          { key: "phone", label: "Phone", pt: 96, minPt: 72, maxPt: 140, plain: (c) => c.phone1 || "", sort: (c) => c.phone1 || "", render: (c) => <span className="text-muted">{c.phone1}</span> },
          { key: "city", label: "City", hidden: true, pt: 90, plain: (c) => c.city || "", sort: (c) => c.city || "", render: (c) => <span className="text-muted">{c.city || ""}</span> },
          { key: "address", label: "Address", hidden: true, pt: 200, plain: (c) => c.address || "", sort: (c) => c.address || "", render: (c) => <span className="text-muted">{c.address || ""}</span> },
          { key: "email", label: "Email", hidden: true, pt: 160, plain: (c) => c.email || "", sort: (c) => c.email || "", render: (c) => <span className="text-muted">{c.email || ""}</span> },
          { key: "trn", label: features.taxIdLabel, hidden: true, pt: 120, plain: (c) => c.trn || "", sort: (c) => c.trn || "", render: (c) => <span className="text-muted">{c.trn || ""}</span> },
          { key: "balance", label: "Balance", align: "right", pt: 84, minPt: 72, maxPt: 120, plain: (c) => String(c.balance ?? ""), sort: (c) => Number(c.balance) || 0, render: (c) => <Money value={c.balance} /> },
          { key: "act", label: "Actions", lock: true, pt: 120, minPt: 60, maxPt: 320, render: (c) => (
            <RowMenu
              label={`Actions for customer ${c.customer_code}`}
              items={[
                { key: "rcpt", label: "Receipt", onSelect: () => openAppPath(`/receipts/new?customerId=${encodeURIComponent(c.id)}`, `sjmr_rcptnew_${c.id}`, "New receipt", true) },
                can("customers", "edit")
                  ? { key: "edit", label: "Edit", onSelect: () => { setEditId(c.id); setForm({ party_details: readPartyDetails(c.party_details), customer_code: c.customer_code, name: c.name, name_ar: c.name_ar || "", phone1: c.phone1 || "", phone2: c.phone2 || "", fax: c.fax || "", email: c.email || "", address: c.address || "", trn: c.trn || "", notes: c.notes || "", whatsapp_number: c.whatsapp_number || "", whatsapp_enabled: c.whatsapp_enabled, whatsapp_auto: c.whatsapp_auto, place_of_supply_id: c.place_of_supply_id || "", city: c.city || "", pincode: c.pincode || "", tax_treatment: c.tax_treatment || "", buyer_type: c.buyer_type || "", price_list_id: c.price_list_id || "", no_reminders: c.no_reminders === true, tax_free: c.tax_free === true, tax_free_cert: c.tax_free_cert || "", tax_free_until: c.tax_free_until || "", ...partyTermsForm(c) }); setOpen(true); } }
                  : null,
                { key: "stmt", label: "Customer Statement", onSelect: () => openAppPath(`/reports?tab=cust&customer=${encodeURIComponent(c.id)}`, `sjmr_stmt_${c.id}`, "Customer statement", true) },
                { key: "ih", label: "Invoice History", onSelect: () => void openAppPathReported(`/invoices?customerId=${encodeURIComponent(c.id)}&view=history`, `sjmr_ih_${c.id}`, "Invoice history", setOpenErr) },
                { key: "rh", label: "Receipt History", onSelect: () => void openAppPathReported(`/receipts?customerId=${encodeURIComponent(c.id)}&view=history`, `sjmr_rh_${c.id}`, "Receipt history", setOpenErr) },
                rowDeleteAllowed(can, settings, "customers")
                  ? { key: "del", label: "Delete", destructive: true, onSelect: async () => { const pin = await confirmHiSecDelete("Delete customer?"); if (pin) { await deleteCustomer({ data: { id: c.id, hiSecPin: pin } }); list.refetch(); } } }
                  : null,
              ]}
            />
          ) },
        ]}
      />
      {open && (
        <FormDialog title={editId ? "Edit customer" : "New customer"} busy={saving} onClose={() => { if (!savingRef.current) setOpen(false); }} footer={<>

              {editId && can("whatsapp", "add") && isModuleEnabled(settings?.module_flags, "whatsapp") && settings?.wa_user_enabled !== false && settings?.wa_btn_customer !== false ? (
                <Button variant="secondary" type="button" onClick={() => { setWaText(""); setWaOpen(true); }}>WhatsApp</Button>
              ) : null}
              {editId ? <WhatsAppSendMeButton docType="customer" docId={editId} docNo={form.customer_code} partyName={form.name} /> : null}
              <Button variant="secondary" type="button" disabled={saving} onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="button" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save"}</Button>

        </>}>

            {err && <Alert tone="danger">{err}</Alert>}
            <p className="mb-3 text-xs text-muted">Only name is required to save. Other details may be completed later.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={autoNew ? "Code (automatic)" : "Code"}>
                <Input value={codeValue} readOnly={autoNew} placeholder={autoNew ? "Type the name" : "Optional; generated if blank"} onChange={(e) => setForm({ ...form, customer_code: e.target.value })} />
              </Field>
              <Field label="Name (required)"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              {autoNew ? <p className="sm:col-span-2 text-xs text-muted">The code follows the name (for example CS001). Existing customers keep their codes.</p> : null}
              <Field label="Arabic name" className="sm:col-span-2">
                <Input value={form.name_ar} onChange={(e) => setForm({ ...form, name_ar: e.target.value })} dir="rtl" lang="ar" />
              </Field>
              <Field label="Phone"><Input value={form.phone1} onChange={(e) => setForm({ ...form, phone1: e.target.value })} /></Field>
              <Field label="Phone 2"><Input type="tel" value={form.phone2} onChange={(e) => setForm({ ...form, phone2: e.target.value })} /></Field>
              <Field label="Fax"><Input type="tel" value={form.fax} onChange={(e) => setForm({ ...form, fax: e.target.value })} /></Field>
              <Field label={features.taxIdLabel}><Input value={form.trn} onChange={(e) => setForm({ ...form, trn: e.target.value })} /></Field>
              <TaxDefaultField kind="customer" id={editId} />
              <TaxFreeFieldset value={form} onChange={(patch) => setForm((p) => ({ ...p, ...patch }))} />
              {features.partyState ? <GstinVerify gstin={form.trn} party="customer" onFill={(f) => setForm((p) => ({ ...p, name: p.name || f.name, address: p.address || f.address, city: p.city || f.city, pincode: p.pincode || f.pin }))} /> : null}
              <Field label={features.partyState ? "State (place of supply)" : "Place of Supply"} className="sm:col-span-2">
                <Select value={form.place_of_supply_id} onChange={(e) => setForm({ ...form, place_of_supply_id: e.target.value })}>
                  <option value="">—</option>
                  {places.filter((place) => place.isActive || place.id === form.place_of_supply_id).map((place) => (
                    <option key={place.id} value={place.id}>{place.code ? `${place.name} (${place.code})` : place.name}</option>
                  ))}
                </Select>
              </Field>
              <PartyTreatmentField regime={settings?.tax_regime || ""} companyCountry={settings?.country_code || ""} value={form.tax_treatment} trn={form.trn}
                place={places.find((place) => place.id === form.place_of_supply_id)?.name || ""} countryCode={form.party_details.country_code}
                onChange={(tax_treatment) => setForm({ ...form, tax_treatment })} />
              {settings?.einvoice_enabled ? (
                <Field label="Customer type (e-invoicing)" className="sm:col-span-2">
                  <Select aria-label="Customer type (e-invoicing)" value={form.buyer_type} onChange={(e) => setForm({ ...form, buyer_type: e.target.value })}>
                    <option value="">Not chosen (a TRN means business)</option>
                    <option value="business">Business (company, trader, government): e-invoiced, also without a TRN</option>
                    <option value="consumer">Consumer (a person not in business): not e-invoiced</option>
                  </Select>
                </Field>
              ) : null}
              {settings?.price_lists_on ? (
                <Field label="Price list" className="sm:col-span-2">
                  <Select value={form.price_list_id} onChange={(e) => setForm({ ...form, price_list_id: e.target.value })}>
                    <option value="">Normal prices</option>
                    {(priceLists.data || []).filter((l) => l.isActive || l.id === form.price_list_id).map((l) => <option key={l.id} value={l.id}>{l.name} · {pctWords(l.pct)}{l.isActive ? "" : " (off)"}</option>)}
                  </Select>
                </Field>
              ) : null}
              <PartyTermsFields value={form} balance={editId ? Number((list.data || []).find((c) => c.id === editId)?.balance ?? 0) : null} onChange={(terms) => setForm({ ...form, ...terms })} />
              {!features.partyState ? <Field label="City"><Input value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} /></Field> : null}
              {features.partyState ? (
                <>
                  <Field label="City"><Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
                  <Field label="PIN code"><Input inputMode="numeric" maxLength={6} value={form.pincode} onChange={(e) => setForm({ ...form, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) })} /></Field>
                </>
              ) : null}
              <p className="sm:col-span-2 text-xs text-muted">Optional. This does not change the customer balance.</p>
              <Field label="Email" className="sm:col-span-2"><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Address" className="sm:col-span-2"><Textarea value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
              <PartyDetailsFields value={form.party_details} onChange={party_details => setForm({ ...form, party_details })} />
              {/* Community Edition: no WhatsApp fields (the number is kept in the data if a backup has one). */}
              {settings?.reminders_on ? (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={form.no_reminders} onChange={(e) => setForm({ ...form, no_reminders: e.target.checked })} />
                  No payment reminders
                </label>
              ) : null}
            </div>
        </FormDialog>
      )}
      {waOpen && editId && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4">
          <Card className="w-full max-w-3xl max-h-[90vh] overflow-y-auto">
            <h2 className="mb-3 font-semibold">Send message</h2>
            <Field label="Message"><Textarea value={waText} onChange={(e) => setWaText(e.target.value)} /></Field>
            <p className="mt-2 text-xs text-muted">This does not change the customer balance.</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="secondary" type="button" onClick={() => setWaOpen(false)}>Cancel</Button>
              <Button type="button" onClick={async () => {
                setErr("");
                try {
                  const r = await sendCustomerWhatsApp({ data: { customerId: editId, message: waText } });
                  setMsg(r.ok ? "WhatsApp: Sent" : `WhatsApp: ${r.note}`);
                  setWaOpen(false);
                } catch (e) {
                  setErr(e instanceof Error ? e.message : "WhatsApp failed");
                }
              }}>Send</Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
