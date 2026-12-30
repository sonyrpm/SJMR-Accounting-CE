import type { KeyboardEvent } from "react";
import { extraKeys } from "@/lib/extra-lines";

/** The extra box of a line grows with its lines (up to 6). */
function extraRows(value: string | undefined | null) {
  return Math.min(6, Math.max(1, String(value || "").split("\n").length));
}

/**
 * Fix 233: Ctrl+Enter in the Extra box starts a new line (before typing: the extra prints under the item, without brackets).
 * Plain Enter adds nothing, as in the one-line box before.
 * Fix 942: a phone or tablet keyboard has no Ctrl key, so there plain Enter starts the new line.
 */
function extraKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key !== "Enter" || e.altKey || e.shiftKey) return;
  e.preventDefault();
  if (!(e.ctrlKey || e.metaKey) && !extraKeys().touch) return;
  e.stopPropagation();
  const box = e.currentTarget;
  // Fix 943: put into the box itself, so the cursor is right at once and a letter typed straight after it stays in its place
  box.setRangeText("\n", box.selectionStart, box.selectionEnd, "end");
  box.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Fix 943: one Extra box for the lines of sales documents, purchase bills and purchase orders. */
export function ExtraBox({ value, onChange, label = "Optional extra", field }: {
  value: string | undefined | null;
  onChange: (value: string) => void;
  label?: string;
  /** data-line-field, where plain Enter on a PC goes to the next box of the line. */
  field?: string;
}) {
  const { key } = extraKeys();
  return (
    <textarea
      className="doc-input doc-extra w-full rounded-md border border-border bg-surface text-fg placeholder:text-subtle"
      style={{ height: "auto", minHeight: "2.5rem", padding: "6px 8px", lineHeight: 1.35, resize: "vertical" }}
      rows={extraRows(value)}
      value={value || ""}
      data-line-field={field}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={extraKeyDown}
      enterKeyHint="enter"
      placeholder={`${label} (${key} = new line)`}
      title={`${key} starts a new line. ${key} before typing prints the extra under the item, without brackets.`}
    />
  );
}
