import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asNum, asStr, withTx } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { money, moneyHalfUnit } from "@/lib/money";
import { postJournalEntry } from "@/lib/journal";
import { INVOICE_RECEIPT, requireInvoiceReceipt, requireModule, writeAudit } from "@/lib/staff";
import { ensurePosBarcode } from "@/lib/pos-schema";
import { parsePosPrefs, posSettlement, type PosPetty, type PosPrefs } from "@/lib/pos";
import { saveAccount } from "@/lib/server/ledger";
import { saveInvoice, saveReceipt } from "@/lib/server/sales";
import { PAID_WITH_INVOICE } from "@/lib/server/credit-limit";
import { applyLineTaxes, resolveDocumentVat } from "@/lib/server/tax-rates";
import { taxFreeCustomer } from "@/lib/server/tax-free";
import { NO_EXEMPT_RATE } from "@/lib/tax-free";
import { taxCodeOf } from "@/lib/tax-code";
import { insideSave } from "@/lib/save-queue";
import { saleTaxOpts } from "@/lib/gst-context";
import { allocateJvNo, getSettings, isUniqueViolation, lineRows, withDocSave } from "@/lib/server/helpers";
import type { Sql } from "@/lib/db";
import { ensureItemUnitSchema } from "@/lib/item-catalog-seed";
import { defaultUnitFor, masterPriceForUnit } from "@/lib/item-units";

const WALKIN_ID = "cust-walkin";

function isWalkIn(id: string, name: string) {
  return id === WALKIN_ID || name.trim().toLowerCase() === "cash customer";
}

async function loadPrefs(sql: Sql): Promise<PosPrefs> {
  const rows = await sql.query<{ pos_prefs: string }>("select pos_prefs from settings where id = 'company'").catch(() => []);
  return parsePosPrefs(rows[0]?.pos_prefs);
}

async function storePrefs(sql: Sql, prefs: PosPrefs) {
  await sql.query("update settings set pos_prefs = $1 where id = 'company'", [JSON.stringify(prefs)]);
}

async function readPosRequest(sql: Sql, requestKey: string) {
  const rows = await sql.query<Record<string, unknown>>(
    "select * from pos_sale_requests where request_key = $1",
    [requestKey],
  ).catch(() => []);
  const row = rows[0];
  if (!row) return null;
  const inv = await sql.query<{ total_amount: number }>("select total_amount from invoices where id = $1", [asStr(row.invoice_id)]);
  return {
    invoiceId: asStr(row.invoice_id),
    invoiceNo: asStr(row.invoice_no),
    receiptId: row.receipt_id ? asStr(row.receipt_id) : "",
    receiptNo: row.receipt_no ? asStr(row.receipt_no) : "",
    total: money(inv[0]?.total_amount),
    receipt: money(row.applied),
    change: money(row.change_amount),
    replayed: true,
  };
}

async function ensureWalkIn(sql: Sql): Promise<string> {
  const named = await sql.query<{ id: string }>(
    "select id from customers where lower(name) = 'cash customer' order by created_at limit 1",
  );
  if (named[0]) return named[0].id;
  const byId = await sql.query<{ id: string }>("select id from customers where id = $1", [WALKIN_ID]);
  if (byId[0]) return byId[0].id;
  const used = await sql.query<{ id: string }>("select id from customers where lower(customer_code) = 'walkin' limit 1");
  const code = used[0] ? "WALK-IN" : "WALKIN";
  try {
    await sql.query(
      `insert into customers (id, customer_code, name, notes, is_active) values ($1,$2,'Cash Customer',$3,true)`,
      [WALKIN_ID, code, "Walk-in counter customer"],
    );
  } catch {
    const again = await sql.query<{ id: string }>(
      "select id from customers where id = $1 or lower(name) = 'cash customer' limit 1",
      [WALKIN_ID],
    );
    if (again[0]) return again[0].id;
    throw new Error("Could not open the Cash Customer");
  }
  return WALKIN_ID;
}

async function assertOpenAccount(sql: Sql, code: string, label: string) {
  const rows = await sql.query<{ code: string; is_active: boolean | null; type: string; name: string }>(
    "select code, is_active, type, name from accounts where lower(code) = lower($1) limit 1",
    [code],
  );
  if (!rows[0]) throw new Error(`${label} was not found`);
  if (rows[0].is_active === false) throw new Error(`${label} is inactive`);
  return { code: asStr(rows[0].code), type: asStr(rows[0].type), name: asStr(rows[0].name) };
}

