import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui";

/**
 * Fix 926: a number box that can be emptied while typing. Before, an empty box jumped back to a standard value at once, so "clear and
 * type 80" became 100. Every complete number is handed on; when the box is left it shows the value that is really kept.
 */
export function NumberBox({ value, onValue, min, max, step, id, label, disabled, readOnly }: { value: number; onValue: (next: number) => void; min?: number; max?: number; step?: number; id?: string; label?: string; disabled?: boolean; readOnly?: boolean }) {
  const [text, setText] = useState(String(value));
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) setText(String(value));
  }, [value]);
  return (
    <Input
      id={id}
      type="number"
      min={min}
      max={max}
      step={step}
      aria-label={label}
      readOnly={readOnly}
      disabled={disabled}
      value={text}
      onFocus={() => { typing.current = true; }}
      onChange={(e) => {
        setText(e.target.value);
        const next = Number(e.target.value);
        if (e.target.value.trim() && Number.isFinite(next)) onValue(next);
      }}
      onBlur={() => {
        typing.current = false;
        setText(String(value));
      }}
    />
  );
}
