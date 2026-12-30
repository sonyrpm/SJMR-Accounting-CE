import { useEffect, useRef, useState, type ReactNode } from "react";
import { CurrencyMark } from "@/components/currency-mark";
import { Money } from "@/components/money";
import { Card, Field, Input, Select } from "@/components/ui";
import { CURRENCIES, currencyName, DIRHAM_MARK, NO_SYMBOL, RUPEE_MARK, SYMBOL_OPTIONS, symbolOption, symbolToken, type SymbolOption } from "@/lib/currency";
import { type CurrencyDisplay } from "@/lib/currency-display";
import { currencyMarkUrl } from "@/lib/invoice-theme";
import { cn } from "@/lib/utils";

export type CurrencyPatch = {
  currency?: string;
  currency_symbol?: string;
  invoice_decimals?: string;
  currency_symbols_on?: boolean;
  currency_totals_only?: boolean;
  currency_symbol_scale?: number;
};

/**
 * Currency symbol list, the currency's formal name and the decimals printed on invoices. Used when a company is created and
 * in Settings. `currency` is the company's currency code; `symbol` the stored symbol ("" = the default mark of the currency).
 */
export function CurrencyFields({
  currency,
  symbol,
  decimals,
  booksDecimals,
  onChange,
  layout = "compact",
  symbolsOn = true,
  totalsOnly = false,
  symbolScale = 90,
  usualCurrency = "",
  onCurrency,
  saveMark,
}: {
  currency: string;
  symbol: string;
  decimals: string | number | null | undefined;
  booksDecimals: number;
  onChange: (patch: CurrencyPatch) => void;
  layout?: "compact" | "company";
  symbolsOn?: boolean;
  totalsOnly?: boolean;
  symbolScale?: number;
  /** Fix 926, company layout only: the currency of the company's country, and what to do when another company currency is chosen. */
  usualCurrency?: string;
  onCurrency?: (code: string) => void;
  /** Fix 927, company layout only: "Saved" or the reason why it was not saved. */
  saveMark?: ReactNode;
}) {
  const token = symbolToken(symbol, currency);
  const known = symbolOption(token);
  const options = known ? SYMBOL_OPTIONS : [...SYMBOL_OPTIONS, { token, label: token.startsWith("text:") ? token.slice(5) : "Image set earlier", code: "" }];
  const selected = known ?? options[options.length - 1];
  const code = (selected.code || currency || "").toUpperCase();
  const name = currencyName(code);
  const none = token === NO_SYMBOL;
  const mark = currencyMarkUrl(token, code);
  const scale = Math.min(200, Math.max(50, Math.round(Number(symbolScale) || 90)));
  const pickSymbol = (value: string) => {
    const picked = options.find((o) => o.token === value);
    if (!picked) return;
    // Fix 926: in Settings a symbol is only a symbol. It used to change the company currency too, and saved AED invoices then printed "Dollars".
    onChange({ currency_symbol: picked.token, ...(picked.code && layout !== "company" ? { currency: picked.code } : {}) });
  };
  const own = (currency || "").toUpperCase();
  const preview = { showSymbols: symbolsOn, totalsOnly, scalePct: scale, symbol: token, currency: layout === "company" ? own : code };
  if (layout === "company") {
    const foreign = Boolean(selected.code && own && selected.code !== own);
    // the amounts in the books keep their decimals, so only currencies with the same decimals can be chosen
    const currencies = Object.values(CURRENCIES).filter((c) => c.code === own || c.decimals === booksDecimals).sort((a, b) => a.name.localeCompare(b.name));
    return (
      <div className="space-y-4">
        <Card className="space-y-4">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-x-3"><h2 className="font-semibold">Currency</h2>{saveMark}</div>
            <p className="text-sm text-muted">Currency display for this company's screens and documents.</p>
          </div>
          <Field label="Company currency">
            <Select id="company-currency" value={own} disabled={!onCurrency} onChange={(e) => { if (e.target.value && e.target.value !== own) onCurrency?.(e.target.value); }}>
              {CURRENCIES[own] ? null : <option value={own}>{own || "Not set"}</option>}
              {currencies.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.code})</option>)}
            </Select>
          </Field>
          {usualCurrency && own && usualCurrency !== own ? (
            <p className="text-sm font-medium text-warn" data-currency-warning>The company currency is {currencyName(own) || own}, but this country uses {currencyName(usualCurrency)}. If this is a mistake, choose {usualCurrency} above.</p>
          ) : null}
          <p className="text-xs text-muted">Used for the amount in words on every document. Amounts are never converted.</p>
          <Switch on={symbolsOn} label="Show currency symbols" hint="For this company on the main PC and client PCs." onChange={(on) => onChange({ currency_symbols_on: on })} />
          {symbolsOn ? (
            <Switch on={totalsOnly} label="Symbols on totals only" hint="On: reports show the mark on subtotal, taxable, tax and grand total. Detail rows stay numbers. Off: the same mark on every report amount." onChange={(on) => onChange({ currency_totals_only: on })} />
          ) : null}
          <Field label="Currency symbol">
            <div className="flex flex-wrap items-center gap-3">
              <SymbolSelect className="w-56" value={token} options={options} onChange={pickSymbol} />
              <CurrencyMark mark={mark} imageClass="inline-block h-5 w-auto" textClass="text-lg font-semibold" scale={scale / 100} />
              <span className="text-sm text-muted">{none ? "No symbol" : currencyName(selected.code) || selected.code || currencyName(own) || own}</span>
            </div>
          </Field>
          {foreign ? <p className="text-sm font-medium text-warn" data-symbol-warning>This is the symbol of {currencyName(selected.code) || selected.code}. The amount in words stays in {currencyName(own) || own}.</p> : null}
          <p className="text-xs text-muted">The symbol changes presentation. The company currency and stored amounts stay unchanged.</p>
          <div className="space-y-1">
            <div className="text-sm font-medium">Currency symbol size</div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="h-8 w-8 rounded-full border" onClick={() => onChange({ currency_symbol_scale: Math.max(50, scale - 1) })} aria-label="Smaller symbol">−</button>
              <span className="w-14 text-center tabular-nums">{scale} %</span>
              <button type="button" className="h-8 w-8 rounded-full border" onClick={() => onChange({ currency_symbol_scale: Math.min(200, scale + 1) })} aria-label="Larger symbol">+</button>
              <button type="button" className="text-sm text-primary" onClick={() => onChange({ currency_symbol_scale: 90 })}>Reset</button>
            </div>
            <p className="text-xs text-muted">90% is the normal size. Adjust the symbol by 1%. Amount text keeps its size.</p>
          </div>
          <div className="grid gap-3 rounded-md bg-sunken p-3 sm:grid-cols-3">
            <Preview label="Screen amount" role="screen" display={preview} />
            <Preview label="Report detail amount" role="detail" display={preview} />
            <Preview label="Report grand total" role="total" display={preview} />
          </div>
          <Field label="Decimal places on invoices">
            <Input type="number" min={0} max={3} step={1} placeholder={String(booksDecimals)} value={decimals === null || decimals === undefined ? "" : String(decimals)} onChange={(e) => onChange({ invoice_decimals: e.target.value })} />
          </Field>
          <p className="text-xs text-muted">Empty = {booksDecimals}. Only changes how amounts are printed; the books keep {booksDecimals} decimals.</p>
        </Card>
        <Card className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold">Sales report</h2>
              <p className="text-sm text-muted">01 Nov 2026 – 07 Nov 2026 · Amounts in {own || "AED"}</p>
            </div>
            <span className="rounded-md border px-2 py-1 text-xs text-muted">Sample data</span>
          </div>
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr><th className="py-1 font-medium">Invoice</th><th className="py-1 font-medium">Customer</th><th className="py-1 text-right font-medium">Taxable amount</th><th className="py-1 text-right font-medium">Tax amount</th><th className="py-1 text-right font-medium">Total</th></tr>
            </thead>
            <tbody>
              <tr className="border-t"><td className="py-1">INV-001</td><td>Example customer A</td><td className="text-right"><Money value={1000} role="detail" display={preview} /></td><td className="text-right"><Money value={50} role="detail" display={preview} /></td><td className="text-right"><Money value={1050} role="detail" display={preview} /></td></tr>
              <tr className="border-t"><td className="py-1">INV-002</td><td>Example customer B</td><td className="text-right"><Money value={2000} role="detail" display={preview} /></td><td className="text-right"><Money value={100} role="detail" display={preview} /></td><td className="text-right"><Money value={2100} role="detail" display={preview} /></td></tr>
            </tbody>
            <tfoot>
              <tr className="border-t font-semibold"><td className="py-2">Grand total</td><td /><td className="text-right"><Money value={3000} role="total" display={preview} /></td><td className="text-right"><Money value={150} role="total" display={preview} /></td><td className="text-right"><Money value={3150} role="total" display={preview} /></td></tr>
            </tfoot>
          </table>
        </Card>
      </div>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Field label="Currency symbol on invoices">
          <div className="flex flex-wrap items-center gap-3">
            <SymbolSelect className="w-48" value={token} options={options} onChange={pickSymbol} />
            <span className="inline-flex min-w-8 items-center justify-center text-lg font-semibold" aria-hidden="true">
              <CurrencyMark mark={mark} imageClass="inline-block h-5 w-auto" textClass="" />
            </span>
            <span className="text-sm text-muted" data-testid="currency-name">
              {none ? `No symbol is printed. Currency stays ${name || code || "as it is"}.` : name || code}
            </span>
          </div>
        </Field>
        <p className="mt-1 text-xs text-muted">All invoice layouts print this symbol in front of the amounts, in the same size.</p>
      </div>
      <Field label="Decimal places on invoices">
        <Input type="number" min={0} max={3} step={1} placeholder={String(booksDecimals)} value={decimals === null || decimals === undefined ? "" : String(decimals)} onChange={(e) => onChange({ invoice_decimals: e.target.value })} />
      </Field>
      <p className="self-end text-xs text-muted">Empty = {booksDecimals}. Only changes how amounts are printed; the books keep {booksDecimals} decimals.</p>
    </div>
  );
}