export const getPosDesk = createServerFn({ method: "GET", name: "pos.getPosDesk" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "pos", "view");
    await ensurePosBarcode(sql);
    const settings = await getSettings(sql);
    const prefs = parsePosPrefs(settings.pos_prefs);
    const staff = await sql.query<{ user_id: string; name: string }>(
      "select user_id, name from staff_users where is_active = true order by name",
    ).catch(() => []);
    const assets = await sql.query<{ code: string; name: string }>(
      "select code, name from accounts where is_active = true and type = 'ASSET' order by code limit 80",
    ).catch(() => []);
    const expenses = await sql.query<{ code: string; name: string }>(
      "select code, name from accounts where is_active = true and type = 'EXPENSE' order by name limit 80",
    ).catch(() => []);
    const rates = await sql.query<Record<string, unknown>>(
      "select * from tax_rates where is_default = true and is_active = true order by created_at limit 1",
    ).catch(() => []);
    const moneyRows = await sql.query<{ code: string; name: string; account_kind: string }>(
      "select code, name, account_kind from accounts where is_active = true and account_kind in ('cash', 'bank') order by code",
    ).catch(() => []);
    return {
      prefs,
      cashNames: moneyRows.map((row) => asStr(row.code)),
      cashAccounts: moneyRows.map((row) => ({ code: asStr(row.code), name: asStr(row.name), kind: asStr(row.account_kind) })),
      staff: staff.map((row) => ({ userId: asStr(row.user_id), name: asStr(row.name) })),
      assets: assets.map((row) => ({ code: asStr(row.code), name: asStr(row.name) })),
      expenses: expenses.map((row) => ({ code: asStr(row.code), name: asStr(row.name) })),
      tax: rates[0] ? { id: asStr(rates[0].id), name: asStr(rates[0].name), rate: asNum(rates[0].rate), code: taxCodeOf(rates[0]).code } : null,
      companyName: settings.company_name,
      currency: settings.currency || "AED",
    };
  });

export const searchPosItems = createServerFn({ method: "GET", name: "pos.searchPosItems" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string }) => ({ q: String(d?.q ?? "").trim() }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "pos", "view");
    await ensureItemUnitSchema(sql);
    const q = data.q;
    const select = `select i.id, i.code, i.name, i.unit, i.unit_price, i.cost_price, i.stock_qty, i.is_service, i.sales_description,
      i.default_sales_unit, u.unit_code as secondary_unit, u.factor_to_base as secondary_factor, u.sales_price as secondary_sales_price
      from items i
      left join item_units u on u.item_id = i.id and u.is_base = false and u.retired_at is null and u.active = true`;
    const exact = q
      ? await sql.query<Record<string, unknown>>(
          `${select}
           where i.is_active = true and coalesce(i.item_type, 'BOTH') in ('SALE','BOTH') and lower(coalesce(i.code, '')) = lower($1)
           limit 5`,
          [q],
        )
      : [];
    const like = q ? `%${q}%` : "%";
    const rows = exact.length === 1
      ? exact
      : await sql.query<Record<string, unknown>>(
          `${select}
           where i.is_active = true and coalesce(i.item_type, 'BOTH') in ('SALE','BOTH')
             and ($1 = '' or i.name ilike $2 or coalesce(i.code, '') ilike $2 or coalesce(i.sales_description, '') ilike $2)
           order by i.name limit 30`,
          [q, like],
        );
    return {
      exact: exact.length === 1,
      items: rows.map((row) => {
        const item = {
          unit: asStr(row.unit) || "NOS",
          secondary_unit: row.secondary_unit ? asStr(row.secondary_unit) : null,
          secondary_factor: row.secondary_factor == null ? null : asNum(row.secondary_factor),
          default_sales_unit: row.default_sales_unit ? asStr(row.default_sales_unit) : null,
          unit_price: asNum(row.unit_price),
          secondary_sales_price: row.secondary_sales_price == null ? null : asNum(row.secondary_sales_price),
        };
        const choice = defaultUnitFor(item, "sales");
        return {
          id: asStr(row.id),
          code: row.code ? asStr(row.code) : "",
          name: asStr(row.name),
          unit: choice.code || item.unit,
          unitFactor: choice.factor,
          unitPrice: masterPriceForUnit(item, "sales", choice.code) ?? asNum(row.unit_price),
          stockQty: asNum(row.stock_qty),
          isService: asBool(row.is_service),
          salesDescription: row.sales_description ? asStr(row.sales_description) : "",
        };
      }),
    };
  });

