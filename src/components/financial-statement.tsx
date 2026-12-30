import { taxIdLabel } from "@/lib/tax-id-label";
import { useMemo, useState } from "react";
import { ReportDrill } from "@/components/doc-ref-link";
import { docWindowKey, reportDrillPath } from "@/lib/doc-ref";
import {
  buildBalanceSheet,
  buildProfitAndLoss,
  FIN_CSS,
  type DetailMode,
  type StatementBooks,
  type StatementCompanyInfo,
  type StatementRow,
} from "@/lib/financial-statement";
import { safeLogoUrl } from "@/lib/statement-layout";
import { Money } from "@/components/money";

export function FinancialStatement({
  kind,
  data,
  mode,
  currency,
  company,
  stockWorkings = false,
}: {
  kind: "pl" | "bs";
  data: StatementBooks;
  mode: DetailMode;
  currency: string;
  company: StatementCompanyInfo;
  /** Fix 444: Opening stock + Purchases - Closing stock in Cost of sales */
  stockWorkings?: boolean;
}) {
  const model = useMemo(
    () => (kind === "pl"
      ? buildProfitAndLoss(data, { mode, currency, company, stockWorkings })
      : buildBalanceSheet(data, { mode, currency, company })),
    [kind, data, mode, currency, company, stockWorkings],
  );
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const rows = model.rows.filter((row) => {
    if (mode !== "detailed" || !row.groupKey || row.kind === "group" || row.kind === "subtotal") return true;
    return !collapsed[row.groupKey];
  });
  return (
    <div className="overflow-x-auto rounded-md border border-border bg-surface p-4 sm:p-6">
      <style>{FIN_CSS}</style>
      <article className="sjmr-fin" data-statement={kind} data-mode={mode}>
        <StatementHeading company={company} title={model.title} period={model.periodLabel} currencyLabel={model.currencyLabel} mode={mode} />
        <table>
          <thead>
            <tr>
              <th>Account code</th>
              <th>Particulars</th>
              <th className="num">Amount ({currency})</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => <StatementLineRow key={row.key} row={row} operating={kind === "pl"} closeView={data.reportBasis?.startsWith("Pre-close") ? "pre" : "post"} from={data.from} to={data.to} mode={mode} collapsed={Boolean(row.groupKey && collapsed[row.groupKey])} onToggle={() => {
              if (!row.groupKey) return;
              setCollapsed((current) => ({ ...current, [row.groupKey]: !current[row.groupKey] }));
            }} />)}
          </tbody>
        </table>
      </article>
    </div>
  );
}

export function StatementHeading({
  company,
  title,
  period,
  currencyLabel,
  mode,
}: {
  company: StatementCompanyInfo;
  title: string;
  period: string;
  currencyLabel: string;
  mode?: DetailMode;
}) {
  const lines = [company.address, company.phone, company.email, company.vat_trn ? `${taxIdLabel()} ${company.vat_trn}` : ""].map((line) => String(line || "").trim()).filter(Boolean);
  const logo = safeLogoUrl(company.logo_url);
  return (
    <>
      <header className="co">
        {logo ? <img src={logo} alt="" /> : null}
        <div>
          <p className="co-name">{company.company_name || ""}</p>
          {company.company_name_ar ? <p className="co-ar" lang="ar" dir="auto">{company.company_name_ar}</p> : null}
          {lines.map((line) => <p className="co-line" key={line}>{line}</p>)}
        </div>
      </header>
      <h1>{title}</h1>
      <p className="period">{period}</p>
      <p className="currency">{currencyLabel}</p>
      {mode ? <p className="mode">{mode === "summary" ? "Summary" : "Detailed"}</p> : null}
    </>
  );
}

function StatementLineRow({
  row,
  from,
  to,
  mode,
  collapsed,
  operating,
  closeView,
  onToggle,
}: {
  row: StatementRow;
  from: string;
  to: string;
  mode: DetailMode;
  collapsed: boolean;
  operating: boolean;
  closeView: "pre" | "post";
  onToggle: () => void;
}) {
  const bad = row.kind === "recon" && row.amount != null && Math.abs(row.amount) > 0.009;
  return (
    <tr className={`${row.kind}${row.loss ? " loss" : ""}${bad ? " bad" : ""}`} data-depth={row.depth}>
      <td className="code">{row.code}</td>
      <td className="name">
        {mode === "detailed" && row.kind === "group" ? (
          <button type="button" className="toggle no-print" aria-expanded={!collapsed} onClick={onToggle}>{collapsed ? "+" : "−"}</button>
        ) : null}
        {row.accountCode ? (
          <ReportDrill
            path={reportDrillPath({ tab: "ledger", code: row.accountCode, from, to }) + `&closeView=${closeView}` + (operating ? "&operating=true" : "")}
            windowKey={docWindowKey("ledger", row.accountCode)}
            title="Open account ledger"
            label={row.label}
          />
        ) : row.label}
        {row.hint ? <span className="hint">{row.hint}</span> : null}
      </td>
      <td className="num">{row.amount == null ? "" : <Money value={row.amount} role={row.kind === "account" || row.kind === "group" ? "detail" : "total"} />}</td>
    </tr>
  );
}

