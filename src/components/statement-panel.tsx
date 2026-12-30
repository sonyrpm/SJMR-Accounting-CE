import { LongRows } from "@/components/data-list";
import { ResizableListTable } from "@/components/list-column-resize";
import { taxIdLabel } from "@/lib/tax-id-label";
import { formatDate } from "@/lib/utils";
import { Money } from "@/components/money";
import { DocRefLink, pickDocLinkId, ReportDrill } from "@/components/doc-ref-link";
import { docWindowKey, reportDrillPath } from "@/lib/doc-ref";
import { money } from "@/lib/money";
import { useEffect, useState } from "react";
import { groupLedgerLines, subAccountTotals, type SubAccountRow } from "@/lib/ledger-sub-accounts";
import { resolveColumns, storedStatementChoice } from "@/lib/report-design";
import {
  clearStatementColumns,
  moveStatementColumn,
  STATEMENT_COLUMNS,
  STATEMENT_COLUMNS_EVENT,
  statementColumnLabel,
  statementColumnNumeric,
  toggleStatementColumn,
  normalizeStatementColumns,
  STATEMENT_COLUMNS_KEY,
  type StatementColumnId,
} from "@/lib/statement-columns";

export type StatementRow = {
  date: string;
  no: string;
  kind: string;
  debit: number;
  credit: number;
  balance: number;
  id?: string;
  source?: string;
  sourceId?: string;
  voucherId?: string;
  detail?: string;
  partyId?: string;
  partySide?: string;
  partyName?: string;
};

