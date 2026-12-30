import { useCompanySecurity } from "@/components/company-security-fields";
import { licensedCountries, moduleInLicence } from "@/lib/module-flags";
import { runOperation } from "@/lib/db-operation";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Alert, Badge, Button, Card, Field, FormDialog, Input, Select } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { officeLicense } from "@/lib/license-status";
import { checkBackupCountry, passwordForBackup, restoreFromUpload } from "@/lib/db-manage";
import { availableCountries, countryChoice } from "@/lib/tax/meta";
import { checkCompanyTax, packFeatures, stateChoices } from "@/lib/tax/party-tax";
import { CurrencyFields } from "@/components/currency-fields";
import { NewCompanyBrand } from "@/components/new-company-brand";
import { GeneralTaxFields } from "@/components/general-tax-fields";
import { generalDraftOf } from "@/lib/general-tax-form";
import { checkGeneralTax } from "@/lib/tax/packs/gen/profile";
import { currencyInfo } from "@/lib/currency";
import { announceCompanySwitch, companyStatus, forgetRemembered, readRemembered, saveRemembered } from "@/lib/remember-signin";
import { netSessionId } from "@/lib/local-auth";
import { peekLocalUser } from "@/lib/local-session";
import { abortNewCompany, createCompanyFromBackup, createCompanyFromDemo, deleteCompanyOnServer, finishNewCompany, forgetCompanySignIn, listCompanies, openCompanyOnServer, otherUsers, readFirstCompanyBackup, registerNewCompany, engineMark, type CompanyRow } from "@/lib/companies";
import { DemoPicker } from "@/components/demo-picker";
import { DEMO_COMPANIES, demoCreated, type DemoCompany } from "@/lib/demo-companies";

export const Route = createFileRoute("/_authed/companies")({ component: Page });

type Draft = { name: string; country: string; trn: string; address: string; phone: string; email: string; fyStart: string; stateCode: string; legalName: string; currency: string; currencySymbol: string; invoiceDecimals: string; generalTax: string; logoUrl: string; stampUrl: string; signatureUrl: string };

const emptyDraft = (): Draft => ({ name: "", country: licensedCountries(availableCountries())[0]?.code ?? "", trn: "", address: "", phone: "", email: "", fyStart: "", stateCode: "", legalName: "", currency: "", currencySymbol: "", invoiceDecimals: "", generalTax: "", logoUrl: "", stampUrl: "", signatureUrl: "" });

