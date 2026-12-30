import { useState } from "react";
import { Input } from "@/components/ui";
import { startNumberProblem } from "@/lib/doc-sequence";

/**
 * Fix 929: the first number of one document series. It is saved when the box is left (or with Enter), and only when it can be used:
 * a number that is already on a saved document is refused here, and again by the main PC.
 */
export function StartNumberBox({ label, saved, last, lastNo, disabled = false, onSave }: {
  label: string;
  /** The saved start number of the series shown now; 0 = none. */
  saved: number;
  last: number;
  lastNo: string;
  disabled?: boolean;
  onSave: (text: string) => void;
}) {
  const kept = saved ? String(saved) : "";
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? kept;
  const problem = typed == null || typed.trim() === kept ? "" : startNumberProblem(typed, last, lastNo);
  const finish = () => {
    if (typed == null || problem) return;
    if (typed.trim() !== kept) onSave(typed.trim() ? String(Number(typed)) : "");
    setTyped(null);
  };
  return (
    <>
      <Input
        inputMode="numeric"
        maxLength={12}
        aria-label={label}
        aria-invalid={Boolean(problem)}
        placeholder={last ? String(last + 1) : "Automatic"}
        disabled={disabled}
        value={text}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) finish(); }}
      />
      {problem ? <p role="alert" className="mt-1 text-xs font-semibold text-danger">Not saved: {problem}</p> : null}
    </>
  );
}
