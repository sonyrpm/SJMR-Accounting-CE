import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getAdjustDefaults, saveAdjustDefaults } from "@/lib/server/inventory-adjust";
import { listAccounts } from "@/lib/server/ledger";
import { ScopeCard } from "@/components/scope-card";
import { SettingRow } from "@/components/setting-row";
import { Button, Field, Input } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { SETTINGS_CARD } from "@/lib/unsaved";
import { SaveMark, SaveNote, useAutoSave } from "@/components/auto-save";

export function AdjustDefaultsCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const defaults = useQuery({ queryKey: ["adjust-defaults"], queryFn: () => getAdjustDefaults() });
  const accounts = useQuery({ queryKey: ["accounts", "adjust-settings"], queryFn: () => listAccounts({ data: { q: "" } }) });
  // Fix 927: saves by itself. "prefix" = the number prefix, "a:<purpose>" = the account of a purpose.
  const { saver, change, area } = useAutoSave(`${SETTINGS_CARD}adjustment-defaults`, {
    send: async (_keys, values) => {
      const prefix = String(values.prefix ?? "").trim();
      if (!prefix) throw new Error(`the prefix is empty. ${saver.kept.prefix} is still in use.`);
      const accounts = Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith("a:")).map(([key, code]) => [key.slice(2), String(code || "")]));
      await saveAdjustDefaults({ data: { prefix, accounts } });
      await qc.invalidateQueries({ queryKey: ["adjust-defaults"] });
    },
  });

  useEffect(() => {
    if (!defaults.data) return;
    saver.load({ prefix: defaults.data.prefix || "ADJ-", ...Object.fromEntries(Object.entries(defaults.data.accounts || {}).map(([id, code]) => [`a:${id}`, code])) });
  }, [defaults.data, saver]);

  const [open, setOpen] = useState(false);
  const purposes = defaults.data?.purposes || [];
  const chosen = purposes.filter((purpose) => saver.values[`a:${purpose.id}`]).length;
  const items = (accounts.data || []).map((row) => ({ id: row.code, code: row.code, name: row.name }));

  return (
    <div {...area}>
    <ScopeCard title="Adjustments" scope="company">
      <SettingRow title="Number prefix" hint={`Next number ${defaults.data?.next || 1}. A deleted adjustment keeps its number.`} mark={<SaveMark saver={saver} at="prefix" />}>
        <div className="w-36"><Input aria-label="Number prefix" value={String(saver.values.prefix ?? "ADJ-")} disabled={!canEdit} onChange={(e) => change({ prefix: e.target.value })} /></div>
      </SettingRow>
      <SettingRow title="Accounts for damage, gifts and counting" hint={`${chosen} of ${purposes.length} accounts are chosen. A new adjustment starts on them.`}>
        <Button type="button" variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Close" : "Open"}</Button>
      </SettingRow>
      {open ? <div className="space-y-3 pt-3">
      <SaveNote saver={saver} />
      <p className="text-sm text-muted">
        Existing documents keep their own accounts and numbers. The server still checks the account, stock and VAT review when an adjustment is saved.
        Quantity issues use inventory add. Total value and combined changes also need inventory edit. Delete needs inventory delete and the Hi-Sec PIN.
        Adjustments always refuse stock below zero, even when invoices only warn.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {purposes.map((purpose) => (
          <Field key={purpose.id} label={purpose.label}>
            <SearchSelect
              items={items}
              value={String(saver.values[`a:${purpose.id}`] || "")}
              onChange={(id) => change({ [`a:${purpose.id}`]: id }, { typing: false })}
              placeholder="No default"
              getLabel={(row) => `${row.code} ${row.name}`}
              getCode={(row) => row.code}
            />
          </Field>
        ))}
      </div>
      </div> : null}
    </ScopeCard>
    </div>
  );
}
