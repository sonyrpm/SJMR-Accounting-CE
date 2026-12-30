import { taxIdLabel } from "@/lib/tax-id-label";
import type { Setting } from "@/lib/types";
import { formatCurrency, formatDate } from "@/lib/utils";

export type JournalPrintLine = {
  code: string;
  name: string;
  partyName: string;
  narration: string;
  debit: number;
  credit: number;
};

export type JournalPrintDoc = {
  jvNo: string;
  date: string;
  refNo: string;
  narration: string;
  createdBy: string;
  createdAt: string;
  currency: string;
  debit: number;
  credit: number;
  lines: JournalPrintLine[];
};

export type JournalPrintPage = {
  lines: JournalPrintLine[];
  isLast: boolean;
  showFullHeader: boolean;
};

const PAGE_INNER_MM = 278;
const THEAD_MM = 9;
const FIRST_HEAD_MM = 58;
const CONT_HEAD_MM = 16;
const LAST_FOOT_MM = 34;
const CONT_FOOT_MM = 8;
const ROW_MM = 7.2;
const ROW_LINE_MM = 4.4;

function jvRowMm(line: JournalPrintLine) {
  const nar = String(line.narration || "");
  const part = [line.name, line.partyName].filter(Boolean).join(" ");
  const extra = Math.max(0, Math.ceil(Math.max(nar.length, part.length) / 36) - 1);
  return ROW_MM + extra * ROW_LINE_MM;
}

function budgetMm(showFullHeader: boolean, isLast: boolean, headExtra = 0) {
  const head = (showFullHeader ? FIRST_HEAD_MM : CONT_HEAD_MM) + (showFullHeader ? headExtra : 0);
  const foot = isLast ? LAST_FOOT_MM : CONT_FOOT_MM;
  return Math.max(ROW_MM, PAGE_INNER_MM - head - THEAD_MM - foot);
}

function takeLines(lines: JournalPrintLine[], budget: number) {
  let used = 0;
  let take = 0;
  for (const line of lines) {
    const h = jvRowMm(line);
    if (take && used + h > budget) break;
    take += 1;
    used += h;
  }
  return Math.max(lines.length ? 1 : 0, take);
}

/** Split journal lines across A4 pages. Table header is rendered on every page. */
export function planJournalPages(doc: JournalPrintDoc): JournalPrintPage[] {
  const list = Array.isArray(doc.lines) ? doc.lines.slice() : [];
  const headExtra = Math.max(0, Math.ceil(String(doc.narration || "").length / 90) - 1) * 5;
  if (!list.length) return [{ lines: [], isLast: true, showFullHeader: true }];
  const pages: JournalPrintPage[] = [];
  let remaining = list;
  let pageIndex = 0;
  let guard = 0;
  while (remaining.length && guard < 80) {
    guard += 1;
    const showFullHeader = pageIndex === 0;
    const lastBudget = budgetMm(showFullHeader, true, headExtra);
    const remH = remaining.reduce((n, line) => n + jvRowMm(line), 0);
    if (remH <= lastBudget) {
      pages.push({ lines: remaining, isLast: true, showFullHeader });
      remaining = [];
      break;
    }
    const contBudget = budgetMm(showFullHeader, false, headExtra);
    let take = takeLines(remaining, contBudget);
    if (take >= remaining.length) take = remaining.length - 1;
    if (take < 1) take = 1;
    pages.push({ lines: remaining.slice(0, take), isLast: false, showFullHeader });
    remaining = remaining.slice(take);
    pageIndex += 1;
  }
  if (remaining.length) pages.push({ lines: remaining, isLast: true, showFullHeader: pages.length === 0 });
  return pages.length ? pages : [{ lines: list, isLast: true, showFullHeader: true }];
}

function TableHead() {
  return (
    <thead>
      <tr>
        <th className="jv-acc">Acc-ID</th>
        <th className="jv-part">Particulars</th>
        <th className="jv-nar">Line Naration</th>
        <th className="jv-dr">Debit</th>
        <th className="jv-cr">Credit</th>
      </tr>
    </thead>
  );
}

function LineRow({ line }: { line: JournalPrintLine }) {
  return (
    <tr>
      <td className="jv-acc">{line.code}</td>
      <td className="jv-part">
        {line.name}
        {line.partyName ? (
          <>
            <br />
            {line.partyName}
          </>
        ) : null}
      </td>
      <td className="jv-nar">{line.narration || ""}</td>
      <td className="jv-dr">{line.debit ? formatCurrency(line.debit) : ""}</td>
      <td className="jv-cr">{line.credit ? formatCurrency(line.credit) : ""}</td>
    </tr>
  );
}

