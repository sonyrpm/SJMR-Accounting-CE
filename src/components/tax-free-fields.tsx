/** Fix 956 (General companies with a tax): a customer who does not pay it, with the certificate number and its last day. */
import { Field, Input } from "@/components/ui";
import { activeRegime, noTaxCompany, taxNameOf } from "@/lib/tax/meta";
import { TAX_FREE_CERT_MAX } from "@/lib/tax-free";

export function TaxFreeFieldset({ value, onChange }: { value: { tax_free: boolean; tax_free_cert: string; tax_free_until: string }; onChange: (patch: Partial<{ tax_free: boolean; tax_free_cert: string; tax_free_until: string }>) => void }) {
  if (activeRegime() !== "GEN" || noTaxCompany()) return null;
  return (
    <div className="grid gap-3 rounded-lg border border-border p-3 sm:col-span-2 sm:grid-cols-2" data-tax-free-fields>
      <label className="flex min-h-11 items-start gap-3 text-sm sm:col-span-2">
        <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={value.tax_free} onChange={(e) => onChange({ tax_free: e.target.checked })} />
        <span><span className="font-medium">This customer pays no {taxNameOf()}</span><span className="block text-xs text-muted">For example a charity, an embassy, a reseller or an export customer. New sales documents start without tax.</span></span>
      </label>
      {value.tax_free ? (
        <>
          <Field label="Certificate number"><Input maxLength={TAX_FREE_CERT_MAX} value={value.tax_free_cert} onChange={(e) => onChange({ tax_free_cert: e.target.value })} /></Field>
          <Field label="Last day (empty = no end)"><Input type="date" value={value.tax_free_until} onChange={(e) => onChange({ tax_free_until: e.target.value })} /></Field>
          <p className="text-xs text-muted sm:col-span-2">The number and the date are printed on the invoice. After the last day the tax is added again.</p>
        </>
      ) : null}
    </div>
  );
}