export function StatementPanel({
  title,
  party,
  opening,
  closing,
  lines,
  from,
  to,
  currency = "AED",
  movement,
  openingLabel = "Opening balance",
  rowOpening,
  pageNote,
  reportKey = "customer-statement",
  subAccounts,
}: {
  title: string;
  party: { code: string; name: string; phone?: string; trn?: string; address?: string };
  opening: number;
  closing: number;
  lines: StatementRow[];
  from: string;
  to: string;
  currency?: string;
  /** Period debit and credit when the table shows one page of a longer ledger. */
  movement?: { debit: number; credit: number };
  openingLabel?: string;
  /** First-row balance when a later page starts from the balance brought forward. The header keeps the period opening. */
  rowOpening?: number;
  pageNote?: string;
  /** Which report's own columns (Settings > Report design) apply when this PC has no choice of its own. */
  reportKey?: "customer-statement" | "supplier-statement" | "account-statement";
  /** Fix 752: customers / vendors behind a ledger account: a summary table above the lines, or the lines grouped under each party. */
  subAccounts?: { mode: "summary" | "grouped"; type: string; rows: SubAccountRow[]; unassigned: SubAccountRow | null };
}) {
  // This PC's own choice (Fix 141) wins; else the report's columns saved in Report design; else the standard ones.
  const [stored, setStored] = useState<StatementColumnId[] | null>(() => (typeof window === "undefined" ? null : storedStatementChoice(window.localStorage)));
  useEffect(() => {
    const read = () => setStored(storedStatementChoice(window.localStorage));
    window.addEventListener(STATEMENT_COLUMNS_EVENT, read);
    return () => window.removeEventListener(STATEMENT_COLUMNS_EVENT, read);
  }, []);
  const designed = resolveColumns(reportKey);
  const designedLabels = new Map(designed.map((c) => [c.id, c.label]));
  const columns: StatementColumnId[] = stored ?? (designed.map((c) => c.id) as StatementColumnId[]);
  const labelOf = (id: StatementColumnId) => designedLabels.get(id) ?? statementColumnLabel(id);
  const changeColumns = (next: StatementColumnId[]) => {
    try {
      window.localStorage.setItem(STATEMENT_COLUMNS_KEY, JSON.stringify(normalizeStatementColumns(next)));
    } catch {
      /* blocked storage: the choice lasts until the window closes */
    }
    setStored(storedStatementChoice(window.localStorage));
    window.dispatchEvent(new Event(STATEMENT_COLUMNS_EVENT));
  };
  // Opening and closing rows: the label goes in the first column that is not a number, the balance in the Balance column.
  const labelId = columns.find((id) => !statementColumnNumeric(id));
  const debit = movement ? movement.debit : money(lines.reduce((sum, line) => sum + line.debit, 0));
  const credit = movement ? movement.credit : money(lines.reduce((sum, line) => sum + line.credit, 0));
  const broughtForward = rowOpening ?? opening;
  const identity = [
    party.code ? `Code ${party.code}` : "",
    party.trn ? `${taxIdLabel()} ${party.trn}` : "",
    party.phone || "",
    party.address || "",
  ].filter(Boolean);
  const lineRow = (line: StatementRow, index: number, keyPrefix = "") => (
              <tr key={`${keyPrefix}${line.no}-${index}`} className={index % 2 ? "border-t border-border bg-black/[0.015]" : "border-t border-border"}>
                {columns.map((id) => {
                  if (id === "date") return <td key={id} className="px-3 py-2 whitespace-nowrap">{formatDate(line.date)}</td>;
                  if (id === "type") {
                    return (
                      <td key={id} className="px-3 py-2">
                        <div>{line.kind}</div>
                        {line.partyId && (line.partySide === "customer" || line.partySide === "supplier") ? (
                          <ReportDrill
                            path={reportDrillPath({
                              tab: line.partySide === "supplier" ? "supp" : "cust",
                              customer: line.partySide === "customer" ? line.partyId : undefined,
                              supplier: line.partySide === "supplier" ? line.partyId : undefined,
                              from,
                              to,
                            })}
                            windowKey={docWindowKey(line.partySide, line.partyId)}
                            title={line.partySide === "supplier" ? "Open supplier statement" : "Open customer statement"}
                            label={line.partyName || line.partySide}
                            className="text-xs"
                          />
                        ) : null}
                      </td>
                    );
                  }
                  if (id === "narration") return <td key={id} className="px-3 py-2 text-muted">{line.detail || ""}</td>;
                  if (id === "no") {
                    return (
                      <td key={id} className="px-3 py-2">
                        <DocRefLink
                          kind={line.source || line.kind}
                          id={pickDocLinkId({ kind: line.source || line.kind, no: line.no, id: line.id, sourceId: line.sourceId, voucherId: line.voucherId })}
                          no={line.no}
                        />
                      </td>
                    );
                  }
                  if (id === "debit") return <td key={id} className="px-3 py-2 text-right">{line.debit ? <Money value={line.debit} currency={currency} role="detail" /> : ""}</td>;
                  if (id === "credit") return <td key={id} className="px-3 py-2 text-right">{line.credit ? <Money value={line.credit} currency={currency} role="detail" /> : ""}</td>;
                  return <td key={id} className="px-3 py-2 text-right"><Money value={line.balance} currency={currency} role="detail" /></td>;
                })}
              </tr>
  );
  return (
    <section className="sjmr-stmt overflow-hidden rounded-xl border border-border bg-surface">
      <div className="border-b border-border px-4 py-3">
        <h2 className="text-[15px] font-semibold text-fg">{title}</h2>
        <p className="mt-1 text-sm text-fg">{party.name}</p>
        <p className="mt-1 text-[13px] leading-5 text-muted">
          {identity.join(" · ")}
          {identity.length ? " · " : ""}
          {formatDate(from)} – {formatDate(to)} · {currency}
        </p>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-1 border-b border-border px-4 py-2 text-[13px]">
        <span>Opening <b className="font-semibold"><Money value={opening} currency={currency} role="total" /></b></span>
        <span>Debit <b className="font-semibold"><Money value={debit} currency={currency} role="total" /></b></span>
        <span>Credit <b className="font-semibold"><Money value={credit} currency={currency} role="total" /></b></span>
        <span>Closing <b className="font-semibold"><Money value={closing} currency={currency} role="total" /></b></span>
      </div>
      {pageNote ? <p className="no-print border-b border-border px-4 py-2 text-[13px] text-muted">{pageNote}</p> : null}
      <details className="border-b border-border px-4 py-2 text-[13px]">
        <summary className="cursor-pointer select-none text-muted">Columns</summary>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {STATEMENT_COLUMNS.map((col) => {
            const on = columns.includes(col.id);
            const at = columns.indexOf(col.id);
            return (
              <span key={col.id} className="inline-flex items-center gap-1">
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={on} disabled={on && columns.length === 1} onChange={() => changeColumns(toggleStatementColumn(columns, col.id))} />
                  {col.label}
                </label>
                {on ? (
                  <>
                    <button type="button" className="rounded px-1 text-muted hover:bg-black/5 disabled:opacity-30" disabled={at === 0} aria-label={`Move ${col.label} left`} onClick={() => changeColumns(moveStatementColumn(columns, col.id, -1))}>◀</button>
                    <button type="button" className="rounded px-1 text-muted hover:bg-black/5 disabled:opacity-30" disabled={at === columns.length - 1} aria-label={`Move ${col.label} right`} onClick={() => changeColumns(moveStatementColumn(columns, col.id, 1))}>▶</button>
                  </>
                ) : null}
              </span>
            );
          })}
          <button type="button" className="text-primary" onClick={() => { clearStatementColumns(window.localStorage); setStored(null); window.dispatchEvent(new Event(STATEMENT_COLUMNS_EVENT)); }}>Standard columns</button>
        </div>
        <p className="mt-1 text-xs text-muted">Kept on this PC. Print, PDF and Excel use the same columns.</p>
      </details>
      {subAccounts?.mode === "summary" ? <SubAccountSummary sub={subAccounts} currency={currency} from={from} to={to} /> : null}
      <div className="max-h-[70vh] overflow-auto">
        <ResizableListTable listId="account-statement" className="w-full min-w-[720px] text-[13px] leading-5">
          <thead className="sticky top-0 bg-[#f4f6f8] text-left text-muted">
            <tr>
              {columns.map((id) => (
                <th key={id} className={statementColumnNumeric(id) ? "px-3 py-2 text-right font-medium" : "px-3 py-2 font-medium"}>{labelOf(id)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-border">
              {columns.map((id) => (
                <td key={id} className={statementColumnNumeric(id) ? "px-3 py-2 text-right tabular-nums" : "px-3 py-2"}>
                  {id === "balance" ? <Money value={broughtForward} currency={currency} role="total" /> : id === labelId ? openingLabel : ""}
                </td>
              ))}
            </tr>
            {subAccounts?.mode === "grouped"
              ? groupLedgerLines(subAccounts.type, lines, { rows: subAccounts.rows, unassigned: subAccounts.unassigned }).map((group) => (
                  <GroupRows key={group.row.key} group={group} columns={columns} labelId={labelId} from={from} to={to} currency={currency} lineRow={lineRow} />
                ))
              : <LongRows rows={lines} colSpan={columns.length}>{(line, index) => lineRow(line, index)}</LongRows>}
          </tbody>
          <tfoot>
            <tr className="border-t border-[#8b97a3]">
              {columns.map((id) => (
                <td key={id} className={statementColumnNumeric(id) ? "px-3 py-3 text-right font-semibold tabular-nums" : "px-3 py-3 font-semibold"}>
                  {id === "balance" ? <Money value={closing} currency={currency} role="total" /> : id === labelId ? "Closing balance" : ""}
                </td>
              ))}
            </tr>
          </tfoot>
        </ResizableListTable>
      </div>
    </section>
  );
}

function SubAccountSummary({ sub, currency, from, to }: { sub: { rows: SubAccountRow[]; unassigned: SubAccountRow | null }; currency: string; from: string; to: string }) {
  const all = sub.unassigned ? [...sub.rows, sub.unassigned] : sub.rows;
  const total = subAccountTotals(sub.rows, sub.unassigned);
  return (
    <div className="border-b border-border" data-sub-accounts="summary">
      <div className="px-4 pt-3 text-[13px] font-semibold text-fg">Sub-accounts</div>
      <p className="px-4 pb-2 text-[12px] text-muted">The customers / vendors behind this account. Opening, debit, credit and closing add up to the account.</p>
      <div className="max-h-[40vh] overflow-auto">
        <table className="w-full min-w-[640px] text-[13px] leading-5">
          <thead className="sticky top-0 bg-[#f4f6f8] text-left text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Name</th>
              <th className="px-3 py-2 text-right font-medium">Opening</th>
              <th className="px-3 py-2 text-right font-medium">Debit</th>
              <th className="px-3 py-2 text-right font-medium">Credit</th>
              <th className="px-3 py-2 text-right font-medium">Closing</th>
            </tr>
          </thead>
          <tbody>
            {all.length === 0 ? <tr><td colSpan={5} className="px-3 py-3 text-muted">No customer or vendor has entries on this account.</td></tr> : null}
            <LongRows rows={all} colSpan={5}>{(row, index) => (
              <tr key={row.key} className={index % 2 ? "border-t border-border bg-black/[0.015]" : "border-t border-border"}>
                <td className="px-3 py-2"><SubAccountName row={row} from={from} to={to} /></td>
                <td className="px-3 py-2 text-right"><Money value={row.opening} currency={currency} role="detail" /></td>
                <td className="px-3 py-2 text-right">{row.debit ? <Money value={row.debit} currency={currency} role="detail" /> : ""}</td>
                <td className="px-3 py-2 text-right">{row.credit ? <Money value={row.credit} currency={currency} role="detail" /> : ""}</td>
                <td className="px-3 py-2 text-right"><Money value={row.closing} currency={currency} role="detail" /></td>
              </tr>
            )}</LongRows>
          </tbody>
          <tfoot>
            <tr className="border-t border-[#8b97a3] font-semibold">
              <td className="px-3 py-2">Total</td>
              <td className="px-3 py-2 text-right"><Money value={total.opening} currency={currency} role="total" /></td>
              <td className="px-3 py-2 text-right"><Money value={total.debit} currency={currency} role="total" /></td>
              <td className="px-3 py-2 text-right"><Money value={total.credit} currency={currency} role="total" /></td>
              <td className="px-3 py-2 text-right"><Money value={total.closing} currency={currency} role="total" /></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function SubAccountName({ row, from, to }: { row: SubAccountRow; from: string; to: string }) {
  if (!row.partyId || (row.side !== "customer" && row.side !== "supplier")) return <span className="text-muted">{row.name}</span>;
  return (
    <ReportDrill
      path={reportDrillPath({
        tab: row.side === "supplier" ? "supp" : "cust",
        customer: row.side === "customer" ? row.partyId : undefined,
        supplier: row.side === "supplier" ? row.partyId : undefined,
        from,
        to,
      })}
      windowKey={docWindowKey(row.side, row.partyId)}
      title={row.side === "supplier" ? "Open supplier statement" : "Open customer statement"}
      label={row.name}
      className="text-[13px]"
    />
  );
}

function GroupRows({
  group, columns, labelId, from, to, currency, lineRow,
}: {
  group: { row: SubAccountRow; lines: StatementRow[] };
  columns: StatementColumnId[];
  labelId: StatementColumnId | undefined;
  from: string;
  to: string;
  currency: string;
  lineRow: (line: StatementRow, index: number, keyPrefix?: string) => React.ReactNode;
}) {
  const cell = (id: StatementColumnId, text: React.ReactNode, strong = false) => (
    <td key={id} className={`${statementColumnNumeric(id) ? "px-3 py-2 text-right tabular-nums" : "px-3 py-2"}${strong ? " font-semibold" : ""}`}>{text}</td>
  );
  return (
    <>
      <tr className="border-t border-border bg-[#f4f6f8]" data-sub-group={group.row.key}>
        <td colSpan={columns.length} className="px-3 py-2 font-semibold"><SubAccountName row={group.row} from={from} to={to} /></td>
      </tr>
      <tr className="border-t border-border text-muted">
        {columns.map((id) => cell(id, id === "balance" ? <Money value={group.row.opening} currency={currency} role="detail" /> : id === labelId ? `Opening — ${group.row.name}` : ""))}
      </tr>
      {group.lines.map((line, index) => lineRow(line, index, `${group.row.key}-`))}
      <tr className="border-t border-[#8b97a3]">
        {columns.map((id) => cell(
          id,
          id === "debit" ? (group.row.debit ? <Money value={group.row.debit} currency={currency} role="total" /> : "")
            : id === "credit" ? (group.row.credit ? <Money value={group.row.credit} currency={currency} role="total" /> : "")
            : id === "balance" ? <Money value={group.row.closing} currency={currency} role="total" />
            : id === labelId ? `Total — ${group.row.name}` : "",
          true,
        ))}
      </tr>
    </>
  );
}
