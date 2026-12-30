import { useCompanySecurity } from "@/components/company-security-fields";
import { licensedCountries } from "@/lib/module-flags";
import { useEffect, useState } from "react";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { FirstRunLicence, LicenceAbout } from "@/components/license-gate";
import { CurrencyFields } from "@/components/currency-fields";
import { companyRequest, finishFirstCompany, readFirstCompanyBackup, restoreFirstCompanyBackup, type NewCompanyProfile } from "@/lib/companies";
import { firstSetupLicenceStep, officeLicense } from "@/lib/license-status";
import { availableCountries, countryChoice, packMeta } from "@/lib/tax/meta";
import { checkCompanyTax, stateChoices } from "@/lib/tax/party-tax";
import { checkCurrencyChoice } from "@/lib/currency-settings";
import { NewCompanyBrand } from "@/components/new-company-brand";
import { GeneralTaxFields } from "@/components/general-tax-fields";
import { generalDraftOf } from "@/lib/general-tax-form";
import { checkGeneralTax } from "@/lib/tax/packs/gen/profile";
import { currencyInfo } from "@/lib/currency";
import { DemoPicker } from "@/components/demo-picker";
import { DEMO_COMPANIES, loadDemoFile, noteDemoCreated, type DemoCompany } from "@/lib/demo-companies";

type Draft = Required<Omit<NewCompanyProfile, "invoiceDecimals" | "databaseEngine">> & { invoiceDecimals: string };
const empty = (): Draft => ({ name: "", country: "", trn: "", address: "", phone: "", email: "", fyStart: "", stateCode: "", legalName: "", currency: "", currencySymbol: "", invoiceDecimals: "", generalTax: "", logoUrl: "", stampUrl: "", signatureUrl: "" });

