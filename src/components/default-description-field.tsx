import { Field, Textarea } from "@/components/ui";
import type { DefaultDescState } from "@/lib/voucher-default-text";

/** Fix 715: the Description field of the Receipt and Payment screens with its "Use default description" box above it. */
export function DefaultDescriptionField({ state, onTick, onType, disabled }: {
  state: DefaultDescState;
  onTick: (checked: boolean) => void;
  onType: (text: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2" data-default-description="1">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={state.useDefault} disabled={disabled} onChange={(e) => onTick(e.target.checked)} />
        Use default description
      </label>
      <Field label="Description">
        <Textarea dir="auto" placeholder="Start typing, or leave blank to use the default when saving" value={state.text} onChange={(e) => onType(e.target.value)} />
      </Field>
    </div>
  );
}