export function JournalPrintSheet({ settings, doc }: { settings: Setting; doc: JournalPrintDoc }) {
  const balanced = Math.abs(Number(doc.debit) - Number(doc.credit)) < 0.05;
  if (!balanced) {
    return (
      <article className="invoice-a4 invoice-page jv-print mx-auto bg-white text-[#0c1f2e]" data-print-ready="0">
        <div className="text-sm">This journal is not balanced (Debit ≠ Credit) and cannot be printed.</div>
      </article>
    );
  }
  const pages = planJournalPages(doc);
  const pageCount = pages.length;
  return (
    <>
      {pages.map((page, pageIndex) => (
        <article
          key={`jv-${pageIndex}`}
          className="invoice-a4 invoice-page jv-print mx-auto bg-white text-[#0c1f2e]"
          data-print-ready="1"
          data-page={`${pageIndex + 1}-${pageCount}`}
          data-page-count={pageCount}
        >
          {page.showFullHeader ? (
            <>
              <div className="jv-letterhead">
                <div className="text-xl font-bold">{settings.company_name || "Company"}</div>
                {settings.company_name_ar ? <div className="text-sm">{settings.company_name_ar}</div> : null}
                <div className="mt-1 text-xs text-[#4b5c6b]">
                  {[settings.address, settings.phone, settings.email, settings.vat_trn ? `${taxIdLabel()} ${settings.vat_trn}` : ""]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </div>
              <div className="mt-3 flex items-end justify-between">
                <h1 className="text-lg font-bold tracking-wide">MANUAL JOURNAL VOUCHER</h1>
                <div className="text-right text-sm">
                  <div>
                    <span className="text-[#4b5c6b]">JV No. </span>
                    <span className="font-mono font-semibold">{doc.jvNo}</span>
                  </div>
                  <div>
                    <span className="text-[#4b5c6b]">Date </span>
                    {formatDate(doc.date)}
                  </div>
                </div>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-sm">
                <div>
                  <span className="text-[#4b5c6b]">Reference </span>
                  {doc.refNo || "—"}
                </div>
                <div>
                  <span className="text-[#4b5c6b]">Currency </span>
                  {doc.currency || settings.currency || "AED"}
                </div>
                <div className="col-span-2">
                  <span className="text-[#4b5c6b]">Narration </span>
                  {doc.narration || "—"}
                </div>
              </div>
            </>
          ) : (
            <div className="jv-cont-head flex items-end justify-between text-sm">
              <div>
                <span className="font-semibold">MANUAL JOURNAL VOUCHER</span>
                <span className="ml-2 font-mono">{doc.jvNo}</span>
                <span className="ml-2 text-[#4b5c6b]">continued</span>
              </div>
              <div className="text-[#4b5c6b]">
                {formatDate(doc.date)} · Page {pageIndex + 1} of {pageCount}
              </div>
            </div>
          )}
          <table className="jv-print-table">
            <colgroup>
              <col className="jv-acc" />
              <col className="jv-part" />
              <col className="jv-nar" />
              <col className="jv-dr" />
              <col className="jv-cr" />
            </colgroup>
            <TableHead />
            <tbody>
              {page.lines.map((line, i) => (
                <LineRow key={`${line.code}-${pageIndex}-${i}`} line={line} />
              ))}
            </tbody>
            {page.isLast ? (
              <tfoot>
                <tr className="jv-total">
                  <td colSpan={3}>Total Debit = Total Credit</td>
                  <td className="jv-dr">{formatCurrency(doc.debit)}</td>
                  <td className="jv-cr">{formatCurrency(doc.credit)}</td>
                </tr>
              </tfoot>
            ) : (
              <tfoot>
                <tr className="jv-continued">
                  <td colSpan={5}>Continued on next page</td>
                </tr>
              </tfoot>
            )}
          </table>
          {page.isLast ? (
            <div className="jv-sign mt-6 grid grid-cols-2 gap-8 text-xs text-[#4b5c6b]">
              <div>
                Prepared by
                <div className="mt-6 border-t border-[#c5ced6] pt-1">{doc.createdBy || "—"}</div>
              </div>
              <div className="text-right">
                {doc.createdAt ? `Posted ${formatDate(doc.createdAt.slice(0, 10))}` : ""}
              </div>
            </div>
          ) : null}
        </article>
      ))}
    </>
  );
}
