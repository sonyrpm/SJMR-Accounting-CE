import type { ReactNode } from "react";
import { Button, Input, Select } from "@/components/ui";
import { RETURN_EVERY, newReturn, rateCode, activeRates, returnAccounts, returnBoxes, type GeneralTaxDraft, type TaxForm } from "@/lib/general-tax-form";
import { MAX_RETURN_BOXES, RETURN_MONTHS, RETURN_SOURCES, payBoxGaps, periodOf, sourceText, type GeneralReturn, type ReturnBox } from "@/lib/tax/packs/gen/tax-return";
import { GEN_PART_ACCOUNTS, taxAccountsOf } from "@/lib/tax/packs/gen/profile";
import { accountSetup } from "@/lib/general-tax-form";
import { formatDate, localTodayISO } from "@/lib/utils";

type BoxProps = { label: string; path: string; error?: string; children: ReactNode; className?: string };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const GROUPS: Array<{ label: string; list: Array<keyof typeof RETURN_SOURCES> }> = [
  { label: "Sales", list: ["sales-tax", "sales-std", "sales-red", "sales-zero", "sales-exempt", "sales-out", "sales", "out"] },
  { label: "Purchases", list: ["buy-tax", "buy-zero", "buy", "in", "lost"] },
  { label: "Reverse charge", list: ["rc-value", "rc-out", "rc-in"] },
  { label: "Other", list: ["calc", "typed", "other-out", "other-in", "earlier", "credit"] },
];

