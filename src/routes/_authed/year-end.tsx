import { ResizableListTable } from "@/components/list-column-resize";
import { runOperation } from "@/lib/db-operation";
import { moneyDecimals } from "@/lib/money";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  overview,
  prepare,
  configure,
  close,
  reopen,
  reconcileLegacy,
} from "@/lib/server/year-end";
import { useApp } from "@/lib/use-app";
import { Card, Button, Alert, Input, Field } from "@/components/ui";
import { askHiSecPin } from "@/lib/hi-sec";
import { confirmChoice } from "@/components/confirm-dialog";
import { nid } from "@/lib/ids";
import { designSheet } from "@/lib/list-packs";
import { downloadExcel, printHtml, reportFrame } from "@/lib/report-export";
import { escapeHtml } from "@/lib/statement-layout";
import type { FiscalConfig } from "@/lib/year-end";
import { openAppPathReported } from "@/lib/doc-window";
// Closing and reopening a year back up and post journals: they lock the window and show the status bar (Fix 142).
const closeLocked = (input: Parameters<typeof close>[0]) => runOperation({ title: "Closing the financial year", steps: ["Backup", "Closing journals"], startNow: true }, () => close(input));
const reopenLocked = (input: Parameters<typeof reopen>[0]) => runOperation({ title: "Reopening the financial year", steps: ["Backup", "Reversing journals"], startNow: true }, () => reopen(input));

