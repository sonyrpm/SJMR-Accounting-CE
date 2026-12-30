import { Field, Input } from "@/components/ui";
import { PARTY_DETAIL_FIELDS, type PartyDetails } from "@/lib/party-details";

export function PartyDetailsFields({ value, onChange }: { value: PartyDetails; onChange: (value: PartyDetails) => void }) {
  const groups = [
    { title: "Legal identity and registration", keys: ["legal_name", "registration_type", "registration_number", "registration_authority", "contact_person"] },
    { title: "Tax and electronic invoicing", keys: ["tax_status", "tin", "tax_scheme", "electronic_address", "electronic_scheme"] },
    { title: "Additional address details", keys: ["address_line2", "building_number", "subdivision", "country_code", "postal_code", "po_box"] },
  ];
  return <section className="sm:col-span-2 space-y-3 border-t border-border pt-3">
    <h3 className="font-semibold">Additional details</h3>
    <p className="text-xs text-muted">All fields below are optional when saving. Complete the applicable details before issuing an electronic invoice. TIN, VAT registration and participant identifiers can differ; confirm them with the party.</p>
    {groups.map(group => {
      const fields = PARTY_DETAIL_FIELDS.filter(([key]) => group.keys.includes(key));
      return <section key={group.title} className="rounded-lg border border-border bg-surface">
        <h4 className="px-3 py-3 text-sm font-medium">{group.title}<span className="ml-2 text-xs font-normal text-muted">Optional</span></h4>
        <div className="grid gap-3 border-t border-border p-3 sm:grid-cols-2">{fields.map(([key, label]) => <Field key={key} label={label}><Input value={value[key]} onChange={e => onChange({ ...value, [key]: e.target.value })} /></Field>)}</div>
      </section>;
    })}
  </section>;
}