/** Fix 958: Settings > Tax, section "Tax return": the period, the due date and the boxes of the form. */
export function GeneralReturnSetup({ form, err, Box, tick, link, account, set }: {
  form: TaxForm;
  err: (path: string) => string | undefined;
  Box: (p: BoxProps) => ReactNode;
  tick: (on: boolean, change: (on: boolean) => void) => ReactNode;
  link: (label: string, aria: string, press: () => void, danger?: boolean, disabled?: boolean) => ReactNode;
  account: (own: string, pick: (code: string) => void) => ReactNode;
  set: (patch: Partial<GeneralTaxDraft>) => void;
}) {
  const d = form.setup;
  const r = d.taxReturn;
  const today = localTodayISO();
  const put = (patch: Partial<GeneralReturn>) => r && set({ taxReturn: { ...r, ...patch } });
  const head = tick(Boolean(r), (on) => set({ taxReturn: on ? newReturn(form, today) : null }));
  if (!r) return <>{head}</>;
  const boxes = (list: ReturnBox[], patch: Partial<GeneralReturn> = {}) => put({ boxes: list, ...patch });
  const putBox = (i: number, patch: Partial<ReturnBox>) => {
    const was = r.boxes[i].no;
    const list = r.boxes.map((b, j) => (j === i ? { ...b, ...patch } : b));
    // the box to pay keeps its place when its number is typed again
    boxes(list, patch.no != null && was && was === r.payBox ? { payBox: patch.no } : {});
  };
  const move = (i: number) => { const list = [...r.boxes]; [list[i - 1], list[i]] = [list[i], list[i - 1]]; boxes(list); };
  const own = returnAccounts(d);
  const codes = activeRates(form.rates).map(rateCode).filter(Boolean);
  const options = (now: string) => {
    const known = new Set<string>([...Object.keys(RETURN_SOURCES), ...own.map((a) => `${a.side === "output" ? "outacc" : "inacc"}:${a.code}`), ...codes.flatMap((c) => [`sales@${c}`, `out@${c}`, `buy@${c}`, `in@${c}`])]);
    return (
      <>
        {now && !known.has(now) ? <option value={now}>{sourceText(now, own)}</option> : null}
        {!now ? <option value="">Choose</option> : null}
        {GROUPS.map((g) => <optgroup key={g.label} label={g.label}>{g.list.map((s) => <option key={s} value={s}>{RETURN_SOURCES[s]}</option>)}</optgroup>)}
        {own.length ? <optgroup label="One tax">{own.map((a) => { const s = `${a.side === "output" ? "outacc" : "inacc"}:${a.code}`; return <option key={s} value={s}>{sourceText(s, own)}</option>; })}</optgroup> : null}
        {codes.length ? <optgroup label="One rate">{codes.flatMap((c) => (["sales", "out", "buy", "in"] as const).map((k) => <option key={`${k}@${c}`} value={`${k}@${c}`}>{sourceText(`${k}@${c}`)}</option>))}</optgroup> : null}
      </>
    );
  };
  const p = RETURN_MONTHS.includes(r.months as 1) && r.startMonth >= 1 ? periodOf({ ...r, dueDays: Math.max(0, r.dueDays) }, today) : null;
  const tax = taxAccountsOf(accountSetup(d));
  const side = (s: "output" | "input") => tax.filter((a) => a.side === s).map((a) => a.code);
  const gaps = r.boxes.some((b) => b.no && b.no === r.payBox) ? payBoxGaps(r, { reverseCharge: d.reverseCharge, claims: d.inputRecovery !== "no", outputs: side("output"), inputs: side("input") }) : [];
  const first = GEN_PART_ACCOUNTS[0].output;

  return (
    <>
      {head}
      <div className="grid grid-cols-2 items-start gap-3 @xl:grid-cols-4">
        <Box label="You send it" path="taxReturn.months" error={err("taxReturn.months")}><Select value={r.months} onChange={(e) => put({ months: Number(e.target.value) })}>{RETURN_MONTHS.map((m) => <option key={m} value={m}>{RETURN_EVERY[m]}</option>)}</Select></Box>
        <Box label={r.months === 1 ? "Year starts in" : "A period starts in"} path="taxReturn.startMonth" error={err("taxReturn.startMonth")}><Select value={r.startMonth} onChange={(e) => put({ startMonth: Number(e.target.value) })}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select></Box>
        <Box label="Due, days after the period" path="taxReturn.dueDays" error={err("taxReturn.dueDays")}><Input type="number" min={0} max={366} step={1} value={r.dueDays < 0 ? "" : r.dueDays} onChange={(e) => put({ dueDays: e.target.value === "" ? -1 : Number(e.target.value) })} /></Box>
        <Box label="First period starts on" path="taxReturn.since" error={err("taxReturn.since")}><Input type="date" value={r.since} onChange={(e) => put({ since: e.target.value })} /></Box>
      </div>
      {p ? <p className="text-xs text-muted" data-return-period>Now: {formatDate(p.from)} to {formatDate(p.to)}, due on {formatDate(p.due)}.</p> : null}
      <div className="grid gap-2" data-return-boxes>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-medium">Boxes of the form</h4>
          {link("Fill in the usual boxes", "Fill in the usual boxes for this tax setup", () => put(returnBoxes(form)))}
        </div>
        <p className="text-xs text-muted">Make them look like the form of your tax office. SJMR fills in the figures. A box that adds up others needs them above it.</p>
        {err("taxReturn.boxes") ? <p className="text-xs text-danger" data-path="taxReturn.boxes" data-box-error>{err("taxReturn.boxes")}</p> : null}
        <div className="divide-y divide-border border-y border-border">
          <div aria-hidden className="hidden grid-cols-[3.25rem_minmax(0,1fr)_minmax(0,1fr)_3.75rem] gap-2 py-1 text-xs font-medium text-muted @md:grid"><span>Box</span><span>Text</span><span>Shows</span><span /></div>
          {r.boxes.map((b, i) => {
            const at = `taxReturn.boxes.${i}`, name = b.no || String(i + 1);
            const cell = (key: string, body: ReactNode, className = "") => <div className={`min-w-0 ${className}`} data-path={`${at}.${key}`}>{body}{err(`${at}.${key}`) ? <p className="mt-1 text-xs text-danger" data-box-error>{err(`${at}.${key}`)}</p> : null}</div>;
            return (
              <div key={i} className="grid grid-cols-[3.25rem_minmax(0,1fr)_3.75rem] items-start gap-2 py-2 @md:grid-cols-[3.25rem_minmax(0,1fr)_minmax(0,1fr)_3.75rem]" data-return-box={i}>
                {cell("no", <Input maxLength={8} aria-label={`Number of box ${i + 1}`} value={b.no} onChange={(e) => putBox(i, { no: e.target.value.trim() })} />)}
                {cell("text", <Input maxLength={120} aria-label={`Text of box ${name}`} title={b.text} value={b.text} onChange={(e) => putBox(i, { text: e.target.value })} />)}
                <div className="col-span-2 col-start-2 row-start-2 grid gap-2 @md:col-span-1 @md:col-start-3 @md:row-start-1">
                  {cell("src", <Select aria-label={`What box ${name} shows`} value={b.src} onChange={(e) => putBox(i, { src: e.target.value, ...(e.target.value === "calc" ? { calc: b.calc ?? "" } : { calc: undefined }) })}>{options(b.src)}</Select>)}
                  {b.src === "calc" ? cell("calc", <Input maxLength={80} placeholder="2 + 3 - 5" aria-label={`Boxes added up in box ${name}`} value={b.calc ?? ""} onChange={(e) => putBox(i, { calc: e.target.value })} />) : null}
                </div>
                <div className="flex justify-end">
                  {link("↑", `Move box ${name} up`, () => move(i), false, i === 0)}
                  {link("×", `Remove box ${name}`, () => boxes(r.boxes.filter((_, j) => j !== i)), true)}
                </div>
              </div>
            );
          })}
        </div>
        {r.boxes.length < MAX_RETURN_BOXES ? <div><Button type="button" variant="secondary" onClick={() => boxes([...r.boxes, { no: String(r.boxes.length + 1), text: "", src: "" }])}>Add a box</Button></div> : null}
      </div>
      <div className="grid gap-3 @lg:grid-cols-2">
        <Box label="Box with the amount to pay" path="taxReturn.payBox" error={err("taxReturn.payBox")}>
          <Select value={r.boxes.some((b) => b.no === r.payBox) ? r.payBox : ""} onChange={(e) => put({ payBox: e.target.value })}>{r.boxes.some((b) => b.no === r.payBox) ? null : <option value="">Choose</option>}{r.boxes.map((b, i) => <option key={i} value={b.no}>{b.no} {b.text}</option>)}</Select>
        </Box>
        <Box label="Figures on the form" path="taxReturn.whole"><Select value={r.whole ? "whole" : "exact"} onChange={(e) => put({ whole: e.target.value === "whole" })}><option value="exact">With decimals</option><option value="whole">Whole numbers only</option></Select></Box>
        <div className="min-w-0 @lg:col-span-2">{account(r.account, (code) => put({ account: code }))}{err("taxReturn.account") ? <p className="mt-1 text-xs text-danger" data-path="taxReturn.account" data-box-error>{err("taxReturn.account")}</p> : null}</div>
      </div>
      {gaps.length ? <p className="text-sm text-warn" data-return-gaps>The box with the amount to pay does not hold {gaps.join(" and ")}. It will differ from your books.</p> : null}
      <p className="text-xs text-muted">When you mark a return as sent, SJMR moves the tax of the period from {first} and the other tax accounts to the account above. The period is then locked: changes ask for the Hi-Sec PIN.</p>
    </>
  );
}
