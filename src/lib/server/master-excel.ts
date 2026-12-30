import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { ensureStaff } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import { exportAllowedForAdmin, type ExportScreen } from "@/lib/module-flags";
import { getSettings } from "./helpers";
import { balanceSide } from "@/lib/chart-setup";
import { ensureLiveVoucherColumns, LIVE_VOUCHER_SQL } from "@/lib/journal";

const SCREENS = new Set<ExportScreen>(["customers", "vendors", "employees", "accounts", "inventory"]);

function sheetRows(headers: string[], rows: unknown[][]) {
  return [headers, ...rows];
}

export const exportMasterExcel = createServerFn({ method: "POST", name: "master-excel.exportMasterExcel" })
  .middleware([authMiddleware])
  .validator((d: { screen: ExportScreen; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const screen = data.screen;
    if (!SCREENS.has(screen)) throw new Error("Unknown export");
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (!staff.is_active) throw new Error("This account is disabled");
    if (staff.role === "SUPERADMIN") {
      /* Developer export does not ask for the Hi-Sec PIN. */
    } else if (staff.role === "ADMIN") {
      const settings = await getSettings(sql);
      if (!exportAllowedForAdmin(settings.export_admin_flags, screen)) {
        throw new Error("Export to Excel is not enabled for Admin on this screen");
      }
      await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    } else {
      throw new Error("Export to Excel is available to the administrator");
    }

    let headers: string[];
    let body: unknown[][];
    let filename: string;
    if (screen === "customers") {
      const rows = await sql.query<Record<string, unknown>>(
        `select customer_code, name, phone1, email, trn, address, balance, is_active
           from customers order by customer_code`,
      );
      headers = ["Code", "Name", "Phone", "Email", "TRN", "Address", "Balance", "Active"];
      body = rows.map((r) => [asStr(r.customer_code), asStr(r.name), asStr(r.phone1), asStr(r.email), asStr(r.trn), asStr(r.address), asNum(r.balance), r.is_active ? "Yes" : "No"]);
      filename = "customers.xlsx";
    } else if (screen === "vendors") {
      const rows = await sql.query<Record<string, unknown>>(
        `select supplier_code, name, phone, mobile, email, trn, address, city, balance, is_active
           from suppliers order by supplier_code`,
      );
      headers = ["Code", "Name", "Phone", "Mobile", "Email", "TRN", "Address", "City", "Balance", "Active"];
      body = rows.map((r) => [asStr(r.supplier_code), asStr(r.name), asStr(r.phone), asStr(r.mobile), asStr(r.email), asStr(r.trn), asStr(r.address), asStr(r.city), asNum(r.balance), r.is_active ? "Yes" : "No"]);
      filename = "suppliers.xlsx";
    } else if (screen === "employees") {
      const rows = await sql.query<Record<string, unknown>>(
        `select employee_code, name, designation, basic_salary, other_allowances, status, join_date
           from employees order by employee_code`,
      );
      headers = ["Code", "Name", "Designation", "Basic", "Allowances", "Status", "Join date"];
      body = rows.map((r) => [asStr(r.employee_code), asStr(r.name), asStr(r.designation), asNum(r.basic_salary), asNum(r.other_allowances), asStr(r.status), asStr(r.join_date).slice(0, 10)]);
      filename = "employees.xlsx";
    } else if (screen === "accounts") {
      await ensureLiveVoucherColumns(sql);
      const rows = await sql.query<Record<string, unknown>>(
        `select a.code, a.name, a.type, a.is_active,
                coalesce(sum(vl.debit), 0) as debit, coalesce(sum(vl.credit), 0) as credit
         from accounts a
         left join (
           select l.account_code, l.debit, l.credit
           from voucher_lines l
           join vouchers v on v.id = l.voucher_id
           where ${LIVE_VOUCHER_SQL}
         ) vl on vl.account_code = a.code
         group by a.id
         order by a.code`,
      );
      headers = ["Code", "Name", "Type", "Balance", "Balance Side", "Active"];
      body = rows.map((r) => {
        const type = asStr(r.type);
        const debit = asNum(r.debit);
        const credit = asNum(r.credit);
        const signed = type === "ASSET" || type === "EXPENSE" ? debit - credit : credit - debit;
        const side = balanceSide(type, signed);
        return [asStr(r.code), asStr(r.name), type, side.amount, side.side, r.is_active === false ? "No" : "Yes"];
      });
      filename = "chart-of-accounts.xlsx";
    } else {
      const rows = await sql.query<Record<string, unknown>>(
        `select code, name, unit, unit_price, cost_price, stock_qty, is_service, is_active
           from items order by code, name`,
      );
      headers = ["Code", "Name", "Unit", "Sales price", "Cost", "Stock", "Service", "Active"];
      body = rows.map((r) => [asStr(r.code), asStr(r.name), asStr(r.unit), asNum(r.unit_price), asNum(r.cost_price), asNum(r.stock_qty), r.is_service ? "Yes" : "No", r.is_active === false ? "No" : "Yes"]);
      filename = "inventory.xlsx";
    }

    const ExcelJS = (await import("exceljs")).default;
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("List");
    for (const row of sheetRows(headers, body)) sheet.addRow(row);
    sheet.getRow(1).font = { bold: true };
    if (screen === "accounts") {
      sheet.getColumn(1).numFmt = "@";
      sheet.getColumn(4).numFmt = "#,##0.00";
    }
    const buf = await book.xlsx.writeBuffer();
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf as ArrayBuffer);
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return { filename, base64: btoa(binary) };
  });
