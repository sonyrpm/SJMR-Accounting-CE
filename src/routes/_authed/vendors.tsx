import { TaxDefaultField } from "@/components/tax-default-field";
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
import { deleteSupplier, exportTable, listSuppliers, saveSupplier, suppliersStamp } from "@/lib/server/masters";
import { downloadExcel } from "@/lib/report-export";
import type { Supplier } from "@/lib/types";
import { fieldsText, partyFields } from "@/lib/list-search";
import { useApp } from "@/lib/use-app";
import { Alert, Button, FormDialog, Field, Input, Select } from "@/components/ui";
import { listPlaces, type PlaceRow } from "@/lib/server/places";
import { packFeatures } from "@/lib/tax/party-tax";
import { askHiSecPin, confirmHiSecDelete } from "@/lib/hi-sec";
import { GstinVerify } from "@/components/gstin-verify";
import { ExcelExportButton } from "@/components/excel-export-button";
import { PartyImportPanel } from "@/components/party-import-panel";
import { MasterList } from "@/components/master-list";
import { PartyBulkTools } from "@/components/bulk-parties";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import { openAppPath } from "@/lib/doc-window";
import { compareBalanceHigh } from "@/lib/party-list-order";
import { getNextCode, isManualPartyNumbering } from "@/lib/party-code";
import { childSearchFlag } from "@/lib/ui-prefs";

export const Route = createFileRoute("/_authed/vendors")({
  validateSearch: (search: Record<string, unknown>): { create?: true; name?: string; import?: true; child?: "1" } => ({ create: search.create === "1" || search.create === 1 || search.create === true ? true : undefined, name: typeof search.name === "string" ? search.name.slice(0, 1000) : undefined, import: search.import === "1" || search.import === 1 || search.import === true ? true : undefined, child: childSearchFlag(search.child) }),
  component: Page,
});

