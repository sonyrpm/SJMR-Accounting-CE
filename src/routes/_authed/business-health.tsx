import { ResizableListTable } from "@/components/list-column-resize";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Card } from "@/components/ui";
import { getBusinessHealth, type BusinessHealth } from "@/lib/server/business-health";
import { PERIOD_KINDS, countOf, changeText, tileStatus, type Ageing, type Finding, type PeriodKind } from "@/lib/business-health";
import { healthPrintHtml, healthSheets, healthTitle } from "@/lib/business-health-pack";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { formatCurrency, cn } from "@/lib/utils";
import { packFeatures } from "@/lib/tax/party-tax";
import { useApp } from "@/lib/use-app";

export const Route = createFileRoute("/_authed/business-health")({ component: Page });

/** Shown for a day count: a very long stock period is "365+" so one odd item does not make the cycle unreadable. */
const dayText = (v: number | null) => (v === null ? "—" : v > 365 ? "365+ days" : `${v} days`);

const BAND_COLORS = ["#2f8f83", "#c8a24a", "#d1793f", "#b3261e"];

function reportHref(tab: string, from?: string, to?: string) {
  const q = new URLSearchParams({ tab });
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  return `/reports?${q.toString()}`;
}

function linkOf(kind: Finding["link"] | string, d: BusinessHealth): string {
  switch (kind) {
    case "pl": return reportHref("pl", d.from, d.to);
    case "sales": return reportHref("sales", d.from, d.to);
    case "cust-ageing": return reportHref("ageing-customers");
    case "supp-ageing": return reportHref("ageing-vendors");
    case "stock": return reportHref("stk-age", undefined, d.to);
    case "stock-shortage": return "/inventory";
    case "bs": return reportHref("bs", d.from, d.to);
    case "tb": return reportHref("tb", d.from, d.to);
    case "logs": return "/logs";
    default: return "";
  }
}

const tone = {
  ok: { dot: "bg-success", chip: "bg-success-bg text-success", icon: "bg-success-bg text-success", mark: "✓" },
  warn: { dot: "bg-warn", chip: "bg-warn-bg text-warn", icon: "bg-warn-bg text-warn", mark: "!" },
  bad: { dot: "bg-danger", chip: "bg-danger-bg text-danger", icon: "bg-danger-bg text-danger", mark: "!" },
  info: { dot: "bg-primary", chip: "bg-primary/10 text-primary", icon: "bg-primary/10 text-primary", mark: "i" },
} as const;

function Spark({ values, warn }: { values: number[]; warn: boolean }) {
  if (values.length < 2) return <div className="h-8" />;
  const w = 200;
  const h = 30;
  const mx = Math.max(...values);
  const mn = Math.min(...values);
  const pts = values.map((v, i) => [(i * w) / (values.length - 1), h - 3 - ((v - mn) / (mx - mn || 1)) * (h - 8)] as const);
  const col = warn ? "#d98a10" : "#0f766e";
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="mt-2 block h-8 w-full" aria-hidden="true">
      <polyline fill="none" stroke={col} strokeWidth="2" points={pts.map((p) => p.join(",")).join(" ")} />
      <circle cx={last[0]} cy={last[1]} r="3" fill={col} />
    </svg>
  );
}

function Tile({ label, value, sub, subTone, status, series, href, linkText }: { label: string; value: string; sub: string; subTone?: "up" | "down" | "flat"; status: "ok" | "warn" | "none"; series: number[]; href: string; linkText: string }) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-2 text-xs text-muted">
        <span>{label}</span>
        {status !== "none" ? <span className={cn("mt-1 inline-block h-2 w-2 rounded-full", status === "warn" ? "bg-warn" : "bg-success")} aria-label={status === "warn" ? "Needs attention" : "Healthy"} /> : null}
      </div>
      <div className="mt-1 text-2xl font-bold tabular-nums tracking-tight">{value}</div>
      <div className={cn("text-xs font-semibold", subTone === "up" ? "text-success" : subTone === "down" ? "text-danger" : "text-muted")}>{sub}</div>
      <Spark values={series} warn={status === "warn"} />
      <div className="mt-1 flex justify-between text-[11px] text-muted"><span>6 months</span><span className="font-semibold text-primary">{linkText} →</span></div>
    </>
  );
  return href ? <Link to={href} className="block rounded-xl border border-border bg-surface p-4 hover:border-primary">{body}</Link> : <div className="rounded-xl border border-border bg-surface p-4">{body}</div>;
}