export const Route = createFileRoute("/_authed/year-end")({
  component: YearEnd,
});
type Overview = Awaited<ReturnType<typeof overview>>;
type Preview = Awaited<ReturnType<typeof prepare>>;
function YearEnd() {
  const { staff, can } = useApp();
  const [desk, setDesk] = useState<Overview | null>(null);
  const [config, setConfig] = useState<FiscalConfig | null>(null);
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reason, setReason] = useState("");
  const openAppPath = (path: string, key: string) =>
    void openAppPathReported(path, key, "Year-end supporting report", setError);
  const request = useRef("");
  const admin = ["ADMIN", "SUPERADMIN"].includes(staff?.role || "");
  async function refresh() {
    const d = await overview();
    setDesk(d);
    setConfig(d.config);
    setSelected((v) => v || d.years.at(-1)?.start || "");
  }
  useEffect(() => {
    void refresh().catch((e) => setError(String(e.message || e)));
  }, []);
  async function run(name: string, fn: () => Promise<void>) {
    setBusy(name);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }
  const money = (n: number) =>
    n.toLocaleString(undefined, {
      minimumFractionDigits: moneyDecimals(),
      maximumFractionDigits: moneyDecimals(),
    });
  function exportChecklist() {
    if (!preview) return;
    void run("export", async () => {
      await downloadExcel(`year-end-${selected}.xls`, [
        {
          name: "Checklist",
          headers: ["Result", "Detail"],
          rows: [
            ...preview.errors.map((e) => ["BLOCKED", e]),
            ...preview.warnings.map((e) => ["REVIEW", e]),
            ["Operating profit / loss", preview.operatingProfit],
            ["Transfer", preview.preview.profit],
            ["Revision", preview.revision],
          ],
        },
        designSheet("yearend-balances", ["code", "account", "type", "debit", "credit"], preview.balances.map((a) => [a.code, a.name, a.type, a.debit, a.credit]), { name: "Trial balance", company: desk?.company?.company_name ? String(desk.company.company_name) : undefined }),
        designSheet("yearend-journal", ["account", "debit", "credit"], preview.preview.lines.map((l) => [l.code, l.debit, l.credit]), { name: "Journal preview", company: desk?.company?.company_name ? String(desk.company.company_name) : undefined }),
      ]);
    });
  }
  const livePreview = preview;
  function closingReport(saved?: Record<string, unknown>) {
    let report = livePreview;
    if (saved) {
      try {
        report = JSON.parse(String(saved.snapshot)) as Preview;
      } catch {
        setError("Saved closing report could not be read.");
        return;
      }
    }
    const preview = report;
    if (!preview) return;
    const esc = (v: unknown) => escapeHtml(String(v ?? ""));
    // Fix 746: Report design chrome (company, Printed on / by, footer); the body keeps the same facts
    const html = reportFrame("Year-End Closing", desk?.company, `<p>Operating profit/loss ${esc(money(preview.operatingProfit))}. Transfer ${esc(money(preview.preview.profit))}.</p><h2>Checks</h2><ul>${[...preview.errors, ...preview.warnings].map((x) => `<li>${esc(x)}</li>`).join("")}</ul><h2>Trial balance</h2><table><thead><tr><th>Code</th><th>Account</th><th>Type</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead><tbody>${preview.balances.map(a => `<tr><td>${esc(a.code)}</td><td>${esc(a.name)}</td><td>${esc(a.type)}</td><td class="num">${esc(money(a.debit))}</td><td class="num">${esc(money(a.credit))}</td></tr>`).join("")}</tbody></table><h2>Closing journal</h2><table><thead><tr><th>Account</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead><tbody>${preview.preview.lines.map((l) => `<tr><td>${esc(l.code)}</td><td class="num">${esc(money(l.debit))}</td><td class="num">${esc(money(l.credit))}</td></tr>`).join("")}</tbody></table><h2>History</h2>${desk?.history
      .filter((r) => String(r.start_date).slice(0, 10) === selected)
      .map(
        (r) =>
          `<p>${esc(r.action)} · revision ${esc(r.revision)} · ${esc(r.created_at)} · ${esc(r.actor_name || r.actor)} · backup ${esc(r.backup_ref)} · ${esc(r.reason)}</p>`,
      )
      .join("")}`, { currency: String(desk?.company?.currency ?? ""), period: `${preview.period.start} – ${preview.period.end}` });
    void run("print", async () => {
      await printHtml("Year-End Closing", html);
    });
  }
  if (!desk || !config)
    return (
      <div className="p-4">
        {error ? (
          <Alert tone="danger">{error}</Alert>
        ) : (
          "Loading year-end workspace…"
        )}
      </div>
    );
  const active = desk.years.find((y) => y.start === selected);
  const selectedHistory = desk.history.filter(
    (r) => String(r.start_date).slice(0, 10) === selected,
  );
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Year-End Closing</h1>
        <p className="text-sm text-muted">
          {String(desk.company?.company_name || "")} ·{" "}
          {String(desk.company?.currency || "")} · Optional closing, with full
          transaction history retained.
        </p>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {message && <Alert tone="success">{message}</Alert>}
      <Card className="space-y-3">
        <details open={!config.confirmed}>
          <summary className="cursor-pointer font-semibold">
            Financial calendar & closing settings{" "}
            {config.enabled ? "· On" : "· Off"}
          </summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Field label="Year starts — month">
              <Input
                type="number"
                min="1"
                max="12"
                disabled={!admin || !!desk.history.length}
                value={config.start_month}
                onChange={(e) =>
                  setConfig({ ...config, start_month: Number(e.target.value) })
                }
              />
            </Field>
            <Field label="Year starts — day">
              <Input
                type="number"
                min="1"
                max="31"
                disabled={!admin || !!desk.history.length}
                value={config.start_day}
                onChange={(e) =>
                  setConfig({ ...config, start_day: Number(e.target.value) })
                }
              />
            </Field>
            <Field label="First accounting date / conversion boundary">
              <Input
                type="date"
                disabled={!admin || !!desk.history.length}
                value={config.first_date || ""}
                onChange={(e) =>
                  setConfig({ ...config, first_date: e.target.value })
                }
              />
            </Field>
            <Field label="Accumulated profit / loss equity account">
              <select
                className="w-full rounded border p-2"
                disabled={!admin || !!desk.history.length}
                value={config.equity_code}
                onChange={(e) =>
                  setConfig({ ...config, equity_code: e.target.value })
                }
              >
                <option value="">Select existing equity account</option>
                {desk.equity.map((a) => (
                  <option key={a.code} value={a.code}>
                    {a.code} · {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={!admin || !!desk.history.length}
                checked={config.confirmed}
                onChange={(e) =>
                  setConfig({ ...config, confirmed: e.target.checked })
                }
              />
              Confirm this company’s calendar and first date
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={!admin}
                checked={config.enabled}
                onChange={(e) =>
                  setConfig({ ...config, enabled: e.target.checked })
                }
              />
              Enable closing tools
            </label>
          </div>
          <p className="my-3 text-sm text-muted">
            Closing uses General Journal Add permission; reopening uses Edit
            permission. Both require existing Hi-Sec verification. Calendar and
            equity mapping are protected after the first close. Switching tools
            off retains every lock.
          </p>
          {admin && (
            <Button
              disabled={!!busy}
              onClick={() =>
                void run("settings", async () => {
                  await configure({ data: config });
                  await refresh();
                  setPreview(null);
                  setMessage("Settings saved. No journal was posted.");
                })
              }
            >
              Save settings
            </Button>
          )}
        </details>
      </Card>
      {!desk.config.confirmed ? (
        <Alert tone="warn">
          Confirm the company calendar to list financial years. An initial short
          period starts on the first accounting date.
        </Alert>
      ) : (
        <>
          <Card className="overflow-x-auto">
            <ResizableListTable listId="year-end-history" className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th className="p-2">Financial year</th>
                  <th>Status</th>
                  <th>Revision</th>
                  <th>Profit / loss</th>
                  <th>Closed at / operator</th>
                </tr>
              </thead>
              <tbody>
                {desk.years.map((y) => {
                  const h = desk.history.find(
                    (r) =>
                      String(r.start_date).slice(0, 10) === y.start &&
                      r.action === "CLOSE",
                  );
                  let profit = "—";
                  if (h)
                    try {
                      profit = money(
                        JSON.parse(String(h.snapshot)).operatingProfit,
                      );
                    } catch {
                      /* old snapshot */
                    }
                  return (
                    <tr
                      key={y.start}
                      className={selected === y.start ? "bg-sunken" : ""}
                    >
                      <td className="p-2">
                        <button
                          className="text-primary underline"
                          onClick={() => {
                            setSelected(y.start);
                            setPreview(null);
                            setAck(false);
                            request.current = "";
                          }}
                        >
                          {y.start} – {y.end}
                        </button>
                      </td>
                      <td>{String(y.status || "OPEN")}</td>
                      <td>{String(y.revision || "—")}</td>
                      <td>{profit}</td>
                      <td>
                        {h
                          ? `${String(h.created_at)} · ${String(h.actor_name || h.actor)}`
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </ResizableListTable>
          </Card>
          <Card className="space-y-3">
            {desk.config.enabled && can("journals", "add") && (
              <Button
                variant="secondary"
                disabled={!!busy || !selected}
                onClick={() =>
                  void run("batch", async () => {
                    const completed: string[] = [];
                    let pin: string | null = null;
                    try {
                      const latest = await overview();
                      for (const y of latest.years.filter(
                        (y) => y.start <= selected && y.status !== "CLOSED",
                      )) {
                        const p = await prepare({ data: { start: y.start } });
                        setSelected(y.start);
                        setPreview(p);
                        setAck(false);
                        if (p.errors.length)
                          throw new Error(p.errors.join("\n"));
                        const details = p.preview.lines
                          .map(
                            (l) =>
                              `${l.code}: Dr ${money(l.debit)} / Cr ${money(l.credit)}`,
                          )
                          .join("\n");
                        if (
                          !(await confirmChoice(
                            `${y.start} – ${y.end}\n${p.warnings.join("\n")}\n${details}\nTransfer ${money(p.preview.profit)} to ${p.config.equity_code}. Confirm review, backup, posting and lock for this year?`,
                            {
                              title: `Review next year in batch · ${desk.company?.company_name || "Current company"}`,
                              confirmLabel: "Reviewed — back up & close",
                            },
                          ))
                        )
                          break;
                        if (pin === null)
                          pin = await askHiSecPin(
                            "Authorize sequential year-end closing",
                            staff?.role,
                          );
                        if (pin === null) break;
                        await closeLocked({
                          data: {
                            start: y.start,
                            requestKey: nid(),
                            revision: p.revision,
                            acknowledged: true,
                            pin,
                          },
                        });
                        completed.push(y.start);
                        await refresh();
                        setPreview(null);
                      }
                    } catch (e) {
                      throw new Error(
                        `${completed.length ? `Closed successfully: ${completed.join(", ")}. ` : ""}${e instanceof Error ? e.message : String(e)} Retry resumes only open years.`, { cause: e },
                      );
                    }
                    setMessage(
                      completed.length
                        ? `Closed successfully: ${completed.join(", ")}.`
                        : "No additional year was closed.",
                    );
                  })
                }
              >
                Review & close open years through selected year
              </Button>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <strong>
                {selected} – {active?.end}
              </strong>
              <Button
                disabled={!!busy || !selected}
                onClick={() =>
                  void run("prepare", async () => {
                    setPreview(await prepare({ data: { start: selected } }));
                    setAck(false);
                  })
                }
              >
                {busy === "prepare" ? "Preparing…" : "Prepare / Refresh"}
              </Button>
              {preview && (
                <>
                  <Button variant="secondary" onClick={exportChecklist}>
                    Export checklist
                  </Button>
                  <Button variant="secondary" onClick={() => closingReport()}>
                    Print / save closing report
                  </Button>
                </>
              )}
            </div>
            {preview && (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <h2 className="font-semibold">Readiness</h2>
                    {preview.errors.map((e) => (
                      <p className="text-sm text-danger" key={e}>
                        {e}
                      </p>
                    ))}
                    {!preview.errors.length && (
                      <p className="text-sm">Accounting controls passed.</p>
                    )}
                    {preview.warnings.map((w) => (
                      <p className="mt-2 text-sm text-muted" key={w}>
                        {w}
                      </p>
                    ))}
                  </div>
                  <div>
                    <h2 className="font-semibold">Closing journal preview</h2>
                    <p className="text-sm">
                      Posting date {preview.period.end} · Equity{" "}
                      {preview.config.equity_code}
                    </p>
                    <table className="w-full text-sm">
                      <thead>
                        <tr>
                          <th>Account</th>
                          <th>Debit</th>
                          <th>Credit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.preview.lines.map((l) => (
                          <tr key={l.code}>
                            <td>{l.code}</td>
                            <td className="text-right">{money(l.debit)}</td>
                            <td className="text-right">{money(l.credit)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p>
                      Operating profit / loss: {money(preview.operatingProfit)}
                    </p>
                    {!preview.preview.lines.length && (
                      <p>
                        No residual income or expenses. A no-journal close will
                        be recorded.
                      </p>
                    )}
                  </div>
                </div>
                <details>
                  <summary className="cursor-pointer">
                    Adjusted pre-close balances & supporting schedules
                  </summary>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr>
                          <th>Account</th>
                          <th>Name</th>
                          <th>Type</th>
                          <th>Debit balance</th>
                          <th>Credit balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.balances
                          .filter((a) => a.debit || a.credit)
                          .map((a) => (
                            <tr key={a.code}>
                              <td>
                                <button
                                  className="underline"
                                  onClick={() =>
                                    openAppPath(
                                      `/reports?tab=ledger&code=${encodeURIComponent(a.code)}&from=${selected}&to=${active?.end}`,
                                      `ledger-${a.code}`,
                                    )
                                  }
                                >
                                  {a.code}
                                </button>
                              </td>
                              <td>{a.name}</td>
                              <td>{a.type}</td>
                              <td>{money(Math.max(0, a.debit - a.credit))}</td>
                              <td>{money(Math.max(0, a.credit - a.debit))}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                    <h3 className="mt-3 font-semibold">Stock reconciliation</h3>
                    <p>
                      {preview.stockReconciliation.method} · Subledger{" "}
                      {money(preview.stockReconciliation.subledger)} · Inventory
                      GL {money(preview.stockReconciliation.ledger)} ·
                      Difference {money(preview.stockReconciliation.difference)}
                    </p>
                    <h3 className="mt-3 font-semibold">Tax reconciliation</h3>
                    <p>
                      {preview.tax.regime} · {preview.tax.documents} documents ·{" "}
                      {preview.tax.differences.length} differences
                    </p>
                    {preview.tax.differences.map((d, i) => (
                      <p key={i} className="text-sm">
                        {d.docNo} · {d.field} · Stored {String(d.stored)} /
                        Expected {String(d.expected)} · {d.note}
                      </p>
                    ))}
                    <h3 className="mt-3 font-semibold">
                      Party ledger balances at year-end
                    </h3>
                    <table className="text-sm">
                      <tbody>
                        {preview.parties.map((p, i) => (
                          <tr key={i}>
                            <td>
                              {String(p.party_type)} · {String(p.party_id)}
                            </td>
                            <td>{money(Number(p.balance))}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="mt-3 text-sm">
                      Party balances as at year-end: {preview.parties.length} ·
                      Stock positions: {preview.stock.length} · Drafts:{" "}
                      {preview.drafts.length}.
                    </p>
                    <Button
                      variant="secondary"
                      onClick={() =>
                        openAppPath(
                          `/reports?tab=pl&from=${selected}&to=${active?.end}`,
                          "year-end-pl",
                        )
                      }
                    >
                      Operating P&L
                    </Button>{" "}
                    <Button
                      variant="secondary"
                      onClick={() =>
                        openAppPath(
                          `/reports?tab=bs&from=${selected}&to=${active?.end}`,
                          "year-end-bs",
                        )
                      }
                    >
                      Balance sheet
                    </Button>
                  </div>
                </details>
                {preview.candidates.length > 0 && (
                  <div className="space-y-2">
                    <h2 className="font-semibold">Historical closing review</h2>
                    <p className="text-sm">
                      Review every equity / income / expense journal. Confirm
                      “Closing” only for a verified historical profit transfer;
                      it will be excluded from operating P&L.
                    </p>
                    {preview.candidates.map((c) => (
                      <div
                        key={c.id}
                        className="flex flex-wrap items-center gap-2 border-b py-2"
                      >
                        <button
                          className="underline"
                          onClick={() =>
                            openAppPath(
                              `/journals?open=${encodeURIComponent(c.id)}`,
                              `journal-${c.id}`,
                            )
                          }
                        >
                          {c.ref_no || c.id}
                        </button>
                        <span>{c.narration}</span>
                        {(["CLOSING", "ORDINARY"] as const).map((t) => (
                          <Button
                            key={t}
                            disabled={
                              !!busy ||
                              !reason.trim() ||
                              !can("journals", "edit")
                            }
                            variant="secondary"
                            onClick={() =>
                              void run("legacy", async () => {
                                const pin = await askHiSecPin(
                                  `Confirm historical journal treatment: ${t}`,
                                  staff?.role,
                                );
                                if (pin === null) return;
                                await reconcileLegacy({
                                  data: {
                                    journalId: c.id,
                                    treatment: t,
                                    reason,
                                    pin,
                                  },
                                });
                                setPreview(
                                  await prepare({ data: { start: selected } }),
                                );
                              })
                            }
                          >
                            {t === "CLOSING"
                              ? "Confirm closing"
                              : "Ordinary entry"}
                          </Button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={ack}
                    onChange={(e) => setAck(e.target.checked)}
                  />
                  I reviewed the warnings and supporting reports. A verified
                  backup will be saved before posting and locking this year.
                </label>
                <Button
                  disabled={
                    !!busy ||
                    !ack ||
                    !!preview.errors.length ||
                    !can("journals", "add")
                  }
                  onClick={() =>
                    void run("close", async () => {
                      if (
                        !(await confirmChoice(
                          `Close ${selected} to ${active?.end}? Transfer ${money(preview.preview.profit)} to ${preview.config.equity_code} and lock dated changes.`,
                          {
                            title: `Close financial year · ${desk.company?.company_name || "Current company"}`,
                            confirmLabel: "Back up & close",
                          },
                        ))
                      )
                        return;
                      const pin = await askHiSecPin(
                        "Authorize year-end closing",
                        staff?.role,
                      );
                      if (pin === null) return;
                      request.current ||= nid();
                      await closeLocked({
                        data: {
                          start: selected,
                          revision: preview.revision,
                          requestKey: request.current,
                          acknowledged: ack,
                          pin,
                        },
                      });
                      request.current = "";
                      await refresh();
                      setPreview(null);
                      setMessage(
                        `${desk.company?.company_name || "Company"} · ${selected} – ${active?.end || ""} closed. The journal, verified backup reference and period lock are recorded.`,
                      );
                    })
                  }
                >
                  {busy === "close"
                    ? "Backing up & closing…"
                    : "Close selected year"}
                </Button>
              </>
            )}
            <Field label="Reason / historical review note">
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Required for reopening or historical classification"
              />
            </Field>
            {active?.status === "CLOSED" && can("journals", "edit") && (
              <Button
                variant="secondary"
                disabled={!!busy || !reason.trim()}
                onClick={() =>
                  void run("reopen", async () => {
                    if (
                      !(await confirmChoice(
                        `Reopen ${selected}? The original closing journal is retained and a linked opposite journal will be posted.`,
                        {
                          title: `Reopen year · ${desk.company?.company_name || "Current company"}`,
                          confirmLabel: "Back up & reopen",
                        },
                      ))
                    )
                      return;
                    const pin = await askHiSecPin(
                      "Authorize reopening",
                      staff?.role,
                    );
                    if (pin === null) return;
                    request.current ||= nid();
                    await reopenLocked({
                      data: {
                        start: selected,
                        reason,
                        pin,
                        requestKey: request.current,
                      },
                    });
                    request.current = "";
                    await refresh();
                    setPreview(null);
                    setMessage(
                      `${desk.company?.company_name || "Company"} · ${selected} reopened. Original close and reversal are retained in history.`,
                    );
                  })
                }
              >
                Reopen selected year
              </Button>
            )}
          </Card>
          <Card>
            <h2 className="font-semibold">Immutable close history</h2>
            {selectedHistory.map((r) => (
              <div key={String(r.id)} className="border-b py-3 text-sm">
                <p>
                  {String(r.action)} · Revision {String(r.revision)} ·{" "}
                  {String(r.created_at)} · {String(r.actor_name || r.actor)}
                </p>
                {r.journal_id ? (
                  <button
                    className="underline"
                    onClick={() =>
                      openAppPath(
                        `/journals?open=${encodeURIComponent(String(r.journal_id))}`,
                        `journal-${r.journal_id}`,
                      )
                    }
                  >
                    View system journal
                  </button>
                ) : (
                  <span>No-activity close — no journal</span>
                )}
                {r.action === "CLOSE" && (
                  <Button
                    variant="secondary"
                    disabled={!!busy}
                    onClick={() => closingReport(r)}
                  >
                    Download closing report
                  </Button>
                )}
                <p className="break-all text-muted">
                  Backup: {String(r.backup_ref)}
                </p>
                {Boolean(r.reason) && <p>{String(r.reason)}</p>}
              </div>
            ))}
          </Card>
        </>
      )}
    </div>
  );
}
