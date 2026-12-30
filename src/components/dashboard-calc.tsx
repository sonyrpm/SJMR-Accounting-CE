import { useEffect, useRef, useState } from "react";
import { Button, Card } from "@/components/ui";
import { evaluateExpr, formatCalcNumber, calcEnterAction } from "@/lib/calc-expr";

const KEY = "sjmr.calc.history";

type Row = { expr: string; result: string };

function readHistory(): Row[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || "[]") as Row[];
    return Array.isArray(parsed) ? parsed.filter((row) => row && row.expr && row.result).slice(0, 30) : [];
  } catch {
    return [];
  }
}

export function DashboardCalc({ size }: { size: string }) {
  const [expr, setExpr] = useState("");
  const [error, setError] = useState("");
  const [history, setHistory] = useState<Row[]>([]);
  const [ask, setAsk] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const enters = useRef(0);
  const span = size === "small" ? "col-span-12 lg:col-span-3" : size === "large" ? "col-span-12 lg:col-span-6" : "col-span-12 lg:col-span-4";
  const minH = size === "large" ? "min-h-72" : "min-h-44";
  const text = size === "small" ? "text-sm" : size === "large" ? "text-lg" : "text-base";

  useEffect(() => {
    setHistory(readHistory());
  }, []);

  const focus = () => inputRef.current?.focus();

  const clearDisplay = () => {
    setExpr("");
    setError("");
    enters.current = 0;
    focus();
  };

  const run = () => {
    const result = evaluateExpr(expr, "basic");
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError("");
    const row = { expr: expr.trim(), result: result.text };
    const next = [row, ...history].slice(0, 30);
    setHistory(next);
    localStorage.setItem(KEY, JSON.stringify(next));
    setExpr(result.text);
  };

  return (
    <div className={span}>
      <Card className={`h-full ${minH}`}>
        <h2 className="text-sm font-semibold">Calculator</h2>
        <p className="text-[11px] text-muted">Left to right. Enter calculates. Enter on a result, or Space, clears the display. History stays.</p>
        <label className="sr-only" htmlFor="sjmr-calc-input">Calculator expression input</label>
        <input
          id="sjmr-calc-input"
          ref={inputRef}
          className={`mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 ${text}`}
          value={expr}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "sjmr-calc-error" : undefined}
          placeholder="10+10+20"
          onChange={(e) => {
            setExpr(e.target.value);
            setError("");
            enters.current = 0;
          }}
          onKeyDown={(e) => {
            if (e.key === " " || e.code === "Space") {
              e.preventDefault();
              clearDisplay();
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              enters.current += 1;
              if (calcEnterAction(expr, enters.current) === "clear") {
                clearDisplay();
                return;
              }
              run();
              return;
            }
            if (e.key === "Backspace" || e.key === "Delete") enters.current = 0;
          }}
          onBlur={() => {
            enters.current = 0;
          }}
        />
        {error ? <p id="sjmr-calc-error" className="mt-1 text-xs text-danger" role="alert">{error}</p> : null}
        <div className="mt-2 flex gap-2">
          <Button type="button" variant="secondary" aria-label="Clear input" onClick={() => { clearDisplay(); }}>C</Button>
          <Button type="button" variant="secondary" aria-label="Backspace" onClick={() => { setExpr((prev) => prev.slice(0, -1)); setError(""); enters.current = 0; focus(); }}>⌫</Button>
        </div>
        <div className="mt-3 flex items-center justify-between">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">History</p>
          <button type="button" className="text-xs text-muted hover:text-danger" aria-label="Clear calculation history" onClick={() => setAsk(true)}>Clear all</button>
        </div>
        <ul className="mt-1 max-h-28 space-y-1 overflow-auto text-sm">
          {history.map((row, index) => (
            <li key={`${row.expr}-${index}`}>
              <button type="button" className="w-full truncate text-left" onClick={() => { setExpr(row.expr); setError(""); enters.current = 0; focus(); }}>
                {row.expr} = {formatCalcNumber(Number(row.result), true) || row.result}
              </button>
            </li>
          ))}
        </ul>
        {ask ? (
          <div className="mt-2 rounded-md border border-border p-2 text-sm">
            <p>Clear calculation history?</p>
            <div className="mt-2 flex gap-2">
              <Button type="button" variant="secondary" onClick={() => setAsk(false)}>Cancel</Button>
              <Button type="button" variant="danger" onClick={() => { setHistory([]); localStorage.removeItem(KEY); setAsk(false); focus(); }}>Clear</Button>
            </div>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