function TrendChart({ d }: { d: BusinessHealth }) {
  const X0 = 44;
  const Y0 = 215;
  const W = 580;
  const H = 165;
  const peak = Math.max(1, ...d.trend.map((t) => Math.max(t.netSales, t.gross, t.net)));
  const mx = peak * 1.12;
  const gw = W / Math.max(1, d.trend.length);
  const margins = d.trend.map((t) => t.margin);
  const known = margins.filter((m): m is number => m !== null);
  const lo = known.length ? Math.min(...known) - 1 : 0;
  const hi = known.length ? Math.max(...known) + 1 : 1;
  const grid = [0, 1, 2, 3, 4].map((i) => ({ y: Y0 - (H * i) / 4, label: Math.round((mx * i) / 4).toLocaleString("en-US") }));
  const line = d.trend.map((t, i) => (t.margin === null ? null : ([X0 + gw * i + gw / 2, 16 + ((hi - t.margin) / (hi - lo || 1)) * 34] as const)));
  return (
    <svg viewBox="0 0 640 250" className="h-auto w-full" role="img" aria-label="Six-month trend of net sales, gross profit, net profit and gross margin">
      {grid.map((g) => (
        <g key={g.y}><line x1={X0} x2={X0 + W} y1={g.y} y2={g.y} stroke="currentColor" opacity="0.12" /><text x={X0 - 6} y={g.y + 4} fontSize="10" textAnchor="end" fill="currentColor" opacity="0.55">{g.label}</text></g>
      ))}
      {d.trend.map((t, i) => {
        const cx = X0 + gw * i + gw / 2;
        const bars: [number, string, number][] = [[t.netSales, "#7aa6c2", -24], [t.gross, "#0f766e", 0], [t.net, "#c8a24a", 24]];
        return (
          <g key={t.key}>
            {bars.map(([v, c, dx]) => {
              const hh = Math.max(0, (H * v) / mx);
              return <rect key={c} x={cx + dx - 11} y={Y0 - hh} width="22" height={hh} rx="3" fill={c} />;
            })}
            <text x={cx} y={Y0 + 16} fontSize="11" textAnchor="middle" fill="currentColor" opacity="0.7">{t.label}</text>
          </g>
        );
      })}
      <polyline fill="none" stroke="currentColor" strokeWidth="2" points={line.filter(Boolean).map((p) => (p as readonly number[]).join(",")).join(" ")} />
      {line.map((p, i) => (p ? <g key={i}><circle cx={p[0]} cy={p[1]} r="3.5" fill="var(--color-surface, #fff)" stroke="currentColor" strokeWidth="2" /><text x={p[0]} y={p[1] - 9} fontSize="10" textAnchor="middle" fill="currentColor" fontWeight="600">{margins[i]}%</text></g> : null))}
    </svg>
  );
}

