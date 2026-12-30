import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import { requireModule, ensureStaff } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import {
  yearOverview,
  prepareYear,
  closeYear,
  reopenYear,
  lockYearWriter,
  type CloseInput,
} from "@/lib/year-end-engine";
import { isoDay, fiscalPeriod, type FiscalConfig } from "@/lib/year-end";
import type { BooksFile } from "@/lib/local-backup";
import { nid } from "@/lib/ids";
function backup(file: BooksFile): Promise<string> {
  const host = (
    globalThis as typeof globalThis & {
      __sjmrFnHost?: () => {
        yearEndBackup?: (file: BooksFile) => Promise<string>;
      };
    }
  ).__sjmrFnHost?.();
  if (!host?.yearEndBackup)
    throw new Error(
      "Closing requires the main PC books service with server actions enabled. Preparation and reports remain available.",
    );
  return host.yearEndBackup(file);
}
export const overview = createServerFn({
  method: "GET",
  name: "year-end.overview",
})
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "yearEnd", "view");
    return yearOverview(sql);
  });
export const prepare = createServerFn({
  method: "GET",
  name: "year-end.prepare",
})
  .middleware([authMiddleware])
  .validator((d: { start: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "yearEnd", "view");
    return withTx(sql, () => prepareYear(sql, data.start));
  });
export const configure = createServerFn({
  method: "POST",
  name: "year-end.configure",
})
  .middleware([authMiddleware])
  .validator((d: FiscalConfig) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (!staff.is_active || !["ADMIN", "SUPERADMIN"].includes(staff.role))
      throw new Error("Only an administrator can configure closing.");
    await requireModule(sql, context.userId, "yearEnd", "edit");
    if (
      !Number.isInteger(data.start_month) ||
      data.start_month < 1 ||
      data.start_month > 12 ||
      !Number.isInteger(data.start_day) ||
      data.start_day < 1 ||
      data.start_day > 31
    )
      throw new Error("Invalid financial calendar.");
    if (data.confirmed) {
      isoDay(data.first_date);
      fiscalPeriod(data.first_date!, data);
      fiscalPeriod("2027-12-31", { ...data, first_date: "2000-01-01" });
      fiscalPeriod("2028-12-31", { ...data, first_date: "2000-01-01" });
    }
    if (
      data.confirmed &&
      !(
        await sql.query(
          "select code from accounts where code=$1 and type='EQUITY' and is_active=true",
          [data.equity_code],
        )
      ).length
    )
      throw new Error("Choose an existing active equity account.");
    return withTx(sql, async () => {
      await lockYearWriter(sql);
      await sql.query(
        "update year_end_config set enabled=$1,start_month=$2,start_day=$3,first_date=$4,equity_code=$5,confirmed=$6 where id='company'",
        [
          data.enabled,
          data.start_month,
          data.start_day,
          data.first_date || null,
          data.equity_code,
          data.confirmed,
        ],
      );
      return { ok: true };
    });
  });
export const close = createServerFn({ method: "POST", name: "year-end.close" })
  .middleware([authMiddleware])
  .validator((d: CloseInput & { pin: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "yearEnd", "add");
    await requireHiSec(sql, context.userId, data.pin);
    return closeYear(sql, context.userId, data, backup);
  });
export const reopen = createServerFn({
  method: "POST",
  name: "year-end.reopen",
})
  .middleware([authMiddleware])
  .validator(
    (d: { start: string; requestKey: string; reason: string; pin: string }) =>
      d,
  )
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "yearEnd", "edit");
    await requireHiSec(sql, context.userId, data.pin);
    return reopenYear(sql, context.userId, data, backup);
  });
export const reconcileLegacy = createServerFn({
  method: "POST",
  name: "year-end.reconcileLegacy",
})
  .middleware([authMiddleware])
  .validator(
    (d: {
      journalId: string;
      treatment: "CLOSING" | "ORDINARY";
      reason: string;
      pin: string;
    }) => d,
  )
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "yearEnd", "edit");
    await requireHiSec(sql, context.userId, data.pin);
    if (
      !["CLOSING", "ORDINARY"].includes(data.treatment) ||
      !data.reason.trim()
    )
      throw new Error("Choose treatment and enter the accountant’s reason.");
    return withTx(sql, async () => {
      await lockYearWriter(sql);
      const v = await sql.query<{ voucher_date: string; source_type: string }>(
        "select voucher_date,source_type from vouchers where id=$1",
        [data.journalId],
      );
      if (
        !v[0] ||
        ["YEAR_END_CLOSE", "YEAR_END_REOPEN"].includes(v[0].source_type)
      )
        throw new Error("Choose an existing ordinary journal.");
      if (
        (
          await sql.query(
            "select id from year_end_periods where status='CLOSED' and $1::date between start_date and end_date",
            [v[0].voucher_date],
          )
        ).length
      )
        throw new Error(
          "Reopen this year before changing historical closing treatment.",
        );
      await sql.query(
        "insert into year_end_legacy(id,journal_id,treatment,reason,actor) values($1,$2,$3,$4,$5)",
        [nid(), data.journalId, data.treatment, data.reason, context.userId],
      );
      await sql.query(
        "update year_end_guard set revision=revision+1 where id='company'",
      );
      return { ok: true };
    });
  });