function SymbolFace({ option, light }: { option?: SymbolOption; light?: boolean }) {
  if (!option || option.token === NO_SYMBOL) return <span>--None--</span>;
  if (option.token === DIRHAM_MARK) return <img src="/dirham.svg" alt="" className={cn("h-5 w-auto", light && "brightness-0 invert")} />;
  if (option.token === RUPEE_MARK) return <span className="text-base leading-none">₹</span>;
  return <span>{option.label}</span>;
}

function SymbolSelect({ value, options, onChange, className }: { value: string; options: SymbolOption[]; onChange: (token: string) => void; className?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.token === value) ?? options[0];
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div ref={box} className={cn("relative", className)}>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} className="flex h-11 w-full items-center rounded-md border border-border bg-surface px-3 text-left text-sm text-fg" onClick={() => setOpen((v) => !v)}>
        <SymbolFace option={selected} />
      </button>
      {open ? (
        <ul role="listbox" className="absolute z-30 mt-1 max-h-64 w-full overflow-auto rounded-md border border-border bg-surface py-1 shadow-lg">
          {options.map((option) => (
            <li key={option.token}>
              <button type="button" role="option" aria-selected={option.token === value} className={cn("flex h-9 w-full items-center px-3 text-left text-sm", option.token === value ? "bg-primary text-primary-fg" : "hover:bg-sunken")} onClick={() => { onChange(option.token); setOpen(false); }}>
                <SymbolFace option={option} light={option.token === value} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Switch({ on, label, hint, onChange }: { on: boolean; label: string; hint: string; onChange: (on: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
      <span>
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
      <button type="button" role="switch" aria-checked={on} aria-label={label} className={`relative h-6 w-11 shrink-0 rounded-full ${on ? "bg-primary" : "bg-border"}`} onClick={() => onChange(!on)}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white ${on ? "left-5" : "left-0.5"}`} />
      </button>
    </div>
  );
}

function Preview({ label, role, display }: { label: string; role: "screen" | "detail" | "total"; display: CurrencyDisplay }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-base"><Money value={1700} role={role} display={display} /></div>
    </div>
  );
}