function AgeBar({ a, fmt }: { a: Ageing; fmt: (n: number) => string }) {
  return (
    <>
      <div className="my-2 flex h-6 overflow-hidden rounded-md" role="img" aria-label="Balances by age">
        {a.bands.map((b, i) => (b.amount > 0 ? <div key={b.label} style={{ width: `${(b.amount / (a.total || 1)) * 100}%`, background: BAND_COLORS[i] }} title={`${b.label}: ${fmt(b.amount)}`} /> : null))}
      </div>
      <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {a.bands.map((b, i) => <span key={b.label}><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-[-1px]" style={{ background: BAND_COLORS[i] }} />{b.label} · {fmt(b.amount)}</span>)}
      </div>
    </>
  );
}

function PartyTable({ title, amountHead, a, fmt }: { title: string; amountHead: string; a: Ageing; fmt: (n: number) => string }) {
  if (!a.top.length) return <p className="text-sm text-muted">Nothing is open.</p>;
  return (
    <ResizableListTable listId="business-health-checks" className="w-full text-sm">
      <thead><tr className="text-left text-[11px] uppercase tracking-wide text-muted"><th className="py-1.5">{title}</th><th className="py-1.5 text-right">{amountHead}</th><th className="py-1.5 text-right">Oldest</th></tr></thead>
      <tbody>
        {a.top.map((p) => <tr key={p.partyId} className="border-t border-border"><td className="py-2">{p.name}</td><td className="py-2 text-right tabular-nums">{fmt(p.amount)}</td><td className="py-2 text-right tabular-nums">{p.oldestDays} d</td></tr>)}
        {a.others.count > 0 ? <tr className="border-t border-border"><td className="py-2 text-muted">{countOf(a.others.count, "other")}</td><td className="py-2 text-right tabular-nums">{fmt(a.others.amount)}</td><td className="py-2 text-right text-muted">—</td></tr> : null}
      </tbody>
    </ResizableListTable>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-3 border-b border-border py-2 text-sm last:border-0"><span className="text-muted">{label}</span><b className="tabular-nums">{value}</b></div>;
}

function Page() {
  const { settings, staff } = useApp();
  const [kind, setKind] = useState<PeriodKind>("mtd");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [data, setData] = useState<BusinessHealth | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const gst = Boolean(packFeatures(settings?.tax_regime || "").partyState);
  const taxWord = gst ? "GST" : "VAT";
  const currency = settings?.currency || "";
  const fmt = useCallback((n: number) => formatCurrency(n, currency || "AED", "screen"), [currency]);
  const role = String(staff?.role || "").toUpperCase();
  const allowed = role === "ADMIN" || role === "SUPERADMIN" || role === "ACCOUNTANT";

  const load = useCallback(async (k: PeriodKind, c: { from: string; to: string }) => {
    setBusy(true);
    setErr("");
    try {
      setData(await getBusinessHealth({ data: { kind: k, from: c.from, to: c.to } }));
    } catch (e) {
      setData(null);
      setErr(e instanceof Error ? e.message : "Could not work out the report");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (allowed && kind !== "custom") void load(kind, custom);
    // the custom dates are only used when the Custom button asks for them
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the period kind changes
  }, [kind, allowed, load]);

  const ctx = useMemo(() => ({ company: settings, currency, taxWord, fmt }), [settings, currency, taxWord, fmt]);

  if (staff && !allowed) {
    return <div className="mx-auto max-w-2xl"><Alert tone="warn">The Business Health report is for the administrator and the accountant.</Alert></div>;
  }

  const f = data?.figures;
  const series = (pick: (t: BusinessHealth["trend"][number]) => number) => (data ? data.trend.map(pick) : []);
  const salesChange = f ? changeText(f.netSales, f.prevNetSales) : null;
  const netChange = f ? changeText(f.netProfit, f.prevNetProfit) : null;
  const arrow = (c: { pct: number | null; dir: string } | null, label: string) => (c && c.pct !== null ? `${c.dir === "up" ? "↑" : c.dir === "down" ? "↓" : "→"} ${Math.abs(c.pct)}% ${label}` : "No earlier period to compare");

  return (
    <div className="mx-auto max-w-6xl space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">Business Health</h1>
          <p className="text-sm text-muted">How the business is doing, what changed, and what to look at next.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex overflow-hidden rounded-lg border border-border" role="group" aria-label="Period">
            {PERIOD_KINDS.map((p) => (
              <button key={p.id} type="button" onClick={() => setKind(p.id)} className={cn("border-r border-border px-3 py-1.5 text-sm last:border-0", kind === p.id ? "bg-primary font-semibold text-primary-fg" : "bg-surface text-muted hover:bg-sunken")}>{p.label}</button>
            ))}
          </div>
          <Button type="button" variant="secondary" disabled={!data || busy} onClick={() => data && void downloadExcel(`business-health-${data.from}-${data.to}`, healthSheets(data, ctx))}>Excel</Button>
          <Button type="button" disabled={!data || busy} onClick={() => data && printHtml(healthTitle(data), healthPrintHtml(data, ctx), { onError: setErr })}>Print / PDF</Button>
        </div>
      </div>

      {kind === "custom" ? (
        <div className="flex flex-wrap items-end gap-2 rounded-xl border border-border bg-surface p-3 text-sm">
          <label>From <input type="date" className="ml-1 rounded-md border border-border bg-surface px-2 py-1" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></label>
          <label>To <input type="date" className="ml-1 rounded-md border border-border bg-surface px-2 py-1" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></label>
          <Button type="button" disabled={!custom.from || !custom.to || custom.from > custom.to || busy} onClick={() => void load("custom", custom)}>Show</Button>
        </div>
      ) : null}

      {err ? <Alert tone="danger">{err}</Alert> : null}
      {busy && !data ? <Card><p className="text-sm text-muted">Working out the figures from the books…</p></Card> : null}

      {data && f ? (
        <>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
            <span><b className="text-fg">{data.from} – {data.to}</b> compared with {data.prevFrom} – {data.prevTo}</span>
            <span>As of <b className="text-fg">{new Date(data.generatedAt).toLocaleString("en-GB")}</b></span>
            <span>Posted entries only · read-only</span>
            {busy ? <span className="font-semibold text-primary">Refreshing…</span> : null}
          </div>

          <Card className={cn("border-l-[5px]", data.verdict.level === "bad" ? "border-l-danger" : data.verdict.level === "warn" ? "border-l-warn" : "border-l-success")}>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="max-w-3xl">
                <h2 className="text-lg font-semibold">{data.verdict.headline}</h2>
                <p className="mt-1 text-sm text-muted">{data.verdict.text}</p>
              </div>
              <div className="flex flex-wrap gap-2 text-xs font-semibold">
                {data.verdict.watch > 0 ? <span className={cn("rounded-full px-2.5 py-1", tone.warn.chip)}>● {data.verdict.watch} to watch</span> : null}
                {data.verdict.review > 0 ? <span className={cn("rounded-full px-2.5 py-1", tone.info.chip)}>● {data.verdict.review} to review</span> : null}
                {data.verdict.healthy > 0 ? <span className={cn("rounded-full px-2.5 py-1", tone.ok.chip)}>● {data.verdict.healthy} healthy</span> : null}
              </div>
            </div>
          </Card>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Net sales · excluding tax" value={fmt(f.netSales)} sub={arrow(salesChange, "vs previous")} subTone={salesChange?.dir === "up" ? "up" : salesChange?.dir === "down" ? "down" : "flat"} status="ok" series={series((t) => t.netSales)} href={reportHref("sales", data.from, data.to)} linkText="Sales register" />
            <Tile label="Gross profit" value={fmt(f.netSales - f.cogs)} sub={f.grossMargin === null ? "No sales" : `${f.grossMargin.toFixed(1)}% margin${f.prevGrossMargin !== null ? ` · ${f.grossMargin >= f.prevGrossMargin ? "↑" : "↓"} ${Math.abs(Math.round((f.grossMargin - f.prevGrossMargin) * 10) / 10)} pts` : ""}`} subTone={f.grossMargin !== null && f.prevGrossMargin !== null && f.grossMargin < f.prevGrossMargin - 0.05 ? "down" : "flat"} status={tileStatus("gross", f, data.thresholds)} series={series((t) => t.gross)} href={reportHref("pl", data.from, data.to)} linkText="Profit & Loss" />
            <Tile label="Net profit" value={fmt(f.netProfit)} sub={`${f.netSales ? `${((f.netProfit / f.netSales) * 100).toFixed(1)}% margin · ` : ""}${arrow(netChange, "")}`.trim()} subTone={netChange?.dir === "up" ? "up" : netChange?.dir === "down" ? "down" : "flat"} status={tileStatus("net", f, data.thresholds)} series={series((t) => t.net)} href={reportHref("pl", data.from, data.to)} linkText="Profit & Loss" />
            <Tile label={`Cash & bank · ${data.to}`} value={fmt(f.cash)} sub={f.wc.cashCoverDays === null ? "Covers —" : `Covers ${f.wc.cashCoverDays} days of costs`} status={tileStatus("cash", f, data.thresholds)} series={[]} href={reportHref("bs", data.from, data.to)} linkText="Balance Sheet" />
            <Tile label="Customers owe you" value={fmt(f.receivables.total)} sub={`${fmt(f.receivables.overdue)} older than 30 days`} subTone={tileStatus("ar", f, data.thresholds) === "warn" ? "down" : "flat"} status={tileStatus("ar", f, data.thresholds)} series={[]} href={reportHref("due-invoices")} linkText="Customer ageing" />
            <Tile label="You owe suppliers" value={fmt(f.payables.total)} sub={f.payables.oldest > 0 ? `${fmt(f.payables.oldest)} older than 90 days` : "Nothing older than 90 days"} status={tileStatus("ap", f, data.thresholds)} series={[]} href={reportHref("due-bills")} linkText="Supplier ageing" />
            <Tile label="Stock at cost" value={fmt(f.inventory)} sub={f.slowStockValue > 0 ? `${fmt(f.slowStockValue)} not sold in ${data.thresholds.slowDays} days` : "No slow stock"} subTone={tileStatus("stock", f, data.thresholds) === "warn" ? "down" : "flat"} status={tileStatus("stock", f, data.thresholds)} series={[]} href={reportHref("stk-age", undefined, data.to)} linkText="Stock ageing" />
            <Tile label={`${taxWord} ${data.taxPayable < 0 ? "refundable" : "payable"} · ledger`} value={fmt(Math.abs(data.taxPayable))} sub={data.taxFiledTo ? `Filed up to ${data.taxFiledTo}` : "No return filed yet"} status="none" series={[]} href={reportHref(gst ? "gst-sales" : "vat", data.from, data.to)} linkText={gst ? "GST report" : "VAT report"} />
          </div>

          <div className="grid gap-3 lg:grid-cols-[1.25fr_1fr]">
            <Card>
              <h2 className="font-semibold">Six-month trend</h2>
              <p className="mb-2 text-xs text-muted">Net sales, gross profit and net profit, excluding tax. A month with * stops at the end date.</p>
              <div className="mb-2 flex flex-wrap gap-4 text-xs text-muted">
                <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: "#7aa6c2" }} />Net sales</span>
                <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: "#0f766e" }} />Gross profit</span>
                <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: "#c8a24a" }} />Net profit</span>
                <span><i className="mr-1 inline-block h-0.5 w-3 bg-current align-middle" />Gross margin %</span>
              </div>
              <TrendChart d={data} />
            </Card>
            <Card>
              <h2 className="font-semibold">Working capital</h2>
              <p className="mb-3 text-xs text-muted">How fast money comes in compared with how fast it goes out. Last 90 days.</p>
              {([["Customers pay in", data.wc.dso, "#0f766e"], ["You pay suppliers in", data.wc.dpo, "#c8a24a"], ["Stock sits for", data.wc.dio, "#7aa6c2"]] as const).map(([label, v, col]) => {
                const top = Math.max(60, data.wc.dso ?? 0, data.wc.dpo ?? 0, data.wc.dio ?? 0);
                return (
                  <div key={label} className="mb-3">
                    <div className="flex justify-between text-xs text-muted"><span>{label}</span><b className="text-fg">{dayText(v)}</b></div>
                    <div className="h-2.5 overflow-hidden rounded-full bg-sunken"><div className="h-full rounded-full" style={{ width: `${v === null ? 0 : Math.min(100, (v / top) * 100)}%`, background: col }} /></div>
                  </div>
                );
              })}
              <Stat label="Cash conversion cycle" value={dayText(data.wc.ccc)} />
              <Stat label="Current ratio" value={data.wc.currentRatio === null ? "—" : String(data.wc.currentRatio)} />
              <Stat label="Cash covers operating costs for" value={data.wc.cashCoverDays === null ? "—" : `${data.wc.cashCoverDays} days`} />
              {data.wc.gap !== null && data.wc.gap >= 7 ? <p className="mt-2 rounded-lg bg-primary/10 p-2.5 text-xs text-primary">Customers take {data.wc.gap} days longer to pay than you take to pay suppliers, so the business is financing its customers.</p> : null}
            </Card>
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <Card>
              <h2 className="font-semibold">Who owes you</h2>
              <p className="text-xs text-muted">Customer balances by age of the invoice. Total {fmt(data.receivables.total)}.</p>
              <AgeBar a={data.receivables} fmt={fmt} />
              <PartyTable title="Largest overdue" amountHead="Overdue" a={data.receivables} fmt={fmt} />
              <Link to={reportHref("due-invoices")} className="mt-2 inline-block text-sm font-semibold text-primary">Open customer ageing →</Link>
            </Card>
            <Card>
              <h2 className="font-semibold">Who you owe</h2>
              <p className="text-xs text-muted">Supplier balances by age of the bill. Total {fmt(data.payables.total)}.</p>
              <AgeBar a={data.payables} fmt={fmt} />
              <PartyTable title="Largest balances" amountHead="Balance" a={data.payables} fmt={fmt} />
              <p className="mt-2 rounded-lg bg-primary/10 p-2.5 text-xs text-primary">Age is counted from the document date. ACC does not store due dates, so “older than 30 days” stands in for overdue.</p>
            </Card>
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <Card>
              <h2 className="font-semibold">Next 30 days · recorded items only</h2>
              <p className="mb-2 text-xs text-muted">{data.outlook.from} – {data.outlook.to}. Cheques already entered in the books. Not a forecast.</p>
              <Stat label="Cash & bank today" value={fmt(data.outlook.cash)} />
              <Stat label={`Payable cheques dated in the period (${data.outlook.payable.length})`} value={`− ${fmt(data.outlook.payableTotal)}`} />
              <Stat label={`Receivable cheques dated in the period (${data.outlook.receivable.length})`} value={`+ ${fmt(data.outlook.receivableTotal)}`} />
              <div className="flex justify-between border-t-2 border-fg pt-2 text-sm font-bold"><span>Position at the end from recorded items</span><span className="tabular-nums">{fmt(data.outlook.position)}</span></div>
              {data.outlook.payable.length + data.outlook.receivable.length > 0 ? (
                <ul className="mt-2 space-y-1 text-xs text-muted">
                  {[...data.outlook.payable.map((x) => ({ ...x, out: true })), ...data.outlook.receivable.map((x) => ({ ...x, out: false }))].sort((a, b) => a.date.localeCompare(b.date)).map((x, i) => (
                    <li key={i} className="flex justify-between gap-3"><span>{x.date} · {x.party || (x.out ? "Payable cheque" : "Receivable cheque")}</span><span className={cn("tabular-nums", x.out ? "text-danger" : "text-success")}>{x.out ? "−" : "+"}{fmt(x.amount)}</span></li>
                  ))}
                </ul>
              ) : null}
              <p className="mt-3 rounded-lg bg-primary/10 p-2.5 text-xs text-primary"><b>Also not scheduled:</b> {data.outlook.unscheduledCount} open bills worth {fmt(data.outlook.unscheduledAmount)} have no payment date, and {fmt(data.outlook.overdueReceivables)} of customer balances older than 30 days is not assumed collected. If every open bill were paid today, cash would be {fmt(data.outlook.ifAllBillsPaid)}.</p>
            </Card>
            <Card>
              <h2 className="font-semibold">Stock health</h2>
              <p className="mb-2 text-xs text-muted">Inventory at cost {fmt(f.inventory)}.</p>
              <Stat label={`No sale in ${data.thresholds.slowDays}+ days`} value={`${fmt(f.slowStockValue)} · ${countOf(f.slowStockItems, "item")}`} />
              <Stat label="Share of stock value" value={f.inventory > 0 ? `${Math.round((f.slowStockValue / f.inventory) * 100)}%` : "—"} />
              <Stat label="Sold before the stock arrived (provisional cost)" value={countOf(f.provisionalItems, "item")} />
              <Stat label="Negative stock" value={countOf(f.negativeStockItems, "item")} />
              {data.slowStock.items.length ? (
                <ResizableListTable listId="business-health-activity" className="mt-2 w-full text-sm">
                  <thead><tr className="text-left text-[11px] uppercase tracking-wide text-muted"><th className="py-1.5">Slowest items</th><th className="py-1.5 text-right">Value</th><th className="py-1.5 text-right">Last sale</th></tr></thead>
                  <tbody>
                    {data.slowStock.items.map((i) => <tr key={i.id} className="border-t border-border"><td className="py-2">{i.name}{i.code ? ` (${i.code})` : ""}</td><td className="py-2 text-right tabular-nums">{fmt(i.value)}</td><td className="py-2 text-right tabular-nums">{i.lastSaleDays === null ? "never" : `${i.lastSaleDays} d`}</td></tr>)}
                    {data.slowStock.others.count > 0 ? <tr className="border-t border-border"><td className="py-2 text-muted">{countOf(data.slowStock.others.count, "other")}</td><td className="py-2 text-right tabular-nums">{fmt(data.slowStock.others.value)}</td><td /></tr> : null}
                  </tbody>
                </ResizableListTable>
              ) : null}
              <Link to={reportHref("stk-age", undefined, data.to)} className="mt-2 inline-block text-sm font-semibold text-primary">Open stock ageing →</Link>
            </Card>
          </div>

          <Card>
            <h2 className="font-semibold">What to look at</h2>
            <p className="mb-2 text-xs text-muted">Each finding comes from a fixed rule on your own figures. The numbers behind it are shown, and the link opens the report that proves it.</p>
            {data.findings.map((x) => {
              const t = tone[x.level];
              const href = linkOf(x.link, data);
              return (
                <div key={x.id} className="grid grid-cols-[auto_1fr_auto] items-start gap-3 border-b border-border py-3 last:border-0">
                  <span className={cn("grid h-7 w-7 place-items-center rounded-lg text-sm font-extrabold", t.icon)} aria-hidden="true">{t.mark}</span>
                  <div>
                    <strong className="block">{x.title}</strong>
                    <p className="text-sm text-muted">{x.text}</p>
                    {x.evidence.length ? <div className="mt-1 flex flex-wrap gap-1.5">{x.evidence.map((e) => <span key={e} className="rounded-md bg-sunken px-2 py-0.5 text-xs text-muted">{e}</span>)}</div> : null}
                  </div>
                  {href ? <Link to={href} className="whitespace-nowrap text-sm font-semibold text-primary">Open →</Link> : null}
                </div>
              );
            })}
          </Card>

          <Card>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <b className="mr-2">Data check</b>
              <span className={cn("rounded-full px-2.5 py-1 text-xs font-semibold", data.quality.tbBalanced ? tone.ok.chip : tone.bad.chip)}>{data.quality.tbBalanced ? "✓ Trial balance equal" : `Trial balance differs by ${fmt(data.quality.tbDifference)}`}</span>
              {data.quality.provisionalItems > 0 ? <span className={cn("rounded-full px-2.5 py-1 text-xs font-semibold", tone.info.chip)}>● {countOf(data.quality.provisionalItems, "provisional cost")}</span> : <span className={cn("rounded-full px-2.5 py-1 text-xs font-semibold", tone.ok.chip)}>✓ No provisional costs</span>}
              {data.quality.negativeStockItems > 0 ? <span className={cn("rounded-full px-2.5 py-1 text-xs font-semibold", tone.warn.chip)}>● {countOf(data.quality.negativeStockItems, "item")} with negative stock</span> : null}
              {data.taxFiledTo ? <span className={cn("rounded-full px-2.5 py-1 text-xs font-semibold", tone.ok.chip)}>✓ {taxWord} return filed to {data.taxFiledTo}</span> : null}
            </div>
          </Card>
          <div className="flex flex-wrap gap-x-5 gap-y-1 pb-6 text-xs text-muted">
            <span>Net sales and profit exclude tax. Margins use posted cost of sales.</span>
            <span>Thresholds: margin drop {data.thresholds.marginDropPts} pts · overdue {data.thresholds.overduePct}% · slow stock {data.thresholds.slowDays} days.</span>
            {data.notes.map((n) => <span key={n}>{n}</span>)}
          </div>
        </>
      ) : null}
    </div>
  );
}