function Page() {
  const security = useCompanySecurity();
  const { staff } = useApp();
  const role = String(staff?.role || "").toUpperCase();
  const mainPc = Boolean(officeLicense());
  const allowed = mainPc && (role === "ADMIN" || role === "SUPERADMIN");
  const [rows, setRows] = useState<CompanyRow[]>([]);
  const [active, setActive] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [step, setStep] = useState<"list" | "form" | "review" | "ready" | "backup">("list");
  const [limit, setLimit] = useState(0);
  const [remember, setRemember] = useState<{ enabled?: boolean; hours?: number }>({});
  const [parked, setParked] = useState<Record<string, { until?: string; users?: string[] }>>({});
  const [, setTick] = useState(0);
  const [notice, setNotice] = useState("");
  const [doomed, setDoomed] = useState<CompanyRow | null>(null);
  const [typed, setTyped] = useState("");
  const [keepCopy, setKeepCopy] = useState(true);
  const [picked, setPicked] = useState<{ file: File; name: string; country: string; countryName: string; exportedAt: string } | null>(null);
  const [backupName, setBackupName] = useState("");
  const [backupPassword, setBackupPassword] = useState("");
  const [askPassword, setAskPassword] = useState(false);
  // Fix 184: the licence admin can allow the administrators of this licence to delete any company
  const adminDeletes = role === "ADMIN" && moduleInLicence("companyDelete");
  // Fix 179: the bundled demo companies do not count against the licence
  const used = rows.filter((row) => !row.demo).length;
  const full = limit > 0 && used >= limit;
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [pendingId, setPendingId] = useState("");
  const countries = licensedCountries(availableCountries({ preview: false }));
  // one licensed country = the multi-country choice is off: that country is used
  const onlyCountry = countries.length === 1 ? countries[0].code : "";
  useEffect(() => {
    if (onlyCountry) setDraft((d) => (d.country === onlyCountry ? d : { ...d, country: onlyCountry, trn: "", stateCode: "" }));
  }, [onlyCountry]);
  const countryRegime = countryChoice(draft.country)?.regime ?? "";
  const features = packFeatures(countryRegime);

  const load = async () => {
    const list = await listCompanies();
    setRows(list.companies || []);
    setActive(list.active || "");
    setLimit(Number(list.limit) || 0);
    setRemember(list.remember || {});
    setParked(list.parked || {});
  };

  useEffect(() => {
    if (!allowed) return;
    void load().catch((err) => setError(err instanceof Error ? err.message : "Could not list companies"));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load once when the screen is allowed
  }, [allowed]);

  const set = (key: keyof Draft, value: string) => setDraft((prev) => ({ ...prev, [key]: value }));

  const [warnOpen, setWarnOpen] = useState<{ id: string; name: string; users: string[] } | null>(null);
  // Fix 177: other users signed in on other PCs or phones are signed out by a switch; the owner is told first.
  const askOpen = (row: CompanyRow) => {
    setError("");
    void listCompanies()
      .then((fresh) => {
        const users = otherUsers(fresh);
        if (users.length) setWarnOpen({ id: row.id, name: row.name, users });
        else openOne(row.id);
      })
      .catch(() => openOne(row.id));
  };

  const openOne = (id: string) => {
    setError("");
    void (async () => {
      setBusy("Opening…");
      // Fix 177: remember this window's sign-in for the company that is being left (only when the main PC keeps it parked too).
      const leaving = active;
      if (remember.enabled && leaving) saveRemembered(leaving, peekLocalUser(), netSessionId(), Number(remember.hours) || 12);
      await openCompanyOnServer({ id, username: "", password: "" });
      announceCompanySwitch();
      try {
        sessionStorage.setItem("sjmr.company-changed", "1");
      } catch {
        /* ignore */
      }
      window.location.assign("/login");
    })().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not open the company");
      setBusy("");
    });
  };

  const startCreate = () => {
    if (security.problem) return setError(security.problem);
    setError("");
    if (!draft.name.trim()) {
      setError("Company name is required");
      return;
    }
    if (countryChoice(draft.country)?.regime === "GEN") {
      let input: Record<string, unknown> = {};
      try { input = JSON.parse(draft.generalTax || "{}") as Record<string, unknown>; } catch { input = {}; }
      const general = checkGeneralTax(input);
      if (!general.ok) {
        setError(general.error);
        return;
      }
    }
    void (async () => {
      setBusy("Creating…");
      try {
        sessionStorage.setItem("sjmr.expect-company", "creating");
      } catch {
        /* ignore */
      }
      const { companyRequest } = await import("@/lib/companies");
      try {
        const created = await companyRequest("/__desktop/companies/create", { ...draft, name: draft.name.trim() });
        try {
          sessionStorage.setItem("sjmr.expect-company", created.id || "");
        } catch {
          /* ignore */
        }
        setPendingId(String(created.id || ""));
        setStep("ready");
      } catch (err) {
        try {
          // Fix 915: a company that is already being made (in another window, or not finished earlier) is not this one: it stays
          if (!/already being created/.test(err instanceof Error ? err.message : "")) await abortNewCompany();
        } catch {
          /* the previous company stays open */
        }
        try {
          sessionStorage.removeItem("sjmr.expect-company");
        } catch {
          /* ignore */
        }
        throw err;
      }
    })().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not create the company");
    }).finally(() => setBusy(""));
  };

  const finish = () => {
    setError("");
    setBusy("Saving the company…");
    void finishNewCompany({ ...draft, name: draft.name.trim() }, security.credentials)
      .then(async () => {
        try {
          sessionStorage.removeItem("sjmr.expect-company");
          sessionStorage.setItem("sjmr.company-changed", "1");
        } catch {
          /* ignore */
        }
        window.location.assign("/login");
      })
      .catch((err) => {
        // Fix 358: a failed save never deletes the new company. It stays open on this step: press Create again to retry, or Cancel / Back.
        setError(`${err instanceof Error ? err.message : "Could not save the company"} Nothing was lost: try again, or use Back / Cancel.`);
      })
      .finally(() => setBusy(""));
  };

  const restore = () => {
    // The backup must be from the country chosen for this new company (no confirm-anyway).
    const chosen = countryChoice(draft.country);
    const expectedCountry = chosen ? { code: chosen.code, regime: chosen.regime } : undefined;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,.bak,.sjmr.bak";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setError("");
      const password = await passwordForBackup(file).catch(() => "");
      if (password === null) return;
      setBusy("Checking the backup…");
      // A backup from another country is refused here, before anything is restored; the new company stays open to finish or cancel.
      void (expectedCountry ? checkBackupCountry(file, password, expectedCountry) : Promise.resolve())
        .then(
          () => {
            setBusy("Restoring…");
            return restoreFromUpload(file, password, undefined, expectedCountry);
          },
          (err: unknown) => {
            setError(err instanceof Error ? err.message : "Could not read the backup");
            setBusy("");
            return Promise.reject(Object.assign(new Error("checked"), { shown: true }));
          },
        )
        .then(() => registerNewCompany(draft.name.trim()))
        .then(async () => {
          try {
            sessionStorage.removeItem("sjmr.expect-company");
            sessionStorage.setItem("sjmr.company-changed", "1");
          } catch {
            /* ignore */
          }
          window.location.assign("/login");
        })
        .catch(async (err) => {
          if ((err as { shown?: boolean })?.shown) return;
          try {
            await abortNewCompany();
          } catch {
            /* the new folder is already gone */
          }
          try {
            sessionStorage.removeItem("sjmr.expect-company");
          } catch {
            /* ignore */
          }
          setPendingId("");
          setStep("list");
          setError(err instanceof Error ? err.message : "Could not restore the backup");
        })
        .finally(() => setBusy(""));
    };
    input.click();
  };

  const backToDetails = () => {
    // Back from the empty new company: the pending folder is removed, the typed details stay.
    setError("");
    setBusy("Going back…");
    void abortNewCompany()
      .catch(() => undefined)
      .then(() => {
        try {
          sessionStorage.removeItem("sjmr.expect-company");
        } catch {
          /* ignore */
        }
        setPendingId("");
        setStep("form");
      })
      .finally(() => setBusy(""));
  };

  const chooseBackup = (file: File, password: string) => {
    setError("");
    setBusy("Reading the backup…");
    void readFirstCompanyBackup(file, password)
      .then((value) => {
        setPicked({ file, name: value.name, country: value.country.code, countryName: value.country.name, exportedAt: value.exportedAt });
        setBackupName(value.name);
        setAskPassword(false);
      })
      .catch((err) => {
        setPicked(null);
        setAskPassword(true);
        setError(err instanceof Error ? err.message : "Could not read the backup");
      })
      .finally(() => setBusy(""));
  };

  const pickBackupFile = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,.bak,.sjmr.bak";
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) chooseBackup(file, backupPassword);
    };
    input.click();
  };

  const createFromBackup = () => {
    if (!picked) return;
    setError("");
    setBusy("Creating the company from the backup…");
    void runOperation({ title: "Creating the company from the backup", steps: ["Checking the backup", "Creating the company", "Restoring the books"], startNow: true }, () =>
      createCompanyFromBackup({ file: picked.file, password: backupPassword, name: backupName, country: picked.country, sourceName: picked.name }))
      .then(() => window.location.assign("/login"))
      .catch((err) => setError(err instanceof Error ? err.message : "Could not create the company from the backup"))
      .finally(() => setBusy(""));
  };

  const createFromDemo = (demo: DemoCompany) => {
    setError("");
    setNotice("");
    setBusy("Creating the demo company…");
    void runOperation({ title: `Creating ${demo.title}`, steps: ["Checking", "Creating the company", "Adding the demo data"], startNow: true }, () => createCompanyFromDemo(demo))
      .then(() => window.location.assign("/login"))
      .catch((err) => setError(err instanceof Error ? err.message : "Could not create the demo company"))
      .finally(() => setBusy(""));
  };

  const confirmDelete = () => {
    if (!doomed) return;
    setError("");
    setBusy("Deleting…");
    void runOperation({ title: `Deleting ${doomed.name}`, steps: ["Checking", "Keeping a copy", "Deleting the books"], startNow: true }, () => deleteCompanyOnServer({ id: doomed.id, confirmName: typed, keepCopy: (adminDeletes && !doomed.demo) ? keepCopy : false }))
      .then(async (done) => {
        setNotice(`"${done.deletedName || doomed.name}" was deleted.${done.keptCopy ? " A safety copy was kept." : ""}${done.warning ? ` ${done.warning}` : ""}`);
        setDoomed(null);
        setTyped("");
        await load();
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not delete the company"))
      .finally(() => setBusy(""));
  };

  const STEPS = ["Details", "Review", "Finish"];
  const stepIndex = step === "form" ? 0 : step === "review" ? 1 : step === "ready" ? 2 : -1;
  const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || "").join("") || "?";

  if (!allowed) {
    return (
      <Card>
        <h1 className="font-semibold">Companies</h1>
        <p className="mt-2 text-sm text-muted">Companies are opened by an administrator.</p>
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="font-display text-2xl font-semibold">Companies</h1>
        <p className="text-sm text-muted">One company is open at a time. A backup restores only into the open company.</p>
      </div>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {stepIndex >= 0 ? (
        <ol className="flex items-center gap-2 text-xs" aria-label="Steps">
          {STEPS.map((label, i) => (
            <li key={label} className="flex items-center gap-2">
              <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-semibold ${i <= stepIndex ? "bg-primary text-primary-fg" : "bg-sunken text-muted"}`}>{i + 1}</span>
              <span className={i === stepIndex ? "font-medium" : "text-muted"}>{label}</span>
              {i < STEPS.length - 1 ? <span className="h-px w-6 bg-border" /> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {step === "list" ? (
        <>
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-semibold">Your companies</h2>
                <p className="text-xs text-muted">{limit > 0 ? `${used} of ${limit} companies used${rows.length > used ? " (demo companies are free)" : ""}` : `${rows.length} ${rows.length === 1 ? "company" : "companies"}`}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={Boolean(busy) || full} onClick={() => { setNotice(""); setDraft(emptyDraft()); security.reset(); setStep("form"); }}>Create new company</Button>
                <Button type="button" variant="secondary" disabled={Boolean(busy) || full} onClick={() => { setNotice(""); setPicked(null); setAskPassword(false); setBackupPassword(""); setError(""); setStep("backup"); }}>Create from a backup file</Button>
              </div>
            </div>
            {full ? <p className="text-xs text-muted">This database allows {limit} companies. Delete one you no longer need in Companies to add another.</p> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              {rows.map((row) => (
                <div key={row.id} className={`flex flex-col gap-3 rounded-xl border px-4 py-3 text-sm ${row.id === active ? "border-primary/50 bg-primary/5" : "border-border"}`}>
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-sunken text-sm font-semibold">{initials(row.name)}</span>
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium">{row.name}</span>
                      </div>
                      <div className="text-xs text-muted">{row.createdAt ? `Created ${row.createdAt.slice(0, 10)}` : "Created before dates were kept"}</div>
                    </div>
                  </div>
                  {(() => {
                    const status = companyStatus({
                      id: row.id,
                      active,
                      userName: peekLocalUser()?.displayName || "",
                      remember,
                      remembered: readRemembered(row.id),
                      parked: parked[row.id],
                    });
                    return (
                      <div className="flex flex-wrap items-center gap-2" data-company-status={status.kind}>
                        <Badge tone={status.kind === "open" ? "success" : status.kind === "remembered" ? "warn" : "muted"}>{status.label}</Badge>
                        {row.country ? <Badge tone="primary">{row.country}</Badge> : null}
                        <span title={engineMark(row).title} data-company-engine={engineMark(row).code}><Badge tone={row.engine === "native" ? "success" : "muted"}>{engineMark(row).code}</Badge></span>
                        {row.demo ? <Badge tone="warn">Demo</Badge> : null}
                        {status.detail ? <span className="text-xs text-muted">{status.detail}</span> : null}
                        {status.kind === "remembered" ? (
                          <button
                            type="button"
                            className="text-xs underline text-muted"
                            disabled={Boolean(busy)}
                            onClick={() => {
                              forgetRemembered(row.id);
                              void forgetCompanySignIn(row.id).catch(() => undefined).then(() => load().catch(() => undefined)).then(() => setTick((n) => n + 1));
                            }}
                          >
                            Forget sign-in
                          </button>
                        ) : null}
                      </div>
                    );
                  })()}
                  <div className="flex gap-2">
                    <Button type="button" variant="secondary" disabled={Boolean(busy) || row.id === active} onClick={() => askOpen(row)}>{row.id === active ? "Currently open" : "Open"}</Button>
                    {(row.demo || adminDeletes) && row.id !== active && rows.length > 1 ? (
                      <Button type="button" variant="danger" disabled={Boolean(busy)} onClick={() => { setNotice(""); setError(""); setTyped(""); setKeepCopy(true); setDoomed(row); }}>Delete</Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </Card>
          <Card className="space-y-4" data-demo-companies>
            <div>
              <h2 className="font-semibold">Try a demo company</h2>
              <p className="text-xs text-muted">Ready-made sample companies with data, users and transactions, so you can try SJMR before you enter your own data. Pick one to see what it holds.</p>
            </div>
            <DemoPicker demos={DEMO_COMPANIES.filter((demo) => countries.some((c) => c.code === demo.country))} created={(demo) => demoCreated(rows, demo)} busy={busy} onCreate={createFromDemo} buttonLabel="Create demo company" />
          </Card>
        </>
      ) : null}
      {step === "backup" ? (
        <Card className="space-y-3">
          <h2 className="font-semibold">Create a company from a backup file</h2>
          <p className="text-sm text-muted">The backup is restored into a new company. Your open company is not touched. The country comes from the backup and cannot change.</p>
          {!picked ? (
            <>
              {askPassword ? <Field label="Backup password (only for a locked backup)"><Input type="password" value={backupPassword} onChange={(e) => setBackupPassword(e.target.value)} autoComplete="off" /></Field> : null}
              <div className="flex gap-2">
                <Button type="button" disabled={Boolean(busy)} onClick={pickBackupFile}>{busy || "Choose backup file"}</Button>
                <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => { setError(""); setStep("list"); }}>Back</Button>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-lg border border-border px-3 py-2 text-sm">
                <div className="font-medium">{picked.name}</div>
                <div className="text-xs text-muted">{[picked.countryName, picked.exportedAt ? `backup of ${picked.exportedAt.slice(0, 10)}` : "", picked.file.name].filter(Boolean).join(" · ")}</div>
              </div>
              <Field label="Company name"><Input value={backupName} onChange={(e) => setBackupName(e.target.value)} /></Field>
              <div className="flex gap-2">
                <Button type="button" disabled={Boolean(busy) || !backupName.trim()} onClick={createFromBackup}>{busy || "Create company"}</Button>
                <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => { setPicked(null); setError(""); }}>Back</Button>
              </div>
            </>
          )}
        </Card>
      ) : null}
      {step === "form" || step === "review" ? (
        <Card className="space-y-3">
          <h2 className="font-semibold">{step === "review" ? "Review" : "New company"}</h2>
          {step === "form" ? (
            <>
              <Field label="Name"><Input value={draft.name} onChange={(e) => set("name", e.target.value)} /></Field>
              <Field label="Country">
                {countries.length <= 1 ? (
                  <p className="text-sm">{countries[0]?.name ?? "-"}</p>
                ) : (
                  <Select value={draft.country} onChange={(e) => set("country", e.target.value)}>
                    {countries.map((c) => <option key={c.code} value={c.code}>{c.preview ? `${c.name} (preview)` : c.name}</option>)}
                  </Select>
                )}
              </Field>
              <p className="text-xs text-muted">
                {countryChoice(draft.country)?.regime === "GEN"
                  ? "Choose the currency below; the books use its decimals. The country and currency are fixed once the company is created."
                  : <>Currency: {countryChoice(draft.country)?.currency ?? "-"} · {countryChoice(draft.country)?.currencyDecimals ?? 2} decimals. The country and its tax rules are fixed once the company is created.</>}
              </p>
              {countryChoice(draft.country)?.regime === "GEN" ? <GeneralTaxFields value={draft.generalTax} onChange={(json) => set("generalTax", json)} /> : null}
              <CurrencyFields
                currency={draft.currency || countryChoice(draft.country)?.currency || ""}
                symbol={draft.currencySymbol || (countryChoice(draft.country)?.regime === "GEN" ? "none" : "")}
                decimals={draft.invoiceDecimals}
                booksDecimals={countryChoice(draft.country)?.regime === "GEN" ? currencyInfo(draft.currency || "USD").decimals : countryChoice(draft.country)?.currencyDecimals ?? 2}
                onChange={(patch) => setDraft((prev) => ({
                  ...prev,
                  ...(patch.currency !== undefined ? { currency: patch.currency } : {}),
                  ...(patch.currency_symbol !== undefined ? { currencySymbol: patch.currency_symbol } : {}),
                  ...(patch.invoice_decimals !== undefined ? { invoiceDecimals: patch.invoice_decimals } : {}),
                }))}
              />
              {/* Fix 640: a General company: the tax number only while it has a tax, under the name its setup gives it. */}
              {countryRegime !== "GEN" ? <Field label={features.taxIdLabel}><Input value={draft.trn} onChange={(e) => set("trn", e.target.value)} /></Field>
                : generalDraftOf(draft.generalTax).taxOn ? <Field label={generalDraftOf(draft.generalTax).taxIdLabel || "Tax number"}><Input value={draft.trn} onChange={(e) => set("trn", e.target.value)} /></Field> : null}
              {features.partyState ? (
                <>
                  <Field label="State">
                    <Select value={draft.stateCode} onChange={(e) => set("stateCode", e.target.value)}>
                      <option value="">Taken from the {features.taxIdLabel}</option>
                      {stateChoices(countryRegime).map((st) => <option key={st.code} value={st.code}>{st.name} ({st.code})</option>)}
                    </Select>
                  </Field>
                  <Field label="Legal name (as registered)"><Input value={draft.legalName} onChange={(e) => set("legalName", e.target.value)} /></Field>
                  <p className="text-xs text-muted">{countryChoice(draft.country)?.preview ? "Preview: India GST documents are not released yet. Use this company for trial only, not for real books." : ""}</p>
                </>
              ) : null}
              <Field label="Address"><Input value={draft.address} onChange={(e) => set("address", e.target.value)} /></Field>
              <Field label="Phone"><Input value={draft.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
              <Field label="Email"><Input value={draft.email} onChange={(e) => set("email", e.target.value)} /></Field>
              <Field label="Financial year start"><Input type="date" value={draft.fyStart} onChange={(e) => set("fyStart", e.target.value)} /></Field>
              {security.fields}
              <NewCompanyBrand value={draft} onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))} />
              <div className="flex gap-2">
                <Button type="button" onClick={() => { if (security.problem) return setError(security.problem); const tax = checkCompanyTax(countryRegime, { taxId: draft.trn, stateCode: draft.stateCode }); if (!draft.name.trim()) setError("Company name is required"); else if (!tax.ok) setError(tax.error); else { setError(""); setStep("review"); } }}>Review</Button>
                <Button type="button" variant="secondary" onClick={() => { setError(""); setStep("list"); }}>Back</Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm">{draft.name}</p>
              <p className="text-sm text-muted">{[countryRegime === "GEN" ? `${generalDraftOf(draft.generalTax).countryName || "General"} (General)` : countryChoice(draft.country)?.name, draft.trn, stateChoices(countryRegime).find((st) => st.code === draft.stateCode)?.name, draft.legalName, draft.address, draft.phone, draft.email, draft.fyStart].filter(Boolean).join(" · ") || "No extra details"}</p>
              <div className="flex gap-2">
                <Button type="button" disabled={Boolean(busy)} onClick={startCreate}>{busy || "Create"}</Button>
                <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => setStep("form")}>Back</Button>
              </div>
            </>
          )}
        </Card>
      ) : null}
      {step === "ready" ? (
        <Card className="space-y-3">
          <h2 className="font-semibold">{draft.name || "New company"}</h2>
          <p className="text-sm text-muted">The new books are empty. Finish setup, or restore a backup into this company only.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={Boolean(busy)} onClick={finish}>{busy || "Finish setup"}</Button>
            <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={restore}>Restore a backup into this new company</Button>
            <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={backToDetails}>Back to details</Button>
            <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => { void abortNewCompany().then(() => { try { sessionStorage.removeItem("sjmr.expect-company"); } catch { /* ignore */ } setPendingId(""); setStep("list"); }).catch((err) => setError(err instanceof Error ? err.message : "Could not cancel")); }}>Cancel</Button>
          </div>
          {pendingId ? <p className="text-xs text-muted">Waiting to register this company.</p> : null}
        </Card>
      ) : null}
      {warnOpen ? (
        <FormDialog
          title="Other users are signed in"
          onClose={() => setWarnOpen(null)}
          footer={
            <>
              <Button type="button" variant="secondary" onClick={() => setWarnOpen(null)}>Cancel</Button>
              <Button type="button" onClick={() => { const id = warnOpen.id; setWarnOpen(null); openOne(id); }}>Switch anyway</Button>
            </>
          }
        >
          <p className="text-sm">
            {warnOpen.users.length === 1 ? "1 user is" : `${warnOpen.users.length} users are`} signed in on other PCs or phones: <strong>{warnOpen.users.join(", ")}</strong>.
          </p>
          <p className="text-sm">
            Opening <strong>{warnOpen.name}</strong> signs them out. They must log in again to {warnOpen.name}, and anything they have not saved on their screen is lost.
          </p>
        </FormDialog>
      ) : null}
      {doomed ? (
        <FormDialog
          title="Delete company"
          busy={Boolean(busy)}
          onClose={() => setDoomed(null)}
          footer={
            <>
              <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => setDoomed(null)}>Cancel</Button>
              <Button type="button" variant="danger" disabled={Boolean(busy) || typed.trim() !== doomed.name.trim()} onClick={confirmDelete}>{busy || "Delete company and its data"}</Button>
            </>
          }
        >
          <p className="text-sm">This removes <strong>{doomed.name}</strong> with all its invoices, entries, customers, stock and users from this PC. It cannot be undone, except from a kept copy.</p>
          {(adminDeletes && !doomed.demo) ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={keepCopy} onChange={(e) => setKeepCopy(e.target.checked)} />
              Keep a copy of the books in the deleted-companies folder
            </label>
          ) : (
            <p className="text-sm text-muted">This is a demo company. You can create it again from "Try a demo company" below.</p>
          )}
          <Field label={`Type the company name to confirm: ${doomed.name}`}><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>
        </FormDialog>
      ) : null}
    </div>
  );
}
