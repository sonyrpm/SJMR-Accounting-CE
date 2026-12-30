/**
 * Fix 954: Settings > Tax of a General company. The person picks how tax is charged, fills in the sections that matter and sees an
 * example invoice change while typing. Nothing is active before "Review and activate"; saved documents never change.
 * The rules without React are in lib/general-tax-form.ts. (Fix 639 / 647-649: the setup, extra taxes, accounts, a draft for later.)
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Card, FormDialog, Input, Select } from "@/components/ui";
import { TaxPatterns } from "@/components/general-tax-fields";
import { GeneralReturnSetup } from "@/components/general-return-setup";
import { GeneralTaxExample } from "@/components/general-tax-example";
import { getGeneralTax, saveGeneralTax, saveGeneralTaxDraft, type GeneralTaxState } from "@/lib/server/general-tax";
import { listAccounts } from "@/lib/server/ledger";
import { TAX_CATEGORIES, TAX_SCOPE_LABEL, TAX_SCOPES } from "@/lib/tax-code";
import { GEN_EXTRA_ACCOUNTS, GEN_PART_ACCOUNTS } from "@/lib/tax/packs/gen/profile";
import { RETURN_ACCOUNT } from "@/lib/tax/packs/gen/tax-return";
import { useSettingsCardGuard } from "@/lib/unsaved";
import { useApp } from "@/lib/use-app";
import { cn } from "@/lib/utils";
import {
  EXTRAS_WITH_REVERSE, KIND_LABEL, MAX_EXTRAS, MAX_RATES, REVERSE_WITH_NO_CLAIM, activeRates, applyPattern, draftTextOf, formChanges, formOfDraft, formPayload, formProblems, formSummaries,
  changeRate, freeTaxCode, newWht, whtAccounts, MAX_WHT, WHT_BASE_WORD, type WhtDraft, generalDraftOf, taxedCodes, tickExtraRate, isSample, isTaxed, newRate, patternOf, rateDraftsOf, taxChartAccounts, withFreeAccounts,
  type ChartAccount, type GeneralTaxDraft, type RateDraft, type Section, type TaxForm,
} from "@/lib/general-tax-form";

const formOf = (state: GeneralTaxState): TaxForm => ({ setup: { ...generalDraftOf(JSON.stringify(state.value)), rates: [] }, rates: rateDraftsOf(state.rates) });

function Box({ label, path, error, children, className }: { label: string; path: string; error?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)} data-path={path}>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
        {children}
      </label>
      {error ? <p className="mt-1 text-xs text-danger" data-box-error>{error}</p> : null}
    </div>
  );
}

function Tick({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-start gap-3 py-1.5 text-sm">
      <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="font-medium">{label}</span>{hint ? <span className="block text-xs text-muted">{hint}</span> : null}</span>
    </label>
  );
}

const LinkButton = ({ danger, ...props }: { danger?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" {...props} className={cn("min-h-11 rounded px-2 text-sm font-medium disabled:opacity-50", danger ? "text-danger" : "text-primary")} />
);

export function GeneralTaxCard({ onSaved }: { onSaved?: () => void }) {
  const { staff, can } = useApp();
  const role = String(staff?.role || "").toUpperCase();
  const admin = role === "ADMIN" || role === "SUPERADMIN";
  const [base, setBase] = useState<TaxForm | null>(null);
  const [form, setFormState] = useState<TaxForm | null>(null);
  const [draft, setDraft] = useState("");
  const [documents, setDocuments] = useState(0);
  const [chart, setChart] = useState<ChartAccount[]>([]);
  const [open, setOpen] = useState<Record<Section, boolean>>({ basics: true, rates: true, extra: false, buy: false, wht: false, ret: false, adv: false });
  const [details, setDetails] = useState<RateDraft | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void getGeneralTax()
      .then((state) => {
        const now = formOf(state);
        setBase(now);
        setDraft(state.draft || "");
        setDocuments(state.documents);
        setFormState(state.draft ? formOfDraft(state.draft, now) : now);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "The tax setup could not be read."));
  }, []);
  const seesChart = can("accounts", "view");
  useEffect(() => {
    // only to show the accounts by name; without the right to see the chart the suggested accounts are used
    if (seesChart) void listAccounts({ data: {} }).then((rows) => setChart(rows)).catch(() => undefined);
  }, [seesChart]);

  const changes = useMemo(() => (base && form ? formChanges(base, form) : []), [base, form]);
  const problems = useMemo(() => (form ? formProblems(form) : []), [form]);
  const kept = Boolean(draft && base && form && draftTextOf(formOfDraft(draft, base)) === draftTextOf(form));
  useSettingsCardGuard("general-tax", changes.length > 0 && !kept);

  if (!form || !base) return <Card>{error ? <Alert tone="danger">{error}</Alert> : <p className="text-sm text-muted">Loading…</p>}</Card>;

  const d = form.setup;
  const change = (next: TaxForm) => {
    setMessage("");
    setError("");
    setFormState({ ...next, setup: withFreeAccounts(next.setup, chart) });
  };
  const set = (patch: Partial<GeneralTaxDraft>) => change({ ...form, setup: { ...d, ...patch } });
  const setRates = (rates: RateDraft[]) => change({ ...form, rates });
  const putRate = (i: number, patch: Partial<RateDraft>) => {
    const next = changeRate(form, i, patch); // Fix 956: an extra tax that goes on this rate follows its new name
    if (details === form.rates[i]) setDetails(next.rates[i]);
    change(next);
  };
  const pick = (id: ReturnType<typeof patternOf>) => {
    change(applyPattern(form, id, true));
    setOpen((o) => ({ ...o, extra: id === "levies" || id === "two" || id === "goods", buy: id === "sales" }));
  };
  const err = (path: string) => problems.find((p) => p.path === path && (showAll || !p.empty))?.text;
  const summary = formSummaries(form);
  const usual = activeRates(form.rates)[0];
  const locked = busy || !admin;

  function section(id: Section, title: string, body: ReactNode, off = locked) {
    const wrong = problems.some((p) => p.section === id && (showAll || !p.empty));
    return (
      <details open={open[id]} className="group border-t border-border first:border-0" data-tax-section={id} onToggle={(e) => { const now = e.currentTarget.open; setOpen((o) => (o[id] === now ? o : { ...o, [id]: now })); }}>
        <summary className="flex min-h-12 cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 px-4 py-3 [&::-webkit-details-marker]:hidden">
          <span className="text-sm font-semibold"><span aria-hidden className="me-2 inline-block text-primary transition-transform group-open:rotate-90">›</span>{title}</span>
          <span className={cn("text-end text-xs", wrong ? "text-danger" : "text-muted")}>{wrong ? "Needs a change" : summary[id]}</span>
        </summary>
        <fieldset disabled={off} className="m-0 grid min-w-0 gap-4 border-0 px-4 pb-5 pt-1">{body}</fieldset>
      </details>
    );
  }

  const accountBox = (label: string, path: string, side: "output" | "input", own: string, suggested: string, newName: string, onPick: (code: string) => void) => {
    const code = own || suggested;
    const list = taxChartAccounts(chart, side);
    const free = freeTaxCode(suggested, chart, side);
    const extra = [...new Set([code, free])].filter((c) => !list.some((a) => a.code === c));
    return (
      <Box label={label} path={path}>
        <Select value={code} aria-label={`${label}, ${newName}`} onChange={(e) => onPick(e.target.value === suggested ? "" : e.target.value)}>
          {extra.map((c) => <option key={c} value={c}>{c} · {newName}{chart.length ? " (new account)" : ""}</option>)}
          {list.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}
        </Select>
      </Box>
    );
  };

  function startReview() {
    setShowAll(true);
    const first = problems[0];
    if (!first) return setReview(true);
    setOpen((o) => ({ ...o, [first.section]: true }));
    if (first.path.endsWith(".more")) setDetails(form!.rates[Number(first.path.split(".")[1])] ?? null);
    window.setTimeout(() => {
      const at = root.current?.querySelector<HTMLElement>(`[data-path="${first.path}"]`);
      at?.scrollIntoView({ block: "center" });
      at?.querySelector<HTMLElement>("input, select, button")?.focus({ preventScroll: true });
    }, 60);
  }

  async function run(work: () => Promise<void>, failed: string) {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : failed);
    } finally {
      setBusy(false);
    }
  }

  const activate = () => run(async () => {
    const state = await saveGeneralTax({ data: formPayload(form, base.rates) });
    const now = formOf(state);
    setBase(now);
    setFormState(now);
    setDraft("");
    setDetails(null);
    setShowAll(false);
    setDocuments(state.documents);
    setMessage("Active. New documents use this tax setup. Other SJMR windows that are open need a reload (F5).");
    onSaved?.();
  }, "The tax setup could not be saved.").finally(() => setReview(false));

  const saveLater = () => run(async () => {
    const text = draftTextOf(form);
    await saveGeneralTaxDraft({ data: { draft: text } });
    setDraft(text);
    setMessage("Kept for later. It is not active: documents still use the active setup.");
  }, "It could not be kept.");

  const undo = () => run(async () => {
    if (draft) await saveGeneralTaxDraft({ data: { draft: "" } });
    setDraft("");
    setFormState(base);
    setDetails(null);
    setShowAll(false);
  }, "The changes could not be undone.");

  const rateRow = (r: RateDraft, i: number) => (
    <div key={r.id || `new-${i}`} className="grid gap-2 rounded-lg border border-border p-3" data-rate={i}>
      <div className="grid grid-cols-2 items-start gap-2 @xl:grid-cols-[minmax(0,1.6fr)_6rem_minmax(0,1fr)_auto]">
        <Box label={r === usual ? "Rate used on new lines" : "Rate"} path={`rates.${i}.name`} error={err(`rates.${i}.name`)}><Input maxLength={50} aria-label={`Name of rate ${i + 1}`} value={r.name} onChange={(e) => putRate(i, { name: e.target.value })} /></Box>
        <Box label="Percent" path={`rates.${i}.pct`} error={err(`rates.${i}.pct`)}><Input type="number" min={0} max={100} step="any" aria-label={`Percent of rate ${i + 1}`} disabled={!isTaxed(r.category)} value={isTaxed(r.category) ? r.pct : "0"} onChange={(e) => putRate(i, { pct: e.target.value })} /></Box>
        <Box label="Kind" path={`rates.${i}.category`} error={err(`rates.${i}.category`)}>
          <Select aria-label={`Kind of rate ${i + 1}`} value={r.category} onChange={(e) => { const category = e.target.value as RateDraft["category"]; putRate(i, { category, ...(isTaxed(category) ? (isTaxed(r.category) ? {} : { pct: "" }) : { pct: "0" }) }); }}>
            {TAX_CATEGORIES.map((c) => <option key={c} value={c}>{KIND_LABEL[c]}</option>)}
          </Select>
        </Box>
        <div className="flex flex-wrap items-center pt-5">
          <LinkButton aria-expanded={details === r} aria-label={`Details of rate ${r.name || i + 1}`} onClick={() => setDetails(details === r ? null : r)}>Details</LinkButton>
          <LinkButton danger aria-label={`Remove rate ${r.name || i + 1}`} onClick={() => setRates(form.rates.filter((_, j) => j !== i))}>Remove</LinkButton>
        </div>
      </div>
      {err(`rates.${i}.more`) ? <p className="text-xs text-danger" data-path={`rates.${i}.more`} data-box-error>{err(`rates.${i}.more`)}</p> : null}
      {details === r ? (
        <div className="grid gap-3 border-t border-border pt-3 @md:grid-cols-2" data-rate-details>
          <Box label="Short code" path={`rates.${i}.code`}><Input maxLength={20} placeholder={r.name || "Same as the name"} value={r.code} onChange={(e) => putRate(i, { code: e.target.value })} /></Box>
          <Box label="Name printed for customers" path={`rates.${i}.label`}><Input maxLength={40} value={r.label} onChange={(e) => putRate(i, { label: e.target.value })} /></Box>
          <Box label="Used on" path={`rates.${i}.scope`}>
            <Select value={r.scope} onChange={(e) => putRate(i, { scope: e.target.value as RateDraft["scope"] })}>{TAX_SCOPES.map((c) => <option key={c} value={c}>{TAX_SCOPE_LABEL[c]}</option>)}</Select>
          </Box>
          <Box label="Tax office" path={`rates.${i}.authority`}><Input maxLength={40} value={r.authority} onChange={(e) => putRate(i, { authority: e.target.value })} /></Box>
          {isTaxed(r.category) ? null : <Box label="Reason printed on the invoice" path={`rates.${i}.exemptReason`} className="@md:col-span-2"><Input maxLength={120} value={r.exemptReason} onChange={(e) => putRate(i, { exemptReason: e.target.value })} /></Box>}
          <Box label="Valid from" path={`rates.${i}.validFrom`}><Input type="date" value={r.validFrom} onChange={(e) => putRate(i, { validFrom: e.target.value })} /></Box>
          <Box label="Valid to" path={`rates.${i}.validTo`}><Input type="date" value={r.validTo} onChange={(e) => putRate(i, { validTo: e.target.value })} /></Box>
          <p className="text-xs text-muted @md:col-span-2">A new percent from a date: give the old rate a last day, then add a rate with the same short code and the first day.</p>
          <div className="flex flex-wrap gap-2 @md:col-span-2">
            {r !== usual && isTaxed(r.category) ? <Button type="button" variant="secondary" onClick={() => setRates([r, ...form.rates.filter((_, j) => j !== i)])}>Use on new lines</Button> : null}
            {r.id && r !== usual ? <Button type="button" variant="secondary" onClick={() => putRate(i, { active: false })}>Switch off</Button> : null}
          </div>
        </div>
      ) : null}
    </div>
  );

  const off = form.rates.filter((r) => !r.active);
  const claimable = d.inputRecovery !== "no";
  const reverseBlocked = !d.reverseCharge && (d.extras.length ? EXTRAS_WITH_REVERSE : !claimable ? REVERSE_WITH_NO_CLAIM : "");
  const putExtra = (i: number, patch: Partial<GeneralTaxDraft["extras"][number]>) => set({ extras: d.extras.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const putPart = (i: number, patch: Partial<GeneralTaxDraft["parts"][number]>) => set({ parts: d.parts.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const tax = d.taxName.trim() || "Tax";
  const putWht = (i: number, patch: Partial<WhtDraft>) => set({ withholding: d.withholding.map((x, j) => (j === i ? { ...x, ...patch } : x)) });

  // Fix 957: also shown for a company without a tax of its own
  const withholding = section("wht", "Tax kept back from a payment", (
    <>
      <Tick label="A part of a payment is kept back and paid to the tax office" hint="Called withholding tax. The invoice stays in full. The amount and the certificate number are typed on the receipt or the vendor payment." checked={d.withholding.length > 0} onChange={(on) => set({ withholding: on ? [newWht([])] : [] })} />
      {d.withholding.map((w, i) => {
        const own = whtAccounts(w, i), name = w.name.trim() || `Tax ${i + 1}`;
        return (
          <div key={w.id} className="grid grid-cols-2 items-start gap-2 rounded-lg border border-border p-3" data-wht={i}>
            <Box label="It is called" path={`withholding.${i}.name`} error={err(`withholding.${i}.name`)}><Input maxLength={30} aria-label={`Name of tax kept back ${i + 1}`} value={w.name} onChange={(e) => putWht(i, { name: e.target.value })} /></Box>
            <Box label="Usual percent" path={`withholding.${i}.pct`} error={err(`withholding.${i}.pct`)}><Input type="number" min={0} max={100} step="any" aria-label={`Percent of tax kept back ${i + 1}`} value={w.pct} onChange={(e) => putWht(i, { pct: e.target.value })} /></Box>
            <Box label="Worked out on" path={`withholding.${i}.base`}>
              <Select aria-label={`Base of tax kept back ${i + 1}`} value={w.base} onChange={(e) => putWht(i, { base: e.target.value as WhtDraft["base"] })}>{(["net", "total", "tax"] as const).map((b) => <option key={b} value={b}>{WHT_BASE_WORD[b].replace(/^t/, "T")}</option>)}</Select>
            </Box>
            <Box label="Kept back by" path={`withholding.${i}.scope`}>
              <Select aria-label={`Who keeps back tax ${i + 1}`} value={w.scope} onChange={(e) => putWht(i, { scope: e.target.value as WhtDraft["scope"] })}><option value="both">Customers and us</option><option value="sales">Customers only</option><option value="purchases">Only us, from vendors</option></Select>
            </Box>
            {w.scope !== "purchases" ? <div className="col-span-full min-w-0">{accountBox("Account for what customers keep back (we claim it)", `withholding.${i}.asset`, "input", w.asset, own.asset, `${name} kept back by customers`, (asset) => putWht(i, { asset }))}</div> : null}
            {w.scope !== "sales" ? <div className="col-span-full min-w-0">{accountBox("Account for what we keep back from vendors (we owe it)", `withholding.${i}.liability`, "output", w.liability, own.liability, `${name} kept back from vendors`, (liability) => putWht(i, { liability }))}</div> : null}
            <div className="col-span-full"><LinkButton danger aria-label={`Remove tax kept back ${name}`} onClick={() => set({ withholding: d.withholding.filter((_, j) => j !== i) })}>Remove</LinkButton></div>
          </div>
        );
      })}
      {err("whtAccounts") ? <p className="text-xs text-danger" data-path="whtAccounts" data-box-error>{err("whtAccounts")}</p> : null}
      {d.withholding.length && d.withholding.length < MAX_WHT ? <div><Button type="button" variant="secondary" onClick={() => set({ withholding: [...d.withholding, newWht(d.withholding)] })}>Add another one</Button></div> : null}
    </>
  ));

  // Fix 958: the tax return with the company's own boxes
  const taxReturn = section("ret", "Tax return", (
    <GeneralReturnSetup
      form={form} err={err} Box={Box} set={set}
      tick={(on, put) => <Tick label="SJMR prepares the return with our own boxes" hint="You find it in Reports > Tax > Tax return. SJMR does not send it: you type the figures into the form of your tax office." checked={on} onChange={put} />}
      link={(label, aria, press, danger, off2) => <LinkButton key={label} danger={danger} aria-label={aria} disabled={off2} onClick={press}>{label}</LinkButton>}
      account={(own, put) => accountBox("Account for the tax to pay", "taxReturn.account", "output", own, RETURN_ACCOUNT, "Tax payable (net)", (code) => put(code || RETURN_ACCOUNT))}
    />
  ));

  return (
    <div ref={root} className="@container" data-general-tax-setup>
      <div className="grid gap-4">
        {!admin ? <Alert tone="warn">Only an administrator can change the tax setup. You can change the rates.</Alert> : null}
        {draft ? <Alert tone="warn">This setup was kept for later. It is not active yet.</Alert> : null}
        <TaxPatterns value={patternOf(d)} disabled={locked} onPick={pick} />
        {d.taxOn && isSample(form) ? <p className="text-sm text-warn" data-sample-note>The names and percentages below are samples. Type the figures of your own country before you activate.</p> : null}
        <div className="grid items-start gap-4 @3xl:grid-cols-[minmax(0,1fr)_17rem] @5xl:grid-cols-[minmax(0,1fr)_21rem]">
          <Card className="@container order-2 p-0 @3xl:order-1">
            {section("basics", "Basics", (
              <>
                <Tick label="This company charges a tax" checked={d.taxOn} onChange={(on) => (on && !form.rates.some((r) => r.active && isTaxed(r.category)) ? pick("one") : set({ taxOn: on }))} />
                {d.taxOn ? (
                  <div className="grid gap-3 @lg:grid-cols-3">
                    <Box label="The tax is called" path="taxName" error={err("taxName")}><Input maxLength={20} value={d.taxName} onChange={(e) => set({ taxName: e.target.value })} /></Box>
                    <Box label="Your tax number is called" path="taxIdLabel" error={err("taxIdLabel")}><Input maxLength={30} value={d.taxIdLabel} onChange={(e) => set({ taxIdLabel: e.target.value })} /></Box>
                    <Box label="You type prices" path="pricesIncl" error={err("pricesIncl")}>
                      <Select value={d.pricesIncl ? "incl" : "excl"} onChange={(e) => set({ pricesIncl: e.target.value === "incl" })}><option value="excl">Before tax</option><option value="incl">With the tax inside</option></Select>
                    </Box>
                  </div>
                ) : <p className="text-sm text-muted">Invoices and bills have no tax. Saved documents stay as they are.</p>}
                <p className="text-xs text-muted">Country: {d.countryName || "None"}. It is fixed when the company is created.</p>
              </>
            ))}
            {d.taxOn ? (
              <>
                {section("rates", "Rates", (
                  <>
                    <p className="text-sm text-muted">One list for every rate. The first one is used on new lines.</p>
                    {err("rates") ? <p className="text-xs text-danger" data-path="rates" data-box-error>{err("rates")}</p> : null}
                    {form.rates.map((r, i) => (r.active ? rateRow(r, i) : null))}
                    <div><Button type="button" variant="secondary" disabled={form.rates.length >= MAX_RATES} onClick={() => setRates([...form.rates, newRate()])}>Add a rate</Button></div>
                    {off.length ? (
                      <div className="grid gap-1 text-sm" data-rates-off>
                        <span className="font-medium">Switched off</span>
                        {off.map((r) => <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-muted"><span>{r.name} {Number(r.pct) || 0}%</span><LinkButton aria-label={`Switch on rate ${r.name}`} onClick={() => putRate(form.rates.indexOf(r), { active: true })}>Switch on</LinkButton></div>)}
                      </div>
                    ) : null}
                    <p className="text-xs text-muted">When you remove a rate that saved documents use, it is only switched off, so those documents keep it.</p>
                  </>
                ), busy)}
                {section("extra", "More taxes and levies", (
                  <>
                    <p className="text-sm text-muted">Each one is added on the lines whose rate is ticked, in this order. A line with a rate of 0% never gets one.</p>
                    {d.extras.map((x, i) => (
                      <div key={i} className="grid grid-cols-2 items-start gap-2 rounded-lg border border-border p-3 @xl:grid-cols-3" data-extra={i}>
                        <Box label="Name" path={`extras.${i}.name`} error={err(`extras.${i}.name`)}><Input maxLength={20} aria-label={`Name of tax ${i + 1}`} value={x.name} onChange={(e) => putExtra(i, { name: e.target.value })} /></Box>
                        <Box label="Charged as" path={`extras.${i}.kind`}>
                          <Select aria-label={`How tax ${i + 1} is charged`} value={x.kind} onChange={(e) => putExtra(i, { kind: e.target.value === "fixed" ? "fixed" : "percent", compound: false })}><option value="percent">Percent</option><option value="fixed">Amount per unit</option></Select>
                        </Box>
                        <Box label={x.kind === "fixed" ? "Amount per unit" : "Percent"} path={`extras.${i}.value`} error={err(`extras.${i}.value`)}><Input type="number" min={0} step="any" aria-label={`Figure of tax ${i + 1}`} value={x.value} onChange={(e) => putExtra(i, { value: e.target.value })} /></Box>
                        {x.kind === "percent" ? (
                          <Box label="Worked out on" path={`extras.${i}.compound`}>
                            <Select aria-label={`Base of tax ${i + 1}`} value={x.compound ? "taxes" : "price"} onChange={(e) => putExtra(i, { compound: e.target.value === "taxes" })}><option value="price">The price</option><option value="taxes">The price and the taxes before it</option></Select>
                          </Box>
                        ) : null}
                        <Box label="Used on" path={`extras.${i}.scope`}>
                          <Select aria-label={`Where tax ${i + 1} is used`} value={x.scope} onChange={(e) => putExtra(i, { scope: e.target.value as typeof x.scope })}>{TAX_SCOPES.map((c) => <option key={c} value={c}>{TAX_SCOPE_LABEL[c]}</option>)}</Select>
                        </Box>
                        <div className="col-span-full min-w-0" data-path={`extras.${i}.rates`} role="group" aria-label={`Rates that carry ${x.name || `tax ${i + 1}`}`}>
                          <span className="block text-xs font-medium text-muted">Added on the rates</span>
                          <div className="flex flex-wrap gap-x-5">
                            {taxedCodes(form).map((code) => (
                              <label key={code} className="flex min-h-11 items-center gap-2 text-sm">
                                <input type="checkbox" className="h-5 w-5" checked={!x.rates || x.rates.some((c) => c.toLowerCase() === code.toLowerCase())} onChange={(e) => putExtra(i, { rates: tickExtraRate(form, x, code, e.target.checked) })} />
                                {code}
                              </label>
                            ))}
                          </div>
                          {err(`extras.${i}.rates`) ? <p className="text-xs text-danger" data-box-error>{err(`extras.${i}.rates`)}</p> : null}
                        </div>
                        <div className="col-span-full"><LinkButton danger aria-label={`Remove tax ${x.name || i + 1}`} onClick={() => set({ extras: d.extras.filter((_, j) => j !== i) })}>Remove</LinkButton></div>
                      </div>
                    ))}
                    {d.extras.length < MAX_EXTRAS ? <div><Button type="button" variant="secondary" onClick={() => set({ extras: [...d.extras, { name: "", kind: "percent", value: "", compound: false, scope: "both", output: "", input: "", rates: null }] })}>Add a tax or levy</Button></div> : <p className="text-xs text-muted">Up to {MAX_EXTRAS} more taxes.</p>}
                  </>
                ))}
                {section("buy", "Tax on what you buy", (
                  <>
                    <div className="grid gap-3 @lg:grid-cols-2">
                      <Box label="Tax on supplier bills" path="inputRecovery">
                        <Select value={d.inputRecovery} onChange={(e) => set({ inputRecovery: e.target.value as GeneralTaxDraft["inputRecovery"] })}>
                          <option value="yes">We claim it all back</option><option value="partial">We claim a part back</option><option value="bill">We decide on each bill</option><option value="no">We cannot claim it back</option>
                        </Select>
                      </Box>
                      {d.inputRecovery === "partial" ? <Box label="Part we claim back, %" path="recoverPct" error={err("recoverPct")}><Input type="number" min={0} max={100} step="any" value={d.recoverPct} onChange={(e) => set({ recoverPct: e.target.value })} /></Box> : null}
                    </div>
                    <div data-path="reverseCharge">
                      <Tick label="We sometimes work out the tax ourselves on a supplier bill" hint={reverseBlocked || "Called reverse charge. Often used for services from abroad."} checked={d.reverseCharge} disabled={Boolean(reverseBlocked)} onChange={(on) => set({ reverseCharge: on })} />
                      {err("reverseCharge") ? <p className="text-xs text-danger" data-box-error>{err("reverseCharge")}</p> : null}
                    </div>
                  </>
                ))}
                {withholding}
                {taxReturn}
                {section("adv", "Advanced", (
                  <>
                    <div className="grid gap-3" data-tax-parts>
                      <div>
                        <h4 className="text-sm font-medium">Split {tax} between two or three offices</h4>
                        <p className="text-xs text-muted">The customer pays the same tax. Each part is kept on its own accounts, for example State 50% and Federal 50%.</p>
                      </div>
                      {d.parts.map((p, i) => (
                        <div key={i} className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2">
                          <Box label={`Part ${i + 1}`} path={`parts.${i}.name`} error={err(`parts.${i}.name`)}><Input maxLength={20} aria-label={`Name of part ${i + 1}`} value={p.name} onChange={(e) => putPart(i, { name: e.target.value })} /></Box>
                          <Box label="Share %" path={`parts.${i}.sharePct`} error={err(`parts.${i}.sharePct`)}><Input type="number" min={0} max={100} step="any" aria-label={`Share of part ${i + 1}`} value={p.sharePct} onChange={(e) => putPart(i, { sharePct: e.target.value })} /></Box>
                        </div>
                      ))}
                      {err("parts") ? <p className="text-xs text-danger" data-path="parts" data-box-error>{err("parts")}</p> : null}
                      <div className="flex flex-wrap gap-2">
                        {d.parts.length < 3 ? <Button type="button" variant="secondary" onClick={() => { const part = (sharePct: string) => ({ name: "", sharePct, output: "", input: "" }); set({ parts: d.parts.length ? [...d.parts, part("")] : [part("50"), part("50")] }); }}>{d.parts.length ? "Add a part" : "Split the tax"}</Button> : null}
                        {d.parts.length ? <LinkButton danger onClick={() => set({ parts: d.parts.length > 2 ? d.parts.slice(0, -1) : [] })}>{d.parts.length > 2 ? "Remove the last part" : "Do not split"}</LinkButton> : null}
                      </div>
                    </div>
                    <div className="grid gap-3 border-t border-border pt-4" data-tax-accounts>
                      <div>
                        <h4 className="text-sm font-medium">Accounts</h4>
                        <p className="text-xs text-muted">{d.parts.length ? d.parts[0].name || "The first part" : tax} uses {GEN_PART_ACCOUNTS[0].output} for tax on sales and {GEN_PART_ACCOUNTS[0].input} for tax to claim back.</p>
                      </div>
                      {[...d.parts.slice(1).map((p, k) => ({ key: `parts.${k + 1}`, name: p.name || `Part ${k + 2}`, title: `${tax} - ${p.name || `part ${k + 2}`}`, own: p, suggested: GEN_PART_ACCOUNTS[k + 1], put: (patch: Partial<typeof p>) => putPart(k + 1, patch) })),
                        ...d.extras.map((x, k) => ({ key: `extras.${k}`, name: x.name || `Tax ${k + 1}`, title: x.name || `tax ${k + 1}`, own: x, suggested: GEN_EXTRA_ACCOUNTS[k], put: (patch: Partial<typeof x>) => putExtra(k, patch) }))].map((a) => (
                        <div key={a.key} className="grid gap-2 @lg:grid-cols-2">
                          {accountBox(`${a.name}: tax on sales`, `${a.key}.output`, "output", a.own.output, a.suggested.output, `Output ${a.title}`, (output) => a.put({ output }))}
                          {accountBox(`${a.name}: tax to claim back`, `${a.key}.input`, "input", a.own.input, a.suggested.input, `Input ${a.title}`, (input) => a.put({ input }))}
                        </div>
                      ))}
                      {err("accounts") ? <p className="text-xs text-danger" data-path="accounts" data-box-error>{err("accounts")}</p> : null}
                    </div>
                  </>
                ))}
              </>
            ) : <>{withholding}{d.taxReturn ? taxReturn : null}</>}
          </Card>
          <div className="order-1 min-w-0 @3xl:sticky @3xl:top-16 @3xl:order-2"><GeneralTaxExample form={form} /></div>
        </div>
        {message ? <Alert tone="success">{message}</Alert> : null}
        {error && !review ? <Alert tone="danger">{error}</Alert> : null}
      </div>
      {changes.length || draft ? (
        <div className="sticky bottom-2 z-10 mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-4 py-3 shadow-lg" data-tax-bar>
          <p className="me-auto min-w-0 basis-full text-sm font-medium @xl:basis-auto" role="status">{changes.length ? `${changes.length} ${changes.length === 1 ? "change" : "changes"} not active yet` : "No changes"}{kept ? ", kept for later" : ""}</p>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void undo()}>Undo changes</Button>
          {admin ? <Button type="button" variant="secondary" disabled={busy || kept || !changes.length} onClick={() => void saveLater()}>Keep for later</Button> : null}
          <Button type="button" disabled={busy || !changes.length} onClick={startReview}>Review and activate</Button>
        </div>
      ) : null}
      {review ? (
        <FormDialog title="Before you activate" busy={busy} onClose={() => { if (!busy) setReview(false); }} footer={<><Button type="button" variant="secondary" disabled={busy} onClick={() => setReview(false)}>Back</Button><Button type="button" disabled={busy} onClick={() => void activate()}>{busy ? "Saving…" : "Activate"}</Button></>}>
          <div className="grid gap-3 text-sm" data-tax-review>
            <p>You changed:</p>
            <ul className="list-disc space-y-1 ps-5">{changes.map((c) => <li key={c} className="break-words">{c}</li>)}</ul>
            {d.taxOn && isSample(form) ? <Alert tone="warn">Check the percentages with the tax office of your country. SJMR started with samples.</Alert> : null}
            <p>New documents use this from now on.{documents ? ` Your ${documents} saved ${documents === 1 ? "document keeps its" : "documents keep their"} tax.` : ""}</p>
          </div>
        </FormDialog>
      ) : null}
    </div>
  );
}