export function FirstCompanySetup() {
  const security = useCompanySecurity();
  const [draft, setDraft] = useState<Draft>(empty);
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<"choose" | "create" | "restore" | "demo">("choose");
  const [file, setFile] = useState<File | null>(null), [password, setPassword] = useState("");
  const [backup, setBackup] = useState<Awaited<ReturnType<typeof readFirstCompanyBackup>> | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [countryLocked, setCountryLocked] = useState(false);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [databaseChoice, setDatabaseChoice] = useState<"pglite" | "native">();
  const [licence, setLicence] = useState<"checking" | "ready" | "activate" | "attention">("checking");
  const checkLicence = async () => {
    setLicence("checking");
    try { setLicence(firstSetupLicenceStep(await officeLicense()?.status())); }
    catch { setLicence("attention"); }
  };
  useEffect(() => { void checkLicence(); }, []);
  const country = draft.country ? countryChoice(draft.country) : null;
  const meta = country ? packMeta(country.regime) : null;
  const set = (key: keyof Draft, value: string) => setDraft(d => ({ ...d, [key]: value }));
  const load = () => {
    setLoading(true); setError("");
    void companyRequest("/__desktop/first-company").then(value => {
      const setup = value as { required?: boolean; draft?: Partial<Draft> & { databaseEngine?: "pglite" | "native" } };
      if (!setup.required) { window.location.reload(); return; }
      if (setup.draft) { setDatabaseChoice(setup.draft.databaseEngine || "pglite"); setDraft({ ...empty(), ...setup.draft }); setCountryLocked(true); setMode("create"); }
    }).catch(e => setError(e instanceof Error ? e.message : "Could not open company setup.")).finally(() => setLoading(false));
  };
  useEffect(load, []);
  const choices = licensedCountries(availableCountries());
  const onlyCode = choices.length === 1 ? choices[0].code : "";
  useEffect(() => {
    if (onlyCode) setDraft(d => (d.country === onlyCode ? d : { ...d, country: onlyCode }));
  }, [onlyCode]);
  const validate = () => {
    if (!draft.name.trim() || draft.name.trim().length > 200) throw new Error("Enter a company name (up to 200 characters).");
    if (!country) throw new Error("Choose the country where this company is registered.");
    const tax = checkCompanyTax(country.regime, { taxId: draft.trn, stateCode: draft.stateCode });
    if (!tax.ok) throw new Error(tax.error);
    const currency = checkCurrencyChoice(draft);
    if (!currency.ok) throw new Error(currency.error);
    if (country.regime === "GEN") {
      let input: Record<string, unknown> = {};
      try { input = JSON.parse(draft.generalTax || "{}") as Record<string, unknown>; } catch { input = {}; }
      const general = checkGeneralTax(input);
      if (!general.ok) throw new Error(general.error);
    }
  };
  const create = async () => {
    setBusy(true); setError("");
    try {
      if (mode === "restore") { if (!backup || !confirmed) throw new Error("Review the backup and confirm restoration."); }
      else validate();
      const status = await officeLicense()?.status();
      if (firstSetupLicenceStep(status) !== "ready") { setLicence(firstSetupLicenceStep(status)); return; }
      if (mode === "restore") await restoreFirstCompanyBackup(backup!.books, { databaseEngine: databaseChoice });
      else await finishFirstCompany({ ...draft, name: draft.name.trim(), databaseEngine: databaseChoice }, security.credentials);
      window.location.assign("/login");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not create the company. Your setup can be retried."); }
    finally { setBusy(false); }
  };
  // Fix 179: the first company can be one of the bundled demo companies (checked on the server by name and country).
  const startDemo = async (demo: DemoCompany) => {
    setBusy(true); setError("");
    try {
      const status = await officeLicense()?.status();
      if (firstSetupLicenceStep(status) !== "ready") { setLicence(firstSetupLicenceStep(status)); return; }
      const reviewed = await readFirstCompanyBackup(await loadDemoFile(demo), "");
      await restoreFirstCompanyBackup(reviewed.books, { demo: true, databaseEngine: databaseChoice });
      noteDemoCreated(demo);
      window.location.assign("/login");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not create the demo company. You can try again."); }
    finally { setBusy(false); }
  };
  const reviewBackup = () => {
    if (!file) { setError("Choose your SJMR backup file first."); return; }
    setBusy(true); setError(""); setBackup(null); setConfirmed(false);
    void readFirstCompanyBackup(file, password).then(value => { setBackup(value); setPassword(""); })
      .catch(e => setError(e instanceof Error ? e.message : "Could not read the backup."))
      .finally(() => setBusy(false));
  };
  // The serial screen is only for an unactivated installation. A saved licence is read before any database option is shown.
  if (licence === "checking") return <main className="grid min-h-dvh place-items-center bg-bg px-4" role="status">Checking your saved licence…</main>;
  if (licence === "activate") return <FirstRunLicence booksExist={false} onSignIn={() => { setMode("choose"); void checkLicence(); }} />;
  if (licence === "attention") return <main className="min-h-dvh bg-bg px-4 py-10"><Card className="mx-auto max-w-2xl space-y-4"><h1 className="font-display text-2xl font-semibold">Your licence needs attention</h1><p className="text-sm text-muted">Check or refresh your saved licence to continue setup. You do not need to enter the serial again for an update.</p><LicenceAbout /><Button type="button" onClick={() => void checkLicence()}>Check licence and continue</Button></Card></main>;
  return <main className="fixed inset-0 z-50 overflow-y-auto bg-bg px-4 py-6 sm:py-10">
    <div className="mx-auto w-full max-w-2xl space-y-5">
      <header><p className="text-xs font-semibold uppercase tracking-wide text-primary">SJMR Accounting · Welcome</p><h1 className="mt-2 font-display text-2xl font-semibold">Welcome to SJMR</h1><p className="mt-2 text-sm text-muted">Create clean books for a new business, or continue with a company from your SJMR backup.</p></header>
      {mode === "create" && <ol aria-label="Setup progress" className="flex flex-wrap gap-3 text-sm">{["Company", "Preferences", "Review"].map((label, i) => <li key={label} aria-current={step === i ? "step" : undefined} className={step === i ? "font-semibold text-primary" : "text-muted"}>{i + 1}. {label}</li>)}</ol>}
      <Card className="space-y-5">
        {error && <Alert tone="danger">{error}</Alert>}
        {loading ? <p role="status">Opening setup…</p> : mode === "choose" ? <div className="space-y-4">
          <h2 className="font-semibold">How would you like to start?</h2>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-3 rounded-lg border border-border p-4"><h3 className="font-semibold">Create a new company</h3><p className="flex-1 text-sm text-muted">Choose a country, enter your company details and start with empty books.</p><Button type="button" onClick={() => { setError(""); setMode("create"); }}>Create new company</Button></div>
            <div className="flex flex-col gap-3 rounded-lg border border-border p-4"><h3 className="font-semibold">Restore company from backup</h3><p className="flex-1 text-sm text-muted">Bring back company details, users and transactions from an existing SJMR backup.</p><Button type="button" variant="secondary" onClick={() => { setError(""); setMode("restore"); }}>Restore from backup</Button></div>
            <div className="flex flex-col gap-3 rounded-lg border border-border p-4" data-first-demo><h3 className="font-semibold">Try a demo company</h3><p className="flex-1 text-sm text-muted">Start with a ready-made sample company (UAE or India) with customers, vendors, items, users, employees and transactions.</p><Button type="button" variant="secondary" onClick={() => { setError(""); setMode("demo"); }}>See the demo companies</Button></div>
          </div>
        </div> : mode === "demo" ? <div className="space-y-4" data-first-demo-list>
          <h2 className="font-semibold">Choose a demo company</h2>
          <p className="text-sm text-muted">Pick a demo company to see what it holds. Demo companies are not counted in the company limit, and you can create your own company later.</p>
          <DemoPicker demos={DEMO_COMPANIES.filter(d => licensedCountries(availableCountries()).some(c => c.code === d.country))} created={() => false} busy={busy} onCreate={demo => void startDemo(demo)} buttonLabel="Use this demo company" />
          <footer className="flex justify-between gap-3 border-t border-border pt-4"><Button type="button" variant="secondary" disabled={busy} onClick={() => { setError(""); setMode("choose"); }}>Back</Button></footer>
        </div> : mode === "restore" ? <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (backup) void create(); else reviewBackup(); }}>
          <h2 className="font-semibold">Restore company from backup</h2>
          <p className="text-sm text-muted">Choose an SJMR .sjmr.bak, .bak or .json backup. The company name, country, settings, users and saved transactions come from the backup.</p>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <Field label="Company backup file"><Input className="max-w-full" type="file" accept=".json,.bak" onChange={e => { setFile(e.target.files?.[0] || null); setBackup(null); setConfirmed(false); setError(""); }} /></Field>
            {!backup && /backup password|Wrong restore password/.test(error) && <Field label="Backup password"><Input type="password" autoComplete="off" value={password} onChange={e => setPassword(e.target.value)} /></Field>}
            {backup && <div className="space-y-3 rounded-lg border border-border p-4">
              <h3 className="font-semibold">Review this company</h3>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm"><dt className="text-muted">Company</dt><dd className="break-words font-medium">{backup.name}</dd><dt className="text-muted">Country</dt><dd>{backup.country.name}</dd><dt className="text-muted">Backup date</dt><dd>{backup.exportedAt ? backup.exportedAt.slice(0, 10) : "Not recorded"}</dd></dl>
              <p className="text-sm text-muted">Sign in with a user and password from this backup after restoration. Existing company data will not be replaced through this first-install option.</p>
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />I confirm this is the company backup I want to restore.</label>
            </div>}
          </fieldset>
          <footer className="flex flex-wrap justify-between gap-3 border-t border-border pt-4"><Button type="button" variant="secondary" disabled={busy} onClick={() => { setError(""); setPassword(""); setBackup(null); setConfirmed(false); setMode("choose"); }}>Back</Button><Button type="submit" disabled={busy || (Boolean(backup) && !confirmed)}>{busy ? "Please wait…" : backup ? "Restore company" : "Review backup"}</Button></footer>
        </form> : <form className="space-y-5" onSubmit={e => { e.preventDefault(); setError(""); try { validate(); if (step > 0 && security.problem) throw new Error(security.problem); if (step < 2) setStep(step + 1); else void create(); } catch (err) { setError(err instanceof Error ? err.message : "Check your details."); } }}>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            {step === 0 && <>
              <Field label="Company name"><Input required maxLength={200} autoFocus value={draft.name} onChange={e => set("name", e.target.value)} placeholder="Your registered or trading name" /></Field>
              <Field label="Country"><Select required disabled={countryLocked || licensedCountries(availableCountries()).length === 1} value={draft.country} onChange={e => setDraft(d => ({ ...d, country: e.target.value, trn: "", stateCode: "", currency: "", currencySymbol: "" }))}><option value="">Choose a country</option>{licensedCountries(availableCountries()).map(c => <option key={c.code} value={c.code}>{c.name}</option>)}</Select></Field>
              <p className="text-xs text-muted">Country sets the tax rules and accounting precision. It is fixed after creation. Only countries supported by this version are listed.</p>
              {country && country.regime !== "GEN" && <p className="rounded-lg bg-sunken p-3 text-sm">{meta?.name} · {country.currency} · {country.currencyDecimals} accounting decimals</p>}
              {country?.regime === "GEN" && <GeneralTaxFields value={draft.generalTax} onChange={json => set("generalTax", json)} />}
              <Field label="Business address (optional)"><Input maxLength={2000} value={draft.address} onChange={e => set("address", e.target.value)} /></Field>
              <div className="grid gap-4 sm:grid-cols-2"><Field label="Phone (optional)"><Input type="tel" value={draft.phone} onChange={e => set("phone", e.target.value)} /></Field><Field label="Email (optional)"><Input type="email" value={draft.email} onChange={e => set("email", e.target.value)} /></Field></div>
            </>}
            {step === 1 && <>
              <h2 className="font-semibold">Tax and accounting preferences</h2>
              {country?.regime === "GEN" && !generalDraftOf(draft.generalTax).taxOn ? null : <>
              <Field label={`${(country?.regime === "GEN" ? generalDraftOf(draft.generalTax).taxIdLabel : meta?.taxIdLabel) || "Tax registration number"} (optional)`}><Input value={draft.trn} onChange={e => set("trn", e.target.value)} /></Field>
              <p className="text-xs text-muted">Leave the registration number blank if you are not registered. It can be added later in Company settings.</p></>}
              {meta?.partyState && <><Field label="State (optional)"><Select value={draft.stateCode} onChange={e => set("stateCode", e.target.value)}><option value="">Choose a state</option>{stateChoices(country!.regime).map(s => <option key={s.code} value={s.code}>{s.name}</option>)}</Select></Field><Field label="Registered legal name (optional)"><Input value={draft.legalName} onChange={e => set("legalName", e.target.value)} /></Field></>}
              <Field label="Financial year starts (optional)"><Input type="date" value={draft.fyStart} onChange={e => set("fyStart", e.target.value)} /></Field>
              {security.fields}
              <NewCompanyBrand value={draft} onChange={patch => setDraft(d => ({ ...d, ...patch }))} />
              <CurrencyFields currency={draft.currency || country?.currency || ""} symbol={draft.currencySymbol || (country?.regime === "GEN" ? "none" : "")} decimals={draft.invoiceDecimals} booksDecimals={country?.regime === "GEN" ? currencyInfo(draft.currency || country.currency).decimals : country?.currencyDecimals || 2} onChange={p => setDraft(d => ({ ...d, currency: p.currency ?? d.currency, currencySymbol: p.currency_symbol ?? d.currencySymbol, invoiceDecimals: p.invoice_decimals ?? d.invoiceDecimals }))} />
            </>}
            {step === 2 && <>
              <h2 className="font-semibold">Ready to create your company</h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-3 text-sm"><dt className="text-muted">Company</dt><dd className="break-words font-medium">{draft.name}</dd><dt className="text-muted">Country</dt><dd>{country?.regime === "GEN" ? generalDraftOf(draft.generalTax).countryName || country?.name : country?.name}</dd><dt className="text-muted">Tax rules</dt><dd>{country?.regime === "GEN" ? (generalDraftOf(draft.generalTax).taxOn ? `General: ${generalDraftOf(draft.generalTax).taxName}` : "General: no tax") : meta?.name}</dd><dt className="text-muted">Currency</dt><dd>{draft.currency || country?.currency}</dd><dt className="text-muted">Tax number</dt><dd className="break-all">{draft.trn || "Not registered / set later"}</dd><dt className="text-muted">Financial year</dt><dd>{draft.fyStart || "Set later"}</dd></dl>
              <p className="text-sm text-muted">Your books start empty. Sign in with username <strong>admin</strong> and your chosen password after setup. You can manage users and company details in Settings.</p>
            </>}
          </fieldset>
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">{step > 0 ? <Button type="button" variant="secondary" disabled={busy} onClick={() => { setError(""); setStep(step - 1); }}>Back</Button> : <Button type="button" variant="secondary" disabled={busy} onClick={() => { setError(""); setMode("choose"); }}>Back</Button>}<Button type="submit" disabled={busy}>{busy ? "Creating company…" : step === 2 ? "Create company" : "Continue"}</Button></footer>
        </form>}
        {!loading && error && <button type="button" className="text-sm text-primary underline" disabled={busy} onClick={load}>Reload saved setup</button>}
      </Card>
    </div>
  </main>;
}
