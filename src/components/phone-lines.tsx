import { useState } from "react";
import { Delete } from "lucide-react";
import { Button, FormDialog } from "@/components/ui";
import { padCalc, padPress, padResult, padStart, type LineState } from "@/lib/phone-lines";

/** Fix 821: phone-only line card and amount pad, shared by Split by expense and Expense entry. The PC screens do not use this file. */

const shown = (text: string) => text.replace(/\*/g, "×").replace(/\//g, "÷").replace(/-/g, "−");

/** The amount is the only tinted, bold box on a line, on the right of its own row. A tap opens the amount pad. */
export function LineAmount({ label, amount, state, num, onOpen, disabled }: { label: string; amount: number; state: LineState; num: (n: number) => string; onOpen: () => void; disabled?: boolean }) {
  const on = state === "filled" || state === "noAccount";
  return <button type="button" aria-label={label} disabled={disabled} onClick={onOpen} data-line-amount={on ? "filled" : "empty"}
    className={`flex h-13 w-36 shrink-0 items-center justify-end rounded-xl px-3 text-right text-xl tabular-nums disabled:opacity-50 ${on ? "border-2 border-primary bg-primary/10 font-bold text-fg" : "border-2 border-dashed border-border-strong bg-surface font-semibold text-muted"}`}>
    {Number.isFinite(amount) ? num(amount) : "?"}
  </button>;
}

/** One line: number (or a tick) and the account on top; description and amount on one row under it; a note under that when something is missing. */
export function LineCard({ lead, account, remove, description, amount, note, extra, muted, ...rest }: {
  lead: React.ReactNode; account: React.ReactNode; remove: React.ReactNode; description: React.ReactNode; amount: React.ReactNode;
  note?: React.ReactNode; extra?: React.ReactNode; muted?: boolean; [data: `data-${string}`]: string;
}) {
  return <div {...rest} className={`space-y-2 rounded-xl border border-border bg-surface p-2.5 ${muted ? "opacity-60" : ""}`}>
    <div className="flex items-center gap-2">{lead}<div className="min-w-0 flex-1">{account}</div>{remove}</div>
    <div className="flex items-center gap-3 pl-9"><div className="min-w-0 flex-1">{description}</div>{amount}</div>
    {note && <div className="pl-9 text-[13px] font-semibold">{note}</div>}
    {extra}
  </div>;
}

/** The round line number: teal when the line has an amount, grey when it does not. */
export function LineNumber({ n, on }: { n: number; on: boolean }) {
  return <span aria-hidden="true" className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-[13px] font-bold ${on ? "bg-primary text-primary-fg" : "bg-sunken text-fg"}`}>{n}</span>;
}

/** The amount pad: names the expense on top, shows the sum and its answer, and offers what is left of the amount paid. */
export function AmountPad({ title, subtitle, amount, calc, rest, num, onDone, onNext, onClose }: {
  title: string; subtitle?: string; amount: number; calc?: string; rest?: number; num: (n: number) => string;
  onDone: (amount: number, calc: string) => void; onNext?: (amount: number, calc: string) => void; onClose: () => void;
}) {
  const [text, setText] = useState(() => padStart(amount, calc));
  const result = padResult(text);
  const press = (key: string) => setText((t) => padPress(t, key));
  const finish = (go?: (a: number, c: string) => void) => { if (result.ok && go) go(result.value, padCalc(text)); };
  const key = (label: string, value: string, name?: string, quiet?: boolean) => <button key={value} type="button" aria-label={name} onClick={() => press(value)}
    className={`h-13 rounded-xl text-[22px] font-medium ${quiet ? "bg-sunken font-semibold" : "border border-border bg-surface"}`}>{label}</button>;
  return <FormDialog title={`Amount for ${title}`} onClose={onClose} footer={<>
    {onNext && <Button variant="secondary" className="min-h-13 flex-1" disabled={!result.ok} onClick={() => finish(onNext)}>Next line ›</Button>}
    <Button className="min-h-13 flex-1" disabled={!result.ok} onClick={() => finish(onDone)}>OK</Button></>}>
    <div className="space-y-3" data-amount-pad="">
      {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
      <output aria-label="Amount being typed" className="flex h-16 items-center justify-end rounded-xl border-2 border-primary bg-primary/10 px-4 text-[30px] font-bold tabular-nums">{text ? shown(text) : "0.00"}</output>
      <div className="flex justify-between gap-2 text-sm">
        <span className="tabular-nums text-muted" data-pad-answer="">{result.ok ? `= ${num(result.value)}` : result.error}</span>
        {rest !== undefined && result.ok && <span className="font-semibold tabular-nums text-warn">After this line: {num(Math.max(0, rest - result.value))} left</span>}
      </div>
      <div className="flex flex-wrap gap-2">
        {rest !== undefined && rest > 0 && <Button variant="secondary" onClick={() => setText(String(rest))}>Put the {num(rest)} left here</Button>}
        <Button variant="secondary" disabled={!text} onClick={() => setText("")}>Clear</Button>
      </div>
      <div className="grid grid-cols-4 gap-2" data-pad-keys="">
        {key("7", "7")}{key("8", "8")}{key("9", "9")}{key("÷", "/", "Divided by", true)}
        {key("4", "4")}{key("5", "5")}{key("6", "6")}{key("×", "*", "Times", true)}
        {key("1", "1")}{key("2", "2")}{key("3", "3")}{key("−", "-", "Minus", true)}
        {key(".", ".", "Point")}{key("0", "0")}
        <button type="button" aria-label="Delete last" onClick={() => press("back")} className="grid h-13 place-items-center rounded-xl bg-sunken"><Delete size={22} aria-hidden="true" /></button>
        {key("+", "+", "Plus", true)}
      </div>
    </div>
  </FormDialog>;
}