function Page() {
  const { can, settings, staff } = useApp();
  // Fix 713: the full list is loaded again only when a vendor changed
  const list = useQuery({ queryKey: ["vendors"], queryFn: () => loadIfChanged("vendors", () => suppliersStamp(), () => listSuppliers({ data: { q: "" } })) });
  // Fix 282: bulk edit (tick rows, then Bulk edit). Needs the Edit tick of this list and the Bulk edit tick in Users.
  const [bulkSelected, setBulkSelected] = useState<Set<string>>(new Set());
  const [bulkOnly, setBulkOnly] = useState(false);
  const canBulk = can("vendors", "edit") && can("bulkEdit", "view");
  const [open, setOpen] = useState(false);
  const [id, setId] = useState<string | null>(null);
  const [form, setForm] = useState({ party_details: readPartyDetails(), supplier_code: "", name: "", phone: "", phone2: "", mobile: "", email: "", address: "", city: "", trn: "", place_of_supply_id: "", tax_treatment: "", ...emptyPartyTerms });
  const [places, setPlaces] = useState<PlaceRow[]>([]);
  const features = packFeatures("");
  // Fix 941: everything saved about a vendor can be searched
  const placeNames = useMemo(() => new Map(places.map((place) => [place.id, place.name])), [places]);
  const fieldsOf = useCallback((row: Supplier) => partyFields(row, placeNames.get(row.place_of_supply_id || ""), true), [placeNames]);
  useEffect(() => {
    // Fix 941: read at the start as well, so the list can be searched by emirate / state
    void listPlaces().then(setPlaces).catch(() => setPlaces([]));
  }, [open, features.partyState]);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const blank = { party_details: readPartyDetails(), supplier_code: "", name: "", phone: "", phone2: "", mobile: "", email: "", address: "", city: "", trn: "", place_of_supply_id: "", tax_treatment: "", ...emptyPartyTerms };
  const createRequested = Route.useSearch().create;
  const createName = Route.useSearch().name;
  const importOpen = Route.useSearch().import && (staff?.role === "ADMIN" || staff?.role === "SUPERADMIN");
  const createHandled = useRef(false);
  const canCreate = can("vendors", "add");
  useEffect(() => {
    if (!createRequested) { createHandled.current = false; return; }
    if (!canCreate || createHandled.current) return;
    createHandled.current = true;
    setId(null); setForm({ ...blank, name: createName || "" }); setErr(""); setOpen(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- blank is rebuilt every render; this must run only when a create is requested
  }, [createRequested, createName, canCreate]);
  const autoNew = open && !id && !isManualPartyNumbering(settings?.vendor_numbering);
  const previewCode = autoNew && form.name.trim()
    ? getNextCode(form.name, "V", (list.data || []).map((s) => s.supplier_code))
    : "";
  const codeValue = autoNew ? previewCode : form.supplier_code;
  if (importOpen) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <Link to="/vendors" className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-primary hover:underline" onClick={() => void list.refetch()}><ArrowLeft aria-hidden="true" className="h-4 w-4" /> Back to the list</Link>
        <PartyImportPanel side="supplier" />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Vendors</h1>
        <div className="flex gap-2">
          <ExcelExportButton screen="vendors" />
          {settings?.show_import_export !== false ? <Button variant="secondary" type="button" onClick={async () => { let hiSecPin = ""; if (staff?.role === "ADMIN") { const pin = await askHiSecPin("Enter the Hi-Sec PIN to export this list."); if (!pin) return; hiSecPin = pin; } const d = await exportTable({ data: { table: "vendors", hiSecPin } }); await downloadExcel("vendors", [{ name: "Vendors", headers: d.headers, rows: d.rows as never[][] }]); }}><Download className="h-4 w-4" /> Export to Excel</Button> : null}
          {can("vendors", "add") && (
            <>
              {/* CE Fix 9: the import opens in this screen, for administrators. No switch: the free edition has no Developer page. */}
              {staff?.role === "ADMIN" || staff?.role === "SUPERADMIN" ? (
                <Link to="/vendors" search={{ import: true }} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border-strong bg-surface px-3.5 text-sm font-medium hover:bg-sunken"><Upload className="h-4 w-4" /> Import</Link>
              ) : null}
              <Button type="button" onClick={() => { setId(null); setForm(blank); setOpen(true); }}><Plus className="h-4 w-4" /> New</Button>
            </>
          )}
        </div>
      </div>
      {err && !open ? <Alert tone="danger">{err}</Alert> : null}
      {canBulk ? (
        <PartyBulkTools
          side="supplier"
          rows={(list.data || []).map((r) => ({ ...r, code: r.supplier_code }))}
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
        listId="vendors"
        defaultSort={compareBalanceHigh}
        phone={{
          name: (s) => s.name,
          balance: (s) => Number(s.balance) || 0,
          line: (s) => [s.supplier_code, s.city].filter(Boolean).join(" · "),
          owes: "YOU OWE",
          credit: "ADVANCE",
          owingLabel: "To pay",
          noun: { one: "vendor", many: "vendors" },
          amount: (s) => <Money value={s.balance} />,
          order: compareBalanceHigh,
        }}
        selection={canBulk ? { selected: bulkSelected, onChange: setBulkSelected } : undefined}
        rows={(list.data || []).filter((r) => !bulkOnly || bulkSelected.has(r.id))}
        placeholder="Search name, code, city, address, phone"
        searchOf={(s) => fieldsText(fieldsOf(s))}
        fieldsOf={fieldsOf}
        columns={[
          { key: "code", label: "Code", pt: 68, minPt: 52, maxPt: 120, kind: "doc", plain: (s) => s.supplier_code, sort: (s) => s.supplier_code, render: (s) => <span className="font-mono text-xs">{s.supplier_code}</span> },
          { key: "name", label: "Name", flex: true, lock: true, pt: 240, minPt: 160, plain: (s) => s.name, sort: (s) => s.name, render: (s) => s.name },
          { key: "city", label: "City", pt: 90, plain: (s) => s.city || "", sort: (s) => s.city || "", render: (s) => <span className="text-muted">{s.city || ""}</span> },
          { key: "address", label: "Address", hidden: true, pt: 200, plain: (s) => s.address || "", sort: (s) => s.address || "", render: (s) => <span className="text-muted">{s.address || ""}</span> },
          { key: "phone", label: "Phone", hidden: true, pt: 100, plain: (s) => s.phone || "", sort: (s) => s.phone || "", render: (s) => <span className="text-muted">{s.phone || ""}</span> },
          { key: "trn", label: features.taxIdLabel, hidden: true, pt: 120, plain: (s) => s.trn || "", sort: (s) => s.trn || "", render: (s) => <span className="text-muted">{s.trn || ""}</span> },
          { key: "balance", label: "Balance", align: "right", pt: 84, minPt: 72, maxPt: 120, sort: (s) => Number(s.balance) || 0, render: (s) => <Money value={s.balance} /> },
          { key: "act", label: "Actions", lock: true, pt: 120, minPt: 60, maxPt: 320, render: (s) => (
            <RowMenu
              label={`Actions for vendor ${s.supplier_code}`}
              items={[
                can("vendors", "edit")
                  ? { key: "edit", label: "Edit", onSelect: () => { setId(s.id); setForm({ party_details: readPartyDetails(s.party_details), supplier_code: s.supplier_code, name: s.name, phone: s.phone || "", phone2: s.phone2 || "", mobile: s.mobile || "", email: s.email || "", address: s.address || "", city: s.city || "", trn: s.trn || "", place_of_supply_id: s.place_of_supply_id || "", tax_treatment: s.tax_treatment || "", ...partyTermsForm(s) }); setOpen(true); } }
                  : null,
                { key: "stmt", label: "Vendor Statement", onSelect: () => openAppPath(`/reports?tab=supp&supplier=${encodeURIComponent(s.id)}`, `sjmr_vstmt_${s.id}`, "Vendor statement", true) },
                { key: "ph", label: "Purchase History", onSelect: () => openAppPath(`/purchases?supplierId=${encodeURIComponent(s.id)}`, `sjmr_ph_${s.id}`, "Purchase history", true) },
                { key: "pay", label: "Payment History", onSelect: () => openAppPath(`/vendor-payments?listSupplier=${encodeURIComponent(s.id)}`, `sjmr_vh_${s.id}`, "Payment history", true) },
                rowDeleteAllowed(can, settings, "vendors")
                  ? { key: "del", label: "Delete", destructive: true, onSelect: async () => { const pin = await confirmHiSecDelete("Delete vendor?"); if (pin) { await deleteSupplier({ data: { id: s.id, hiSecPin: pin } }); list.refetch(); } } }
                  : null,
              ]}
            />
          ) },
        ]}
      />
      {open && (
        <FormDialog title={id ? "Edit vendor" : "New vendor"} busy={saving} onClose={() => { if (!savingRef.current) setOpen(false); }} footer={<>

              <Button variant="secondary" type="button" disabled={saving} onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="button" disabled={saving} onClick={async () => { if (savingRef.current) return; savingRef.current = true; setSaving(true); setErr(""); try { await saveSupplier({ data: { ...form, supplier_code: codeValue, id: id || undefined } }); setOpen(false); list.refetch(); } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); } finally { savingRef.current = false; setSaving(false); } }}>{saving ? "Saving…" : "Save"}</Button>

        </>}>

            {err && <Alert tone="danger">{err}</Alert>}
            <p className="mb-3 text-xs text-muted">Only name is required to save. Other details may be completed later.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={autoNew ? "Code (automatic)" : "Code"}>
                <Input value={codeValue} readOnly={autoNew} placeholder={autoNew ? "Type the name" : "Optional; generated if blank"} onChange={(e) => setForm({ ...form, supplier_code: e.target.value })} />
              </Field>
              <Field label="Name (required)"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              {autoNew ? <p className="sm:col-span-2 text-xs text-muted">The code follows the name (for example VA001). Existing vendors keep their codes.</p> : null}
              <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
              <Field label="Phone 2"><Input type="tel" value={form.phone2} onChange={(e) => setForm({ ...form, phone2: e.target.value })} /></Field>
              <Field label="Contact mobile"><Input value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} /></Field>
              <Field label="Email"><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="City"><Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
              <Field label="Address" className="sm:col-span-2"><Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
              <TaxDefaultField kind="supplier" id={id} />
              <PartyDetailsFields value={form.party_details} onChange={party_details => setForm({ ...form, party_details })} />
              <Field label={features.taxIdLabel}><Input value={form.trn} onChange={(e) => setForm({ ...form, trn: e.target.value })} /></Field>
              <PartyTreatmentField regime={settings?.tax_regime || ""} companyCountry={settings?.country_code || ""} value={form.tax_treatment} trn={form.trn}
                place="" countryCode={form.party_details.country_code} onChange={(tax_treatment) => setForm({ ...form, tax_treatment })} />
              <PartyTermsFields value={form} onChange={(terms) => setForm({ ...form, ...terms })} />
              {features.partyState ? <GstinVerify gstin={form.trn} party="vendor" onFill={(f) => setForm((p) => ({ ...p, name: p.name || f.name, address: p.address || f.address, city: p.city || f.city }))} /> : null}
              {features.partyState ? (
                <Field label="State (place of supply)">
                  <Select value={form.place_of_supply_id} onChange={(e) => setForm({ ...form, place_of_supply_id: e.target.value })}>
                    <option value="">Not set (taken from the {features.taxIdLabel})</option>
                    {places.filter((place) => place.isActive || place.id === form.place_of_supply_id).map((place) => (
                      <option key={place.id} value={place.id}>{place.code ? `${place.name} (${place.code})` : place.name}</option>
                    ))}
                  </Select>
                </Field>
              ) : null}
            </div>
        </FormDialog>
      )}
    </div>
  );
}
