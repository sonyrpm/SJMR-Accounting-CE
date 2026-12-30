import { useCompanySecurity } from "@/components/company-security-fields";
import { useState } from "react";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { licensedCountries } from "@/lib/module-flags";
import { availableCountries } from "@/lib/tax/meta";

/**
 * Sign-in screen (main PC): "Create new company" while every company on this PC is a demo company (Owner 2026-10-31).
 * Same create flow as Setup > Companies; on a PostgreSQL install Windows asks for an administrator for the new database.
 */
export function DemoOnlyCreate({ companyName, onCreated }: { companyName: string; onCreated: (name: string) => void }) {
  const countries = licensedCountries(availableCountries());
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [country, setCountry] = useState(countries[0]?.code ?? "");
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const security = useCompanySecurity();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  if (!open) return <button type="button" className="text-sm text-primary underline" data-demo-only-create="" onClick={() => { setError(""); setOpen(true); }}>Create new company</button>;

  const create = () => {
    if (security.problem) return setError(security.problem);
    setError("");
    if (!name.trim()) return setError("Company name is required");
    if (!user.trim() || !pass) return setError("Admin username and password are required");
    setBusy("Creating the company… (Windows may ask for administrator permission)");
    void (async () => {
      const C = await import("@/lib/companies");
      await C.companyRequest("/__desktop/companies/create", { name: name.trim(), country, username: user.trim(), password: pass });
      try {
        await C.finishNewCompany({ name: name.trim(), country }, security.credentials);
      } catch (err) {
        await C.abortNewCompany().catch(() => undefined);
        throw err;
      }
      setPass("");
      setOpen(false);
      onCreated(name.trim());
    })().catch((err) => setError(err instanceof Error ? err.message : "Could not create the company")).finally(() => setBusy(""));
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-3" data-demo-only-create-form="">
      <h3 className="font-semibold">Create new company</h3>
      <p className="text-sm text-muted">Only demo companies are on this PC. Enter the administrator user and password of the company open now{companyName ? ` (${companyName})` : ""}.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Company name"><Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></Field>
        <Field label="Country">
          <Select value={country} onChange={(e) => setCountry(e.target.value)}>
            {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Admin username"><Input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" /></Field>
        <Field label="Password"><Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" /></Field>
      </div>
      {security.fields}
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <div className="flex gap-2">
        <Button type="button" disabled={Boolean(busy)} onClick={create}>{busy ? "Creating…" : "Create company"}</Button>
        <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      {busy ? <p className="text-xs text-muted">{busy}</p> : null}
    </div>
  );
}
