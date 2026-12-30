import { ResizableListTable } from "@/components/list-column-resize";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card } from "@/components/ui";
import { einvoiceReadiness, providerStatus, type ProviderStatus, type EInvoiceReadiness } from "@/lib/server/ae-einvoice";
import { readinessVerdict, type ReadyIssue, type Severity } from "@/lib/einvoice-readiness";
import { formatDate, cn } from "@/lib/utils";
import { normalizeRegime } from "@/lib/tax/meta";
import { useApp } from "@/lib/use-app";
import { EInvoiceArchiveCard } from "@/components/einvoice-archive-card";

export const Route = createFileRoute("/_authed/e-invoicing")({ component: Page });

const SEV: Record<Severity, { label: string; chip: string }> = {
  must: { label: "Must fix", chip: "bg-danger-bg text-danger" },
  check: { label: "Check", chip: "bg-warn-bg text-warn" },
  info: { label: "For your information", chip: "bg-primary/10 text-primary" },
};

/** Where an issue opens. */
function Target({ issue }: { issue: ReadyIssue }) {
  const ref = issue.ref;
  if (!ref) return null;
  if (ref.kind === "settings") return <Link to="/settings" hash="einvoicing" className="text-sm font-semibold text-primary">Open E-invoicing settings</Link>;
  if (ref.kind === "customer") return <Link to="/customers" search={{ create: undefined, name: undefined, child: undefined }} className="text-sm font-semibold text-primary">Open Customers</Link>;
  if (ref.kind === "credit_note") return <Link to="/credit-notes/$id" params={{ id: ref.id }} className="text-sm font-semibold text-primary">Open {ref.name || "credit note"}</Link>;
  return null;
}

function Tile({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums">{value}</div>
      {sub ? <div className="text-xs text-muted">{sub}</div> : null}
    </div>
  );
}

function Page() {
  const { settings } = useApp();
  const uae = normalizeRegime(settings?.tax_regime) === "AE";
  const [data, setData] = useState<EInvoiceReadiness | null>(null);
  const [provider, setProvider] = useState<ProviderStatus | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      setData(await einvoiceReadiness());
    } catch (e) {
      setError(e instanceof Error ? e.message : "The check could not run.");
    } finally {
      setBusy(false);
    }
  }, []);

  // Fix 262: the whole function sits behind Settings > E-invoicing > Use e-invoicing, off by default.
  const on = settings?.einvoice_enabled === true;
  useEffect(() => {
    if (uae && on) void load();
  }, [uae, on, load]);

  useEffect(() => {
    let active = true;
    setProvider(undefined);
    if (uae && on) providerStatus().then(value => { if (active) setProvider(value); }).catch(() => { if (active) setProvider(null); });
    return () => { active = false; };
  }, [uae, on, settings?.company_name]);

  if (settings && !uae) {
    return (
      <div className="mx-auto max-w-3xl">
        <Alert tone="warn">E-invoicing of this kind is for companies that use the UAE tax rules.</Alert>
      </div>
    );
  }
  if (settings && !on) {
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <Alert tone="warn">E-invoicing is switched off for this company. Nothing is checked, made or sent.</Alert>
        <Link to="/settings" hash="einvoicing" className="text-sm font-semibold text-primary">Open E-invoicing settings</Link>
      </div>
    );
  }

  let providerLabel = "Reading provider configuration…";
  if (provider === null) providerLabel = "Provider configuration unavailable";
  if (provider) {
    const environment = provider.environment === "LIVE" ? "Live" : "Sandbox (testing)";
    providerLabel = `${provider.providerLabel} · ${environment} · ${provider.ready ? "Configured" : "Setup required"}`;
    if (provider.providerAllowed === false) providerLabel = "Configured provider is not available";
    if (provider.filePlan) providerLabel = "XML file export only";
  }
  const verdict = data ? readinessVerdict(data) : null;
  const groups: Severity[] = ["must", "check", "info"];

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-display text-2xl font-semibold">E-invoicing (UAE)</h1>
          <p className="text-sm text-muted">This readiness check reviews your books locally. Open a saved invoice or credit note to create its XML file or check its submission status.</p>
          <p className="text-sm font-medium" role="status">{providerLabel}</p>
        </div>
        <Button type="button" variant="secondary" onClick={() => void load()} disabled={busy}>{busy ? "Checking..." : "Check again"}</Button>
      </div>

      <div className="rounded-lg border border-border bg-sunken px-4 py-3 text-sm text-muted">
        From 2027 UAE businesses send B2B and B2G invoices and credit notes as e-invoices through an Accredited Service Provider of the Ministry of Finance.
        This page only reads your books and lists what would stop a document from becoming an e-invoice. It changes nothing and sends nothing.
      </div>

      {error ? <Alert tone="danger">{error}</Alert> : null}

      {data && verdict ? (
        <>
          <Alert tone={verdict.tone === "good" ? "success" : verdict.tone === "warn" ? "warn" : "danger"}>{verdict.text}</Alert>
          <div className="text-xs text-muted">Invoices and credit notes from {formatDate(data.from)} to {formatDate(data.to)} (last twelve months).</div>

          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile label="Invoices" value={data.summary.invoices} sub={`${data.summary.toRegistered} to customers with a TRN`} />
            <Tile label="Without a customer TRN" value={data.summary.toUnregistered} sub="e-invoiced only when the customer is marked Business" />
            <Tile label="Customers ready" value={data.summary.customersReady} sub={`${data.summary.customersToFix} to fix of ${data.summary.customersWithTrn} with a TRN`} />
            <Tile label="Credit notes" value={data.summary.creditNotes} sub={`${data.summary.notesWithoutInvoice} not linked to an invoice`} />
          </div>

          {groups.map((sev) => {
            const rows = data.issues.filter((i) => i.severity === sev);
            if (!rows.length) return null;
            return (
              <Card key={sev} className="space-y-2">
                <div className="flex items-center gap-2">
                  <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", SEV[sev].chip)}>{SEV[sev].label}</span>
                  <span className="text-sm text-muted">{rows.length}</span>
                </div>
                <ul className="divide-y divide-border">
                  {rows.map((issue, i) => (
                    <li key={`${sev}-${i}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                      <span className="min-w-0 flex-1">{issue.text}</span>
                      <Target issue={issue} />
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}

          {data.units.length > 0 ? (
            <Card className="space-y-2">
              <h2 className="font-semibold">Units on invoice lines</h2>
              <p className="text-sm text-muted">An e-invoice line carries a standard unit code (UN/ECE). Units we could not match are sent as "one (piece)".</p>
              <div className="overflow-x-auto">
                <ResizableListTable listId="e-invoicing-status" className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-xs uppercase text-muted">
                      <th className="py-1 pr-3">Unit in your books</th>
                      <th className="py-1 pr-3">Lines</th>
                      <th className="py-1 pr-3">E-invoice code</th>
                      <th className="py-1">Match</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.units.map((u) => (
                      <tr key={u.text} className="border-b border-border/60">
                        <td className="py-1 pr-3">{u.text}</td>
                        <td className="py-1 pr-3 tabular-nums">{u.lines}</td>
                        <td className="py-1 pr-3 font-mono">{u.code}</td>
                        <td className="py-1">{u.known ? "Matched" : <span className="font-semibold text-warn">Not recognised</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </ResizableListTable>
              </div>
            </Card>
          ) : null}

          <EInvoiceArchiveCard />

          <p className="text-xs text-muted">Checked {new Date(data.generatedAt).toLocaleString()}. The rules follow the Ministry of Finance field list and the Peppol PINT AE rules.</p>
        </>
      ) : null}
    </div>
  );
}
