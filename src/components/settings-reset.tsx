// Fix 685: short help at the top of every Settings tab, and "Reset section to defaults" (with a preview and a confirmation).
import { useState } from "react";
import { saveSettings } from "@/lib/server/masters";
import { settingsResetPreview } from "@/lib/server/settings-reset";
import { NO_RESET_REASON, resetSection } from "@/lib/settings-defaults";
import { SECTION_HELP } from "@/lib/settings-view";
import { Alert, Button, Card } from "@/components/ui";

export function SectionHelpBlock({ id }: { id: string }) {
  const help = SECTION_HELP[id];
  if (!help) return null;
  return (
    <div className="rounded-md border border-border bg-sunken px-3 py-2 text-sm" data-section-help={id}>
      <p>{help.summary}</p>
      <p className="mt-1 text-xs text-muted">{help.scope}</p>
      {help.keys.length ? (
        <details className="mt-1 text-sm">
          <summary className="cursor-pointer text-primary">Key settings explained</summary>
          <dl className="mt-1 space-y-1">
            {help.keys.map((k) => (
              <div key={k.name}>
                <dt className="font-medium">{k.name}</dt>
                <dd className="text-muted">{k.text}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
    </div>
  );
}

type Preview = Awaited<ReturnType<typeof settingsResetPreview>>;
const show = (v: unknown) => (v === null || v === undefined || v === "" ? "(empty)" : typeof v === "boolean" ? (v ? "On" : "Off") : String(v));

export function ResetSectionBar({
  id,
  canEdit,
  unsaved,
  onDone,
  onError,
}: {
  id: string;
  canEdit: boolean;
  unsaved: boolean;
  onDone: (message: string) => Promise<void> | void;
  onError: (message: string) => void;
}) {
  const [plan, setPlan] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  if (id === "home") return null;
  const section = resetSection(id);
  if (!section) {
    const why = NO_RESET_REASON[id];
    return why ? <p className="text-xs text-muted" data-no-reset={id}>No reset for this page. {why}</p> : null;
  }
  if (!canEdit) return null;
  const start = async () => {
    if (unsaved) {
      onError("One setting is not saved yet. Correct it or use the saved value first, then reset the section.");
      return;
    }
    setBusy(true);
    try {
      setPlan(await settingsResetPreview({ data: { section: id } }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not prepare the reset");
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!plan || unsaved || busy) return;
    setBusy(true);
    try {
      const data: Record<string, unknown> = {};
      for (const c of plan.changes) data[c.key] = c.to;
      if (Object.keys(data).length) {
        await saveSettings({ data: { ...data, _base: plan.baseline, _reset: id } });
      }
      setPlan(null);
      await onDone(Object.keys(data).length ? `${section.label} reset to defaults` : "Already at the defaults");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not reset");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-2" data-reset-section={id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">Put this page back to what a new company starts with{id === "ui" ? " (only the part For everybody)" : ""}. Company details, tax, numbers, bank details and PINs are never touched.</p>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void start()}>Reset section to defaults</Button>
      </div>
      {plan ? (
        <Alert tone="warn">
          <div className="space-y-2" data-reset-preview>
            {plan.changes.length ? (
              <>
                <p className="font-medium">Review {plan.changes.length} changes</p>
                <ul className="list-disc pl-5 text-sm">
                  {plan.changes.map((c) => (
                    <li key={c.key}>{c.label}: {show(c.from)} → {show(c.to)}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>Everything on this page is already at its default. Nothing will change.</p>
            )}
            <p className="text-xs text-muted">{plan.unchanged} already at default{plan.skipped.length ? `; ${plan.skipped.length} have no stored default and stay as they are` : ""}. The change is written to the audit log.</p>
            <div className="flex gap-2">
              <Button type="button" disabled={busy || unsaved || !plan.changes.length} onClick={() => void apply()}>Reset these settings</Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setPlan(null)}>Cancel</Button>
            </div>
          </div>
        </Alert>
      ) : null}
    </Card>
  );
}
