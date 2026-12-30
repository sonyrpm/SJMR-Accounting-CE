import { Field, Select } from "@/components/ui";
import { inferPartyTreatment, partyTreatmentChoices, partyTreatmentLabel } from "@/lib/tax/party-treatment";

/**
 * Fix 405: tax treatment of a customer or supplier. Shown only when the company's tax pack has treatments (UAE VAT);
 * a designated zone only for a company in the UAE. "Auto" keeps today's rule (from the tax number and country).
 */
export function PartyTreatmentField({
  regime,
  companyCountry,
  value,
  trn,
  place,
  countryCode,
  onChange,
}: {
  regime: string;
  companyCountry: string;
  value: string;
  trn: string;
  place: string;
  countryCode: string;
  onChange: (code: string) => void;
}) {
  const home = String(companyCountry || "").trim().toUpperCase() || "AE";
  const choices = partyTreatmentChoices(regime).filter((t) => !t.code.startsWith("dz_") || home === "AE" || t.code === value);
  if (!choices.length) return null;
  const auto = inferPartyTreatment(regime, home, { trn, place, countryCode });
  return (
    <Field label="Tax treatment" className="sm:col-span-2">
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{auto ? `Auto (${partyTreatmentLabel(regime, auto)})` : "Auto"}</option>
        {choices.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
      </Select>
    </Field>
  );
}
