import { useLayoutEffect, useId, useRef, useState } from "react";
import { Input } from "@/components/ui";
import { evaluateExpr } from "@/lib/calc-expr";
import { money } from "@/lib/money";

/** Entry helper only: the existing journal server still receives and validates a numeric amount. */
function calculate(raw: string) {
  if (!raw.trim()) return { ok: true as const, value: 0 };
  if (raw.length > 200) return { ok: false as const, error: "Calculation is too long" };
  const result = evaluateExpr(raw.replace(/[xX]/g, "*"), "basic");
  if (!result.ok) return result;
  if (result.value < 0) return { ok: false as const, error: "Amount cannot be negative" };
  return { ok: true as const, value: money(result.value) };
}

/** `onExpression` (Fix 787): told the typed sums ("10+10+10") each time the box is committed, or "" when the box holds a plain number. */
/** Fix 792: `numeric` (a phone) opens the NUMBER keyboard and shows + − × ÷ = buttons under the focused box, so sums can still be typed. Fix 788: `preview` shows the answer under the box while a sum is being typed; `onNext` runs on the second Enter when there is no table row to move down to; `large` is the bigger box of the Petty cash entry card. */
export function CalculatorAmount({ value, onChange, label, onExpression, preview, onNext, large, numeric }: { value: number; onChange: (amount: number) => void; label: string; onExpression?: (expression: string) => void; preview?: boolean; onNext?: () => void; large?: boolean; numeric?: boolean }) {
  const input = useRef<HTMLInputElement>(null), lastReported = useRef(value);
  const lastShown = useRef(Number.isFinite(value) && value !== 0 ? String(value) : "");
  const [text, setText] = useState(Number.isFinite(value) && value !== 0 ? String(value) : "");
  const [calculated, setCalculated] = useState(false), [showError, setShowError] = useState(false), [focused, setFocused] = useState(false);
  const errorId = useId(), result = calculate(text);
  // Show externally assigned amounts (such as a split remainder) before the next paint.
  useLayoutEffect(() => {
    if (!Object.is(value, lastReported.current)) {
      lastReported.current = value;
      lastShown.current = Number.isFinite(value) && value !== 0 ? String(value) : "";
      setText(lastShown.current);
      setCalculated(false); setShowError(false);
    }
  }, [value]);
  function change(next: string) {
    setText(next); setCalculated(false); setShowError(false);
    const nextResult = calculate(next);
    lastReported.current = nextResult.ok ? nextResult.value : NaN;
    onChange(lastReported.current);
  }
  function commit() {
    const next = calculate(text);
    if (!next.ok) { setShowError(true); return false; }
    const display = text.trim() ? String(next.value) : "";
    if (onExpression && text !== lastShown.current) {
      const typed = text.replace(/\s+/g, "");
      onExpression(/^[+-]?\d+(\.\d+)?$/.test(typed) ? "" : typed);
    }
    lastShown.current = display;
    setText(display); setCalculated(true); setShowError(false);
    lastReported.current = next.value; onChange(next.value);
    return true;
  }
  /** A sign tapped on the on-screen row goes in where the cursor is; the number keyboard stays open. */
  function insertSign(sign: string) {
    const el = input.current;
    if (!el) return;
    const from = el.selectionStart ?? text.length, to = el.selectionEnd ?? from;
    const whole = from === 0 && to === text.length && text && Number.isFinite(value);
    const next = whole ? `${value}${sign}` : `${text.slice(0, from)}${sign}${text.slice(to)}`;
    const at = whole ? next.length : from + 1;
    change(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at, at); });
  }
  function nextAmount() {
    const current = input.current, table = current?.closest("table, [data-calc-rows]"); // Fix 823: a list of rows marked data-calc-rows moves down like a table
    if (!current) return;
    if (!table) { onNext?.(); return; }
    const fields = Array.from(table.querySelectorAll<HTMLInputElement>('input[data-calculator-amount]:not(:disabled)')).filter(el => !el.readOnly);
    const next = fields[fields.indexOf(current) + 1];
    next?.focus(); next?.select();
  }
  return <div className={large ? "sjmr-calculator-amount w-full" : "sjmr-calculator-amount"}>
    <Input data-calculator-amount="" type="text" inputMode={numeric ? "decimal" : "text"} enterKeyHint={numeric ? "done" : undefined} autoComplete="off" spellCheck={false} maxLength={200}
      aria-label={label} aria-invalid={!result.ok} aria-describedby={showError && !result.ok ? errorId : undefined}
      title="Calculate left to right: + − × ÷. Enter calculates; Enter again moves down."
      className={large ? "text-right text-lg font-semibold" : "text-right"} style={large ? { width: "100%" } : { width: `${Math.max(12, text.length + 2)}ch`, minWidth: "135px" }}
      value={text} placeholder="0.00" onChange={e => change(e.target.value)} onFocus={e => { input.current = e.currentTarget; setCalculated(false); setFocused(true); }} onBlur={() => { setFocused(false); commit(); }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter" || e.key === "=") {
          e.preventDefault(); e.stopPropagation();
          if (e.repeat) return;
          if (e.key === "Enter" && calculated && result.ok) nextAmount();
          else if (commit()) requestAnimationFrame(() => input.current?.setSelectionRange(input.current.value.length, input.current.value.length));
        } else if (/^[+\-*/xX×÷]$/.test(e.key) && input.current?.selectionStart === 0 && input.current.selectionEnd === text.length && Number.isFinite(value) && text) {
          e.preventDefault(); e.stopPropagation(); change(`${value}${e.key}`);
        }
      }} />
    {/* Fix 814: the main (large) phone amount keeps its sign row after the box loses focus. Hiding it on blur moved the buttons
        below up under the finger, so the next tap (Split across accounts, Also send to COH Excel) landed on something else. */}
    {numeric && (focused || large) && <div className="mt-1 flex gap-1" data-calc-signs="">{[["+", "+", "Plus"], ["−", "-", "Minus"], ["×", "*", "Times"], ["÷", "/", "Divided by"]].map(([shown, sign, name]) => <button key={sign} type="button" tabIndex={-1} aria-label={name} className="h-9 flex-1 rounded-md border border-border bg-surface text-base font-semibold" onPointerDown={e => e.preventDefault()} onMouseDown={e => e.preventDefault()} onClick={() => insertSign(sign)}>{shown}</button>)}
      <button type="button" tabIndex={-1} aria-label="Calculate" className="h-9 flex-1 rounded-md border border-border bg-surface text-base font-semibold" onPointerDown={e => e.preventDefault()} onMouseDown={e => e.preventDefault()} onClick={() => { commit(); }}>=</button></div>}
    {preview && result.ok && text.trim() && !calculated && !/^\s*[+-]?\d+(\.\d+)?\s*$/.test(text) && <span data-calc-preview="" className="block text-right text-sm text-muted">= {result.value.toFixed(2)}</span>}
    {showError && !result.ok && <span id={errorId} role="alert" className="block text-xs text-danger">{result.error}</span>}
  </div>;
}
