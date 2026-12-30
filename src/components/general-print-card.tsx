/**
 * Fix 651: Invoice Design card "Print profile (General company)": date format, company registration number, legal note and the
 * currency code beside the Total. The registration number and the legal note print in the page footer line.
 */
import { useEffect } from "react";
import { Card, Field, Input, Select } from "@/components/ui";
import { SaveNote, useAutoSave } from "@/components/auto-save";
import { GEN_DATE_FORMATS, parseGeneralPrint, type GeneralPrintProfile } from "@/lib/general-print-profile";
import { saveGeneralPrint } from "@/lib/server/general-tax";

export function GeneralPrintCard({ raw, onSaved }: { raw: string | undefined; onSaved: () => void }) {
  // Fix 927: saves by itself
  const { saver, change, area } = useAutoSave("general-print", {
    send: async (_keys, values) => {
      await saveGeneralPrint({ data: values as unknown as GeneralPrintProfile });
      onSaved();
    },
  });
  useEffect(() => saver.load({ ...parseGeneralPrint(raw) }), [raw, saver]);
  const form = { ...parseGeneralPrint(raw), ...saver.values } as GeneralPrintProfile;
  const set = (patch: Partial<GeneralPrintProfile>) => change(patch);
  return (
    <Card className="space-y-2" data-general-print {...area}>
      <div className="flex flex-wrap items-start justify-between gap-x-3"><h2 className="font-semibold">Print profile (General company)</h2><SaveNote saver={saver} /></div>
      <Field label="Date format">
        <Select aria-label="Date format" value={form.dateFormat} onChange={(e) => set({ dateFormat: e.target.value as GeneralPrintProfile["dateFormat"] })}>
          {GEN_DATE_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Registration name">
          <Input aria-label="Registration name" maxLength={30} placeholder="Company reg. no" value={form.regLabel} onChange={(e) => set({ regLabel: e.target.value })} />
        </Field>
        <Field label="Registration number">
          <Input aria-label="Registration number" maxLength={40} value={form.regNo} onChange={(e) => set({ regNo: e.target.value })} />
        </Field>
      </div>
      <Field label="Legal note (one line)">
        <Input aria-label="Legal note" maxLength={100} value={form.legalNote} onChange={(e) => set({ legalNote: e.target.value })} />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" aria-label="Currency code beside the total" checked={form.isoOnTotal} onChange={(e) => set({ isoOnTotal: e.target.checked })} />
        Currency code beside the Total (for example Total KES)
      </label>
      <p className="text-xs text-muted">The registration number and the legal note print in the footer line of every page. Empty = nothing printed.</p>
    </Card>
  );
}
