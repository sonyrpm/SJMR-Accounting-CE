/** Same closing test as the account ledger. A line is counted once even if legacy rows repeat. */
export const FINANCIAL_CLOSING_SQL =
  "(coalesce(v.source_type,'') in ('YEAR_END_CLOSE','YEAR_END_REOPEN') or exists (select 1 from year_end_legacy y where y.journal_id = v.id and y.treatment = 'CLOSING'))";

/** One grouped read: as-of, period, operating, opening and prior-year sums. $1 to, $2 from, $3 pre-close, $4 year start, $5 prior before. */
export function financialSummarySql(liveSql: string): string {
  const closing = FINANCIAL_CLOSING_SQL;
  const period = "v.voucher_date >= $2 and v.voucher_date <= $1";
  return `select l.account_code as code,
      coalesce(max(nullif(l.account_name, '')), '') as line_name,
      coalesce(sum(l.debit), 0)::float as asof_debit,
      coalesce(sum(l.credit), 0)::float as asof_credit,
      coalesce(sum(l.debit) filter (where ${period}), 0)::float as period_debit,
      coalesce(sum(l.credit) filter (where ${period}), 0)::float as period_credit,
      coalesce(sum(l.debit) filter (where ${period} and not ${closing}), 0)::float as op_debit,
      coalesce(sum(l.credit) filter (where ${period} and not ${closing}), 0)::float as op_credit,
      coalesce(sum(l.debit) filter (where v.voucher_date < $2), 0)::float as open_debit,
      coalesce(sum(l.credit) filter (where v.voucher_date < $2), 0)::float as open_credit,
      coalesce(sum(l.debit) filter (where v.voucher_date < $5), 0)::float as prior_debit,
      coalesce(sum(l.credit) filter (where v.voucher_date < $5), 0)::float as prior_credit
    from voucher_lines l
    join vouchers v on v.id = l.voucher_id
    where ${liveSql} and v.voucher_date <= $1
      and not ($3::boolean and ${closing} and v.voucher_date >= $4)
    group by l.account_code`;
}

/** Inventory lines up to the date, plus every line of a period voucher that touches inventory. */
export function financialStockDetailSql(liveSql: string): string {
  const closing = FINANCIAL_CLOSING_SQL;
  return `select v.id as journal_id, v.voucher_date::text as voucher_date, coalesce(v.source_type, '') as source_type,
      l.account_code, coalesce(l.account_name, '') as account_name, l.debit::float as debit, l.credit::float as credit
    from voucher_lines l
    join vouchers v on v.id = l.voucher_id
    where ${liveSql} and v.voucher_date <= $1
      and not ($3::boolean and ${closing} and v.voucher_date >= $4)
      and (
        l.account_code = any($5::text[])
        or (
          v.voucher_date >= $2
          and v.id in (select s.voucher_id from voucher_lines s where s.account_code = any($5::text[]))
        )
      )`;
}