export const savePosSale = createServerFn({ method: "POST", name: "pos.savePosSale" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "pos", "add");
    await requireModule(sql, context.userId, "invoices", "add");
    await ensurePosBarcode(sql);
    const requestKey = String(data.requestKey || "").trim();
    if (!/^[A-Za-z0-9:_-]{8,80}$/.test(requestKey)) throw new Error("Save request is missing. Try again.");
    const prior = await readPosRequest(sql, requestKey);
    if (prior) return prior;

    return withDocSave(`pos:${requestKey}`, async () => {
      const again = await readPosRequest(sql, requestKey);
      if (again) return again;
      const rawItems = Array.isArray(data.items) ? data.items as never[] : [];
      const items = lineRows(rawItems);
      const discount = money(data.discount);
      const priceDate = /^\d{4}-\d{2}-\d{2}$/.test(String(data.invoiceDate || "")) ? String(data.invoiceDate) : new Date().toISOString().slice(0, 10);
      // Fix 956 (General): a tax-free customer pays no tax at the counter either
      const taxFree = await taxFreeCustomer(sql, String(data.customerId || "").trim(), priceDate);
      if (taxFree && !taxFree.rateId) throw new Error(NO_EXEMPT_RATE);
      if (taxFree) for (const item of items) item.taxRateId = "";
      const chosen = await resolveDocumentVat(sql, "invoices", "", taxFree?.rateId || String(data.taxRateId || ""), "");
      // India GST: the sale is worked out with the same states the saved invoice will use (UAE: no change)
      const priced = await applyLineTaxes(sql, items, chosen, discount, "sale", await saleTaxOpts(sql, "invoices", "", data as Record<string, unknown>, String(data.customerId || "").trim(), priceDate));
      const customerIdIn = String(data.customerId || "").trim();
      let walkIn = !customerIdIn;
      if (customerIdIn) {
        const cust = await sql.query<{ id: string; name: string; is_active: boolean | null }>(
          "select id, name, is_active from customers where id = $1",
          [customerIdIn],
        );
        if (!cust[0]) throw new Error("Customer not found");
        if (cust[0].is_active === false) throw new Error("This customer is inactive");
        if (isWalkIn(cust[0].id, cust[0].name)) walkIn = true;
      }
      const tendered = money(data.tendered);
      const method = String(data.paymentMethod || "CASH");
      const plan = posSettlement({ total: priced.totalAmount, tendered, method, walkIn });
      if (!plan.ok) throw new Error(plan.error);
      if (plan.receipt > moneyHalfUnit()) await requireInvoiceReceipt(sql, context.userId); // Fix 862: like Paid now, no Receipts right needed
      const invoiceDate = /^\d{4}-\d{2}-\d{2}$/.test(String(data.invoiceDate || ""))
        ? String(data.invoiceDate)
        : new Date().toISOString().slice(0, 10);
      const cashAccount = String(data.cashAccount || "").trim();
      if (plan.receipt > moneyHalfUnit() && plan.receiptMethod === "CASH" && cashAccount) {
        const byCode = await sql.query<{ is_active: boolean | null }>(
          "select is_active from accounts where lower(code) = lower($1) limit 1",
          [cashAccount],
        );
        if (byCode[0] && byCode[0].is_active === false) throw new Error("That cash account is inactive");
      }

      try {
        return await withTx(sql, async () => {
          const raced = await readPosRequest(sql, requestKey);
          if (raced) return raced;
          const savedCustomer = customerIdIn || await ensureWalkIn(sql);
          const inv = await insideSave(() => saveInvoice({
            data: {
              customerId: savedCustomer,
              invoiceDate,
              items: rawItems,
              discount,
              taxRateId: chosen.taxRateId || "",
              paymentMethod: "CREDIT",
              salesPerson: String(data.salesPerson || ""),
              notes: String(data.notes || ""),
              cashAccount: "",
              // Fix 934: only the unpaid part of the bill goes on the customer's credit
              creditLimitOk: data.creditLimitOk,
              [PAID_WITH_INVOICE]: (total: number) => {
                const pay = posSettlement({ total, tendered, method, walkIn });
                return pay.ok ? pay.receipt : 0;
              },
            },
          }));
          const postedRow = await sql.query<{ total_amount: number }>("select total_amount from invoices where id = $1", [inv.id]);
          const total = money(postedRow[0]?.total_amount);
          const posted = posSettlement({ total, tendered, method, walkIn });
          if (!posted.ok) throw new Error(posted.error);
          let receiptId = "";
          let receiptNo = "";
          if (posted.receipt > moneyHalfUnit()) {
            const rec = await insideSave(() => saveReceipt({
              data: {
                customerId: savedCustomer,
                invoiceId: inv.id,
                amount: posted.receipt,
                discountAmount: 0,
                receiptDate: invoiceDate,
                paymentMethod: posted.receiptMethod,
                cashAccount: posted.receiptMethod === "CASH" ? cashAccount : "",
                description: "POS settlement",
                notes: "Counter sale",
                autoNumber: true,
                [INVOICE_RECEIPT]: true,
              },
            }));
            receiptId = rec.id;
            receiptNo = rec.receiptNo;
          }
          await sql.query(
            `insert into pos_sale_requests (request_key, invoice_id, invoice_no, receipt_id, receipt_no, tendered, applied, change_amount)
             values ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [requestKey, inv.id, inv.invoiceNo, receiptId || null, receiptNo || null, tendered, posted.receipt, posted.change],
          );
          return {
            invoiceId: inv.id,
            invoiceNo: inv.invoiceNo,
            receiptId,
            receiptNo,
            total,
            receipt: posted.receipt,
            change: posted.change,
            replayed: false,
          };
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          const won = await readPosRequest(sql, requestKey);
          if (won) return { ...won, total: won.receipt };
        }
        throw err;
      }
    }, { replay: true, fingerprint: requestKey });
  });

async function stampJournalNo(sql: Sql, voucherId: string) {
  const jvNo = await allocateJvNo(sql);
  await sql.query("update vouchers set jv_no = $1 where id = $2", [jvNo, voucherId]).catch(() => undefined);
  return jvNo;
}

export const savePosPrefs = createServerFn({ method: "POST", name: "pos.savePosPrefs" })
  .middleware([authMiddleware])
  .validator((d: { permanent?: boolean; cashAccountCode?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "pos", "view");
    await ensurePosBarcode(sql);
    const prefs = await loadPrefs(sql);
    if (typeof data.permanent === "boolean") {
      const ids = new Set(prefs.permanentUserIds);
      if (data.permanent) ids.add(staff.user_id);
      else ids.delete(staff.user_id);
      prefs.permanentUserIds = [...ids];
    }
    if ("cashAccountCode" in data) {
      const code = String(data.cashAccountCode || "").trim();
      prefs.employeeCash = prefs.employeeCash.filter((row) => row.userId !== staff.user_id);
      if (code) {
        await assertOpenAccount(sql, code, "Cash account");
        prefs.employeeCash.push({ userId: staff.user_id, accountCode: code });
      }
    }
    await storePrefs(sql, prefs);
    return { prefs };
  });

export const savePosPetty = createServerFn({ method: "POST", name: "pos.savePosPetty" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "pos", "view");
    await requireModule(sql, context.userId, "accounts", "add");
    await ensurePosBarcode(sql);
    const employeeName = String(data.employeeName || "").trim();
    if (!employeeName) throw new Error("Employee name is required");
    const accountName = String(data.accountName || `Petty Cash - ${employeeName}`).trim();
    const limit = money(data.limit);
    const openingAmount = money(data.openingAmount);
    const fundingCode = String(data.fundingCode || "").trim();
    const active = data.active !== false;
    const prefs = await loadPrefs(sql);
    const existingId = String(data.id || "").trim();
    const current = prefs.petty.find((row) => row.id === existingId);
    if (openingAmount > moneyHalfUnit() && !current?.openingPosted) {
      if (!fundingCode) throw new Error("Choose the account that funds this float");
      await assertOpenAccount(sql, fundingCode, "Funding account");
    }
    return withTx(sql, async () => {
      let row: PosPetty = current || {
        id: nid(),
        employeeName,
        employeeUserId: String(data.employeeUserId || ""),
        accountName,
        accountCode: "",
        limit,
        active,
        openingAmount,
        fundingCode,
        openingPosted: false,
      };
      if (!row.accountCode) {
        let code = "";
        for (let n = 1010; n < 1090; n++) {
          const candidate = String(n);
          const hit = await sql.query<{ id: string }>("select id from accounts where code = $1", [candidate]);
          if (!hit[0]) {
            code = candidate;
            break;
          }
        }
        if (!code) throw new Error("No free cash account code from 1010");
        await insideSave(() => saveAccount({ data: { code, name: accountName, type: "ASSET" } }));
        row = { ...row, accountCode: code, accountName };
      } else if (row.accountName !== accountName) {
        const acc = await sql.query<{ id: string }>("select id from accounts where code = $1", [row.accountCode]);
        if (acc[0]) await insideSave(() => saveAccount({ data: { id: acc[0].id, code: row.accountCode, name: accountName, type: "ASSET" } }));
        row = { ...row, accountName };
      }
      row = {
        ...row,
        employeeName,
        employeeUserId: String(data.employeeUserId || row.employeeUserId || ""),
        limit,
        active,
        openingAmount: row.openingPosted ? row.openingAmount : openingAmount,
        fundingCode: row.openingPosted ? row.fundingCode : fundingCode,
      };
      if (!row.openingPosted && row.active && openingAmount > moneyHalfUnit() && fundingCode) {
        const already = await sql.query<{ id: string }>(
          "select id from vouchers where source_type = 'PosFloat' and source_id = $1 limit 1",
          [row.id],
        ).catch(() => []);
        if (!already[0]) {
          await assertOpenAccount(sql, row.accountCode, "Petty cash account");
          const voucher = await postJournalEntry(sql, {
            date: new Date().toISOString().slice(0, 10),
            voucherType: "JOURNAL",
            narration: `POS float ${row.accountName}`,
            sourceType: "PosFloat",
            sourceId: row.id,
            createdBy: staff.name,
            lines: [
              { code: row.accountCode, debit: openingAmount, narration: "Petty cash float" },
              { code: fundingCode, credit: openingAmount, narration: "Float funded" },
            ],
          });
          await stampJournalNo(sql, voucher.id);
          await writeAudit(sql, staff, {
            action: "POS_FLOAT",
            entityType: "Journal",
            entityId: voucher.id,
            amount: openingAmount,
            notes: row.accountName,
          });
        }
        row.openingPosted = true;
      }
      const next = prefs.petty.filter((item) => item.id !== row.id);
      next.push(row);
      await storePrefs(sql, { ...prefs, petty: next });
      return { petty: row };
    });
  });

export const removePosPetty = createServerFn({ method: "POST", name: "pos.removePosPetty" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "pos", "view");
    await requireModule(sql, context.userId, "accounts", "add");
    await ensurePosBarcode(sql);
    const prefs = await loadPrefs(sql);
    await storePrefs(sql, { ...prefs, petty: prefs.petty.filter((row) => row.id !== data.id) });
    return { ok: true };
  });

export const savePosCashOut = createServerFn({ method: "POST", name: "pos.savePosCashOut" })
  .middleware([authMiddleware])
  .validator((d: { pettyId: string; expenseCode: string; amount: number; notes?: string; date?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "pos", "add");
    await ensurePosBarcode(sql);
    const amount = money(data.amount);
    if (amount <= 0) throw new Error("Amount must be greater than zero");
    const prefs = await loadPrefs(sql);
    const petty = prefs.petty.find((row) => row.id === data.pettyId);
    if (!petty || !petty.active) throw new Error("That petty cash account is not active");
    if (petty.limit > moneyHalfUnit() && amount - petty.limit > 0.009) {
      throw new Error(`This cash out is above the limit of ${petty.limit.toFixed(2)}`);
    }
    const cash = await assertOpenAccount(sql, petty.accountCode, "Petty cash account");
    const expense = await assertOpenAccount(sql, String(data.expenseCode || ""), "Expense account");
    if (expense.type !== "EXPENSE") throw new Error("Choose an expense account");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(data.date || "")) ? String(data.date) : new Date().toISOString().slice(0, 10);
    return withTx(sql, async () => {
      const voucher = await postJournalEntry(sql, {
        date,
        voucherType: "JOURNAL",
        narration: `POS cash out ${petty.accountName}`,
        sourceType: "PosCashOut",
        sourceId: nid(),
        createdBy: staff.name,
        lines: [
          { code: expense.code, debit: amount, narration: String(data.notes || "POS cash out") },
          { code: cash.code, credit: amount, narration: String(data.notes || "POS cash out") },
        ],
      });
      const jvNo = await stampJournalNo(sql, voucher.id);
      await writeAudit(sql, staff, {
        action: "POS_CASH_OUT",
        entityType: "Journal",
        entityId: voucher.id,
        entityNo: jvNo,
        amount,
        notes: petty.accountName,
      });
      return { id: voucher.id, jvNo };
    });
  });
