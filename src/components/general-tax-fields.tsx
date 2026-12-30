/**
 * Fix 954: the tax part of creating a General company (first start and Companies screen): the country name, the way tax is charged,
 * its name, the name of the tax number and the usual rate. Everything else is set later in Settings > Tax (general-tax-card.tsx).
 * Fix 639: the setup is kept as JSON text.
 */
import { Field, Input, Select } from "@/components/ui";
import { cn } from "@/lib/utils";
import { countryNameOf, generalCountries } from "@/lib/world-countries";
import { PATTERNS, applyPattern, generalDraftOf, generalJsonOf, patternOf, type GeneralTaxDraft, type PatternId } from "@/lib/general-tax-form";

/** `short` = company creation: the pattern that needs two rates is set up later, in Settings > Tax. */
export function TaxPatterns({ value, onPick, disabled, short }: { value: PatternId; onPick: (id: PatternId) => void; disabled?: boolean; short?: boolean }) {
  return (
    <fieldset disabled={disabled} className="m-0 min-w-0 border-0 p-0" data-tax-patterns>
      <legend className="mb-2 p-0 text-sm font-semibold">How is tax charged in your company?</legend>
      <div className="grid gap-2 @md:grid-cols-2 @3xl:grid-cols-3">
        {PATTERNS.filter((p) => !short || p.id !== "goods").map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={value === p.id}
            className={cn("min-h-11 rounded-lg border px-3 py-2 text-start disabled:opacity-60", value === p.id ? "border-primary bg-primary/10" : "border-border bg-surface hover:bg-sunken")}
            onClick={() => onPick(p.id)}
          >
            <span className="block text-sm font-semibold">{p.title}</span>
            <span className="block text-xs text-muted">{p.note}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function GeneralTaxFields({ value, onChange, disabled = false }: { value: string; onChange: (json: string) => void; disabled?: boolean }) {
  const d = generalDraftOf(value);
  const set = (patch: Partial<GeneralTaxDraft>) => onChange(generalJsonOf({ ...d, ...patch }));
  const pattern = patternOf(d);
  return (
    <div className="@container grid gap-4 rounded-lg border border-border p-3" data-general-tax>
      {/* Fix 640: the country is picked from the world list (the UAE and India have their own country with their own tax rules). */}
      <Field label="Country of the company">
        <Select disabled={disabled} value={d.countryCode} aria-label="Country of the company" onChange={(e) => set({ countryCode: e.target.value, countryName: countryNameOf(e.target.value) })}>
          {generalCountries().map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </Select>
      </Field>
      <TaxPatterns short value={pattern} disabled={disabled} onPick={(id) => set(applyPattern({ setup: d, rates: [] }, id, false).setup)} />
      {d.taxOn ? (
        <>
          <div className="grid gap-3 @md:grid-cols-3">
            <Field label="The tax is called"><Input maxLength={20} disabled={disabled} value={d.taxName} onChange={(e) => set({ taxName: e.target.value })} /></Field>
            <Field label="Your tax number is called"><Input maxLength={30} disabled={disabled} value={d.taxIdLabel} onChange={(e) => set({ taxIdLabel: e.target.value })} /></Field>
            <Field label="Usual rate %"><Input type="number" min={0} max={100} step="0.0001" disabled={disabled} value={d.defaultRatePct} onChange={(e) => set({ defaultRatePct: e.target.value })} /></Field>
          </div>
          {d.extras.map((x, i) => {
            const put = (patch: Partial<typeof x>) => set({ extras: d.extras.map((y, j) => (j === i ? { ...y, ...patch } : y)) });
            return (
              <div key={i} className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-3">
                <Field label={d.extras.length > 1 ? `Levy ${i + 1}` : "Second tax"}><Input maxLength={20} disabled={disabled} value={x.name} onChange={(e) => put({ name: e.target.value })} /></Field>
                <Field label="Percent"><Input type="number" aria-label={`Percent of tax ${i + 1}`} min={0} max={100} step="0.0001" disabled={disabled} value={x.value} onChange={(e) => put({ value: e.target.value })} /></Field>
              </div>
            );
          })}
          <p className="text-xs text-muted">More rates, the tax on what you buy and the accounts are in Settings &gt; Tax after the company is created.</p>
        </>
      ) : null}
    </div>
  );
}
