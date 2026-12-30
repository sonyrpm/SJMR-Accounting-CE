import { useCompanySecurity } from "@/components/company-security-fields";
import { licensedCountries } from "@/lib/module-flags";
import { useState } from "react";
import { Button, Card, Field, Select } from "@/components/ui";
import { availableCountries, countryChoice } from "@/lib/tax/meta";

/** `country` is the one chosen when the company was created; when none was recorded the person chooses it here. */
export function PendingCompanySetup({ name, country }: { name: string; country?: string }) {
  const known = country ? countryChoice(country) : null;
  const chosen = known ? known.code : "";
  const [pick, setPick] = useState(licensedCountries(availableCountries())[0]?.code ?? "");
  const security = useCompanySecurity();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const finishPending = () => {
    if (security.problem) return setError(security.problem);
    setError("");
    setBusy("Finishing…");
    // Fix 358: the details typed when the company was created (GSTIN, state, address ...) are kept by the main PC and used here
    void Promise.all([import("@/lib/companies"), import("@/lib/lan-sql").then((l) => l.booksStatus().catch(() => null))])
      .then(([m, status]) => m.finishNewCompany({ ...(status?.pendingDraft || {}), name, country: chosen || pick }, security.credentials))
      .then(() => {
        try {
          sessionStorage.removeItem("sjmr.expect-company");
        } catch {
          /* ignore */
        }
        window.location.reload();
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Could not finish");
        setBusy("");
      });
  };

  const cancelPending = () => {
    setError("");
    setBusy("Cancelling…");
    void import("@/lib/companies")
      .then((m) => m.abortNewCompany())
      .then(() => {
        try {
          sessionStorage.removeItem("sjmr.expect-company");
        } catch {
          /* ignore */
        }
        window.location.reload();
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Could not cancel");
        setBusy("");
      });
  };

  return (
    <Card className="w-full max-w-md space-y-3">
      <p className="text-sm">Company setup not finished: {name}</p>
      {chosen ? (
        <p className="text-sm text-muted">Country: {known?.name}. It is fixed once the company is created.</p>
      ) : (
        <Field label="Country">
          {licensedCountries(availableCountries()).length <= 1 ? (
            <p className="text-sm">{licensedCountries(availableCountries())[0]?.name ?? "-"}</p>
          ) : (
            <Select value={pick} onChange={(e) => setPick(e.target.value)}>
              {licensedCountries(availableCountries()).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </Select>
          )}
        </Field>
      )}
      {security.fields}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="button" disabled={Boolean(busy)} onClick={finishPending}>
          Finish
        </Button>
        <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={cancelPending}>
          Cancel
        </Button>
      </div>
    </Card>
  );
}
