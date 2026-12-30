import { REMINDER_TEXT_MAX } from "@/lib/payment-reminders";
import { rulesOf } from "@/lib/staff-benefits";
import { creditOverdueDays, creditRuleOf } from "@/lib/credit-limit";
import { serviceCodeProblem } from "@/lib/einvoice-lines";
import { adminToolsRole } from "@/lib/admin-tools";
import { activeEngine, assertUserRoom, countActiveStaff, userCapApplies, userCapExceeded, userLimitMessage } from "@/lib/engine-limits";
import { cohFeatureOn } from "../../../desktop/coh-access.mjs";
import { cohLayoutToText, cohOptionsToText, normalizeCohLayout, normalizeCohOptions } from "../../../desktop/coh-layout.mjs";
import { readPartyDetails } from "@/lib/party-details";
import { onceSchema } from "@/lib/schema-ready";
import { ensureSettingsColumn } from "@/lib/server/settings-columns";
import { cleanCreditLimit, cleanTermsDays } from "@/lib/payment-terms";
import { ensurePartyDetailTables } from "../../../desktop/feature-schema.mjs";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { assertCountryUnchanged } from "@/lib/tax/profile";
import { sqlListOrder } from "@/lib/list-order";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asNum, asStr, withTx } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { ensureStaff, requireModule, writeAudit } from "@/lib/staff";
import { settingsChange, settingsColumnsFromSets } from "@/lib/settings-audit";
import { sameSettingValue, staleSettingKeys } from "@/lib/settings-save";
import { changedTaxKeys, isTaxSettingKey } from "@/lib/settings-access";
import { masterExportBlock, moduleInLicence, type ExportScreen } from "@/lib/module-flags";
import { requireHiSec, isDatabaseAuditRow } from "@/lib/server/hi-sec";
import { auditRowHiddenFrom } from "@/lib/audit-visibility";
import { defaultsForRole, hasPerm, stringifyPermissions, assertStaffRole, type ModuleKey } from "@/lib/permissions";
import { hashPassword } from "@/lib/password";
import { OWING_CUSTOMERS_SQL, OWING_SUPPLIERS_SQL, RECENT_CUSTOMERS_SQL, RECENT_SUPPLIERS_SQL } from "@/lib/party-list-sql";
import { PICKER_LIMIT, SCAN_CANDIDATE_CAP, capScanRows, normTyped, pickerMatchSql, pickerRankSql, scanSearchSql, typedStockWhere } from "@/lib/perf-guard";
import { scanTokens } from "@/lib/bill-scan";
import { getSettings, mapCustomer, mapItem, mapSetting, mapSupplier } from "./helpers";
import type { Sql } from "@/lib/db";
import { bumpPartyCode, getNextCode, isManualPartyNumbering, type PartyPrefix } from "@/lib/party-code";
import { loadPdcSummary } from "./pdc";
import { parseFlagMap } from "@/lib/module-flags";
import { cohSettingsError } from "@/lib/cash-accounts";
import { normalizeWhatsAppNumber } from "@/lib/whatsapp-text";
import { allocateItemCode, ensureItemCatalog } from "@/lib/server/item-catalog";
import { attachItemUnits, syncBaseUnit } from "@/lib/server/item-units";
import { clipSalesName, formatItemCode, chooseItemSequence } from "@/lib/item-catalog";
import { defaultPlaceFromState, ensurePlaces } from "@/lib/places-schema";
import { usesComponentTax } from "@/lib/gst-context";
import { resolveItemTaxCode, resolvePartyTax } from "@/lib/party-tax";
import { hsnDigitsProblem } from "@/lib/gst-extra";
import { activeRegime, packMeta } from "@/lib/tax/meta";
import { cleanPartyTreatment } from "@/lib/tax/party-treatment";
import { knownCurrency } from "@/lib/currency";
import { setCompanyCurrency } from "@/lib/amount-format";
import { checkCompanyTax, checkPostalCode, checkTaxId } from "@/lib/tax/party-tax";
import { money, moneyHalfUnit } from "@/lib/money";
import { smallBalanceLimit } from "@/lib/small-balance";
import { applyStockIn } from "@/lib/stock";
import { postJournalEntry } from "@/lib/journal";
import { supplierLabelsByPurchaseId } from "@/lib/server/supplier-labels";
import { savedBillScanTemplates } from "@/lib/bill-scan-templates";
import { EXEMPTION_REASONS, cleanBuyerType, companyTrn, ibanProblem, normalizeIban } from "@/lib/tax/packs/ae/einvoice-data";
import { cleanTaxFree } from "@/lib/tax-free";
import { imagesTagOf, ME_IMAGE_FIELDS } from "@/lib/me-images";

export const getMe = createServerFn({ method: "GET", name: "masters.getMe" })
  .middleware([authMiddleware])
  .validator((d?: { imagesTag?: string }) => ({ imagesTag: String(d?.imagesTag || "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    const settings = await getSettings(sql);
    const imagesTag = imagesTagOf(settings as unknown as Record<string, unknown>);
    if (data.imagesTag && data.imagesTag === imagesTag) {
      // the window already holds these pictures: send the settings without them
      const light: Record<string, unknown> = { ...(settings as unknown as Record<string, unknown>) };
      for (const key of ME_IMAGE_FIELDS) delete light[key];
      return { staff, settings: light as unknown as typeof settings, imagesTag, imagesOmitted: true as const };
    }
    return { staff, settings, imagesTag, imagesOmitted: false as const };
  });

export const getDashboard = createServerFn({ method: "GET", name: "masters.getDashboard" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await ensureStaff(sql, context.userId);
    const settings = await getSettings(sql);
    const today = new Date().toISOString().slice(0, 10);
    const monthStart = `${today.slice(0, 8)}01`;

    const [counts, todayInv, todayRec, monthInv, monthRec, openPro, outstanding, pdc, recentInv, recentRec] =
      await Promise.all([
        sql.query<{ customers: number; invoices: number; proformas: number; receipts: number }>(
          `select
            (select count(*)::int from customers) as customers,
            (select count(*)::int from invoices) as invoices,
            (select count(*)::int from proformas) as proformas,
            (select count(*)::int from receipts) as receipts`,
        ),
        sql.query<{ total_amount: number }>(
          `select total_amount from invoices where invoice_date = $1 and status <> 'CANCELLED'`,
          [today],
        ),
        sql.query<{ amount: number; cash_account: string | null; payment_method: string }>(
          `select amount, cash_account, payment_method from receipts where receipt_date = $1`,
          [today],
        ),
        sql.query<{ total_amount: number; vat_amount: number }>(
          `select total_amount, vat_amount from invoices where invoice_date >= $1 and status <> 'CANCELLED'`,
          [monthStart],
        ),
        sql.query<{ amount: number }>(`select amount from receipts where receipt_date >= $1`, [monthStart]),
        sql.query<{ n: number }>(
          `select count(*)::int as n from proformas where status = 'ISSUED' and balance > 0`,
        ),
        sql.query<{ total: number; n: number }>(
          `select coalesce(sum(balance),0) as total, count(*)::int as n from customers where balance > ${moneyHalfUnit()}`,
        ),
        loadPdcSummary(sql, settings.pdc_alert_days ?? 3),
        sql.query<Record<string, unknown>>(
          `select i.id, i.invoice_no, i.invoice_date, i.total_amount, i.balance, i.status,
                  c.customer_code, c.name as customer_name
           from invoices i join customers c on c.id = i.customer_id
           order by i.invoice_date desc, i.created_at desc limit 8`,
        ),
        sql.query<Record<string, unknown>>(
          `select r.id, r.receipt_no, r.receipt_date, r.amount, r.payment_method, r.cash_account,
                  c.customer_code, c.name as customer_name
           from receipts r join customers c on c.id = r.customer_id
           order by r.receipt_date desc, r.created_at desc limit 8`,
        ),
      ]);

    const c = counts[0] || { customers: 0, invoices: 0, proformas: 0, receipts: 0 };
    const cashByAccount: Record<string, number> = {};
    for (const r of todayRec) {
      const acc = r.cash_account || (r.payment_method === "CASH" ? "Cash" : r.payment_method || "Other");
      cashByAccount[acc] = (cashByAccount[acc] || 0) + asNum(r.amount);
    }
    let outstandingAp: { total: number; vendorsWithBalance: number };
    try {
      const ap = await sql.query<{ total: number; n: number }>(
        `select coalesce(sum(balance),0) as total, count(*)::int as n from suppliers where balance > ${moneyHalfUnit()}`,
      );
      outstandingAp = { total: asNum(ap[0]?.total), vendorsWithBalance: asNum(ap[0]?.n) };
    } catch {
      outstandingAp = { total: 0, vendorsWithBalance: 0 };
    }

    return {
      counts: {
        customers: asNum(c.customers),
        invoices: asNum(c.invoices),
        proformas: asNum(c.proformas),
        receipts: asNum(c.receipts),
        openProformas: asNum(openPro[0]?.n),
      },
      today: {
        sales: todayInv.reduce((s, r) => s + asNum(r.total_amount), 0),
        invoiceCount: todayInv.length,
        receipts: todayRec.reduce((s, r) => s + asNum(r.amount), 0),
        receiptCount: todayRec.length,
        cashByAccount,
      },
      month: {
        sales: monthInv.reduce((s, r) => s + asNum(r.total_amount), 0),
        vat: monthInv.reduce((s, r) => s + asNum(r.vat_amount), 0),
        receipts: monthRec.reduce((s, r) => s + asNum(r.amount), 0),
        invoiceCount: monthInv.length,
      },
      outstanding: {
        total: asNum(outstanding[0]?.total),
        customersWithBalance: asNum(outstanding[0]?.n),
      },
      outstandingAp,
      pdc,
      recentInvoices: recentInv.map((r) => ({
        id: String(r.id),
        invoiceNo: String(r.invoice_no),
        date: String(r.invoice_date).slice(0, 10),
        total: asNum(r.total_amount),
        balance: asNum(r.balance),
        status: String(r.status),
        customer: { customerCode: String(r.customer_code), name: String(r.customer_name) },
      })),
      recentReceipts: recentRec.map((r) => ({
        id: String(r.id),
        receiptNo: String(r.receipt_no),
        date: String(r.receipt_date).slice(0, 10),
        amount: asNum(r.amount),
        method: String(r.payment_method),
        cashAccount: r.cash_account ? String(r.cash_account) : null,
        customer: { customerCode: String(r.customer_code), name: String(r.customer_name) },
      })),
    };
  });

/** Fix 122: the smart name lists need the company switch (Settings > Admin settings) and the user's own permission. */
async function smartPartyLists(sql: Sql, staff: { permissions?: string | null; role: string }): Promise<boolean> {
  if (!hasPerm(staff.permissions, "partyLists", "view", staff.role)) return false;
  try {
    const rows = await sql.query<{ smart_party_lists?: boolean | null }>("select smart_party_lists from settings where id = 'company'");
    return rows[0]?.smart_party_lists !== false;
  } catch {
    return true;
  }
}

function partyListMode(value: unknown): "" | "recent" | "owing" {
  return value === "recent" || value === "owing" ? value : "";
}

export const listCustomers = createServerFn({ method: "GET", name: "masters.listCustomers" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; limit?: number; id?: string; mode?: string }) => {
    const raw = Number(d?.limit);
    return {
      q: String(d?.q ?? ""),
      limit: Number.isInteger(raw) && raw > 0 ? Math.min(raw, 80) : 0,
      id: String(d?.id ?? "").trim(),
      mode: partyListMode(d?.mode),
    };
  })
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "customers", "view");
    await onceSchema(sql, "party-details", () => ensurePartyDetailTables(sql));
    const q = data.q.trim();
    const params: unknown[] = [];
    let where = "";
    if (q) {
      params.push(`%${q}%`);
      where = `where name ilike $1 or customer_code ilike $1 or coalesce(phone1,'') ilike $1 or coalesce(phone2,'') ilike $1 or coalesce(email,'') ilike $1 or coalesce(to_jsonb(customers)->>'city','') ilike $1 or coalesce(address,'') ilike $1`;
    }
    let text = `select * from customers ${where} order by name`;
    // Fix 122: nothing typed yet. 'recent' = customers that already have an invoice, latest invoice first;
    // 'owing' = customers whose balance is not zero (owing, or a credit balance). Typing searches everyone, exactly as before.
    if (!q && data.mode && (await smartPartyLists(sql, staff))) {
      text = data.mode === "recent"
        ? RECENT_CUSTOMERS_SQL
        : OWING_CUSTOMERS_SQL;
    }
    if (data.limit) {
      params.push(data.limit);
      text += ` limit $${params.length}`;
    }
    const rows = await sql.query<Record<string, unknown>>(text, params);
    if (data.id && !rows.some((row) => String(row.id) === data.id)) {
      const extra = await sql.query<Record<string, unknown>>("select * from customers where id = $1", [data.id]);
      if (extra[0]) rows.unshift(extra[0]);
    }
    return rows.map(mapCustomer);
  });

/**
 * Fix 702: a short fingerprint of the whole customers table (every column of every row). The invoice form reloads its full customer
 * list on window focus only when this changed, instead of on every focus (4.5 MB and 0.3 s at 10,000 customers; this is about 30 ms).
 * Any change to any customer, including its balance, changes the fingerprint.
 */
export const customersStamp = createServerFn({ method: "GET", name: "masters.customersStamp" })
  .middleware([authMiddleware])
  .validator((d?: unknown) => d)
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "customers", "view");
    const rows = await sql.query<{ n: number; stamp: string }>(
      "select count(*)::int as n, coalesce(md5(string_agg(md5(c::text), '' order by c.id)), '') as stamp from customers c",
    );
    return `${asNum(rows[0]?.n)}:${asStr(rows[0]?.stamp)}`;
  });

/** Fix 713: the same short fingerprint for the vendors table (see customersStamp). */
export const suppliersStamp = createServerFn({ method: "GET", name: "masters.suppliersStamp" })
  .middleware([authMiddleware])
  .validator((d?: unknown) => d)
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "vendors", "view");
    const rows = await sql.query<{ n: number; stamp: string }>(
      "select count(*)::int as n, coalesce(md5(string_agg(md5(s::text), '' order by s.id)), '') as stamp from suppliers s",
    );
    return `${asNum(rows[0]?.n)}:${asStr(rows[0]?.stamp)}`;
  });

function isDuplicateKey(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return /unique|duplicate key/i.test(msg);
}

async function assertPartyCodeFree(
  sql: Sql,
  table: "customers" | "suppliers",
  column: "customer_code" | "supplier_code",
  code: string,
  exceptId = "",
) {
  const rows = await sql.query<{ id: string }>(
    `select id from ${table} where lower(${column}) = lower($1) and id <> $2 limit 1`,
    [code, exceptId],
  );
  if (rows[0]) throw new Error(`Code ${code} is already used`);
}

async function allocatePartyCode(
  sql: Sql,
  table: "customers" | "suppliers",
  column: "customer_code" | "supplier_code",
  name: string,
  prefix: PartyPrefix,
) {
  const rows = await sql.query<Record<string, unknown>>(`select ${column} as code from ${table}`);
  let code = getNextCode(name, prefix, rows.map((r) => String(r.code || "")));
  for (let i = 0; i < 40; i++) {
    const hit = await sql.query<{ id: string }>(
      `select id from ${table} where lower(${column}) = lower($1) limit 1`,
      [code],
    );
    if (!hit[0]) return code;
    code = bumpPartyCode(code);
  }
  throw new Error("Could not assign a unique code");
}

/**
 * Fix 405: the tax treatment chosen on a customer / supplier, only when the screen sent one. It must be one of the tax pack's
 * treatments; empty clears it (the party is then worked out from its tax number and country, as before).
 */
function partyTreatmentInput(data: Record<string, unknown>): { send: boolean; value: string | null } {
  if (!("tax_treatment" in data)) return { send: false, value: null };
  const raw = String(data.tax_treatment ?? "").trim();
  const clean = cleanPartyTreatment(activeRegime(), raw);
  if (raw && !clean) throw new Error("Tax treatment is not available");
  return { send: true, value: clean || null };
}

/**
 * Fix 406: payment terms (credit days and label) and credit limit of a customer / supplier, only when the screen sent them.
 * Empty clears a value; the limit only warns when an invoice or bill takes the balance over it.
 */
function partyTermsInput(data: Record<string, unknown>): { send: boolean; days: number | null; label: string | null; limit: number | null } {
  const send = "payment_terms_days" in data || "payment_terms_label" in data || "credit_limit" in data;
  if (!send) return { send: false, days: null, label: null, limit: null };
  const days = cleanTermsDays(data.payment_terms_days);
  const label = String(data.payment_terms_label ?? "").trim().slice(0, 60) || null;
  const limit = cleanCreditLimit(data.credit_limit);
  return { send: true, days, label, limit };
}

async function writePartyTerms(sql: Sql, table: "customers" | "suppliers", id: string, terms: ReturnType<typeof partyTermsInput>) {
  if (!terms.send) return; // the columns come with the party detail tables (feature-schema ensurePartyDetailTables)
  await sql.query(`update ${table} set payment_terms_days = $1, payment_terms_label = $2, credit_limit = $3 where id = $4`, [terms.days, terms.label, terms.limit, id]);
}

async function writePartyRow(run: (code: string) => Promise<void>, firstCode: string, manual: boolean) {
  let code = firstCode;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await run(code);
      return code;
    } catch (err) {
      if (manual || !isDuplicateKey(err) || attempt === 5) {
        // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
        if (isDuplicateKey(err)) throw new Error(`Code ${code} is already used`);
        throw err;
      }
      code = bumpPartyCode(code);
    }
  }
  return code;
}

export const saveCustomer = createServerFn({ method: "POST", name: "masters.saveCustomer" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await ensurePlaces(sql);
    const id = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "customers", id ? "edit" : "add");
    await onceSchema(sql, "party-details", () => ensurePartyDetailTables(sql));
    const details = "party_details" in data ? JSON.stringify(readPartyDetails(data.party_details)) : null;
    const phone2 = "phone2" in data ? String(data.phone2 ?? "").trim() : null;
    // Fix 829: the customer form now sends Fax; a save without it (any other caller) keeps the saved fax instead of clearing it.
    const fax = "fax" in data ? String(data.fax ?? "").trim() : null;
    const name = String(data.name || "").trim();
    if (!name) throw new Error("Name is required");
    const settings = await getSettings(sql);
    const manual = isManualPartyNumbering(settings.customer_numbering) && Boolean(String(data.customer_code || "").trim());
    let code = String(data.customer_code || "").trim();
    if (id) {
      if (!code) code = asStr((await sql.query<Record<string, unknown>>("select customer_code from customers where id = $1", [id]))[0]?.customer_code);
      if (!code) throw new Error("The selected record is not available");
      await assertPartyCodeFree(sql, "customers", "customer_code", code, id);
    } else if (manual) {
      if (!code) throw new Error("Code and name are required");
      await assertPartyCodeFree(sql, "customers", "customer_code", code);
    } else {
      code = await allocatePartyCode(sql, "customers", "customer_code", name, "C");
    }
    let whatsappNumber = String(data.whatsapp_number || "").trim();
    if (whatsappNumber) {
      const parsed = normalizeWhatsAppNumber(whatsappNumber);
      if (!parsed.ok) throw new Error(parsed.error);
      whatsappNumber = parsed.digits;
    }
    const whatsappEnabled = Boolean(data.whatsapp_enabled);
    const whatsappAuto = Boolean(data.whatsapp_auto);
    let placeId = String(data.place_of_supply_id || "").trim();
    if (placeId) {
      const place = await sql.query<{ id: string; is_active: boolean | null }>(
        "select id, is_active from places_of_supply where id = $1",
        [placeId],
      );
      if (!place[0] || (place[0].is_active != null && !asBool(place[0].is_active))) throw new Error("Place of Supply is not available");
    }
    // Tax number and state: as typed for a UAE company; checked against each other for a company whose pack has party states.
    const partyTax = await resolvePartyTax(sql, { taxId: data.trn, placeId });
    placeId = partyTax.placeId;
    const customerTrn = partyTax.taxId;
    const customerPin = checkPostalCode(activeRegime(), data.pincode);
    if (!customerPin.ok) throw new Error(customerPin.error);
    const customerCity = String(data.city ?? "").trim();
    const customerTreatment = partyTreatmentInput(data);
    const customerTerms = partyTermsInput(data);
    const taxFree = "tax_free" in data ? cleanTaxFree(data) : null; // Fix 956 (General)
    if (taxFree && !taxFree.ok) throw new Error(taxFree.error);
    const writeCustomerAddress = async (customerId: string) => {
      if ("city" in data || "pincode" in data) {
        await sql.query("update customers set city = $1, pincode = $2 where id = $3", [customerCity || null, customerPin.code || null, customerId]);
      }
      if (customerTreatment.send) await sql.query("update customers set tax_treatment = $1 where id = $2", [customerTreatment.value, customerId]);
      // Fix 629: business / consumer for UAE e-invoicing (empty = a TRN means business)
      if ("buyer_type" in data) await sql.query("update customers set buyer_type = $1 where id = $2", [cleanBuyerType(data.buyer_type) || null, customerId]);
      if (taxFree?.ok) await sql.query("update customers set tax_free = $1, tax_free_cert = $2, tax_free_until = $3 where id = $4", [taxFree.value.tax_free, taxFree.value.tax_free_cert || null, taxFree.value.tax_free_until || null, customerId]);
      await writePartyTerms(sql, "customers", customerId, customerTerms);
      // Fix 936: the price list and "no payment reminders" (a save without them keeps what is there)
      if ("price_list_id" in data) {
        const list = String(data.price_list_id || "");
        if (list && !(await sql.query("select id from price_lists where id = $1", [list]))[0]) throw new Error("This price list was not found. Reload the page.");
        await sql.query("update customers set price_list_id = $1 where id = $2", [list || null, customerId]);
      }
      if (typeof data.no_reminders === "boolean") await sql.query("update customers set no_reminders = $1 where id = $2", [data.no_reminders, customerId]);
    };
    if (id) {
      await writePartyRow(
        async (partyCode) => {
          await sql.query(
            `update customers set customer_code=$1, name=$2, name_ar=$3, phone1=$4, phone2=nullif(coalesce($5, phone2), ''), fax=nullif(coalesce($6, fax), ''),
               email=$7, address=$8, trn=$9, notes=$10, is_active=$11,
               whatsapp_number=$12, whatsapp_enabled=$13, whatsapp_auto=$14, place_of_supply_id=$15, party_details=coalesce($17, party_details), updated_at=now()
             where id=$16`,
            [
              partyCode, name, data.name_ar || null, data.phone1 || null, phone2, fax,
              data.email || null, data.address || null, customerTrn || null, data.notes || null,
              data.is_active !== false, whatsappNumber, whatsappEnabled, whatsappAuto, placeId || null, id, details,
            ],
          );
        },
        code,
        true,
      );
      await writeCustomerAddress(id);
      await writeAudit(sql, staff, { action: "UPDATE_CUSTOMER", entityType: "Customer", entityId: id, entityNo: code, customerName: name });
      return { id };
    }
    const newId = nid();
    const savedCode = await writePartyRow(
      async (partyCode) => {
        await sql.query(
          `insert into customers (id, customer_code, name, name_ar, phone1, phone2, fax, email, address, trn, notes, is_active, whatsapp_number, whatsapp_enabled, whatsapp_auto, place_of_supply_id, party_details)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,$12,$13,$14,$15,$16)`,
          [newId, partyCode, name, data.name_ar || null, data.phone1 || null, phone2 || null, fax || null, data.email || null, data.address || null, customerTrn || null, data.notes || null, whatsappNumber, whatsappEnabled, whatsappAuto, placeId || null, details],
        );
      },
      code,
      manual,
    );
    await writeCustomerAddress(newId);
    await writeAudit(sql, staff, { action: "CREATE_CUSTOMER", entityType: "Customer", entityId: newId, entityNo: savedCode, customerName: name });
    return { id: newId, customer_code: savedCode };
  });

export const deleteCustomer = createServerFn({ method: "POST", name: "masters.deleteCustomer" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "customers", "delete");
    await sql.query("delete from customers where id = $1", [data.id]);
    await writeAudit(sql, staff, { action: "DELETE_CUSTOMER", entityType: "Customer", entityId: data.id });
    return { ok: true };
  });

export const listItems = createServerFn({ method: "GET", name: "masters.listItems" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; type?: string; picker?: boolean; ids?: string[]; typed?: string[]; scan?: boolean }) => ({
    q: String(d?.q ?? "").trim().slice(0, 80),
    type: String(d?.type ?? ""),
    picker: d?.picker === true,
    ids: Array.isArray(d?.ids) ? [...new Set(d.ids.map((id) => String(id || "").trim()).filter(Boolean))] : [],
    typed: Array.isArray(d?.typed) ? [...new Set(d.typed.map((text) => normTyped(text)).filter(Boolean))].slice(0, 40) : [],
    scan: d?.scan === true,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "inventory", "view");
    await ensureItemCatalog(sql);
    if (data.picker && !data.q && !data.ids.length && !data.typed.length) return [];
    const cols = data.picker
      ? `i.id, i.code, i.name, i.sales_description, i.purchase_description, i.unit_price, i.cost_price, i.unit, i.stock_qty, i.min_stock, i.is_active, i.is_service, i.is_assembly, i.item_kind, i.item_type, i.category_id, i.expense_account, i.default_sales_unit, i.default_purchase_unit, i.hsn_code, c.name as category_name`
      : `i.*, c.name as category_name`;
    const typeSql = data.type === "SALE" ? ` and i.item_type in ('SALE','BOTH')` : data.type === "PURCHASE" ? ` and i.item_type in ('PURCHASE','BOTH')` : "";
    const withUnits = async (rows: Record<string, unknown>[]) => {
      const mapped = rows.map(mapItem);
      try {
        return await attachItemUnits(sql, mapped);
      } catch {
        return mapped;
      }
    };
    // Fix 489: a typed invoice line is checked against stock items without sending the catalog.
    if (data.picker && data.typed.length) {
      const long = data.typed.filter((text) => text.length >= 4);
      const rows = await sql.query<Record<string, unknown>>(
        `select ${cols} from items i left join inventory_categories c on c.id = i.category_id where 1=1${typeSql} and ${typedStockWhere("i")} order by i.name limit ${PICKER_LIMIT}`,
        [data.typed, long],
      );
      return rows.map(mapItem);
    }
    // A scanned bill line may name an item inside a longer description. Too many hits keep exact matches only.
    if (data.picker && data.scan && data.q) {
      const tokens = [...new Set(scanTokens(data.q))].filter((token) => token.length >= 3).slice(0, 8);
      const scan = scanSearchSql(data.q, tokens);
      const found = await sql.query<Record<string, unknown>>(
        `select ${cols} from items i left join inventory_categories c on c.id = i.category_id where 1=1${typeSql} and ${scan.where} order by ${scan.order} limit ${SCAN_CANDIDATE_CAP + 1}`,
        scan.params,
      );
      return withUnits(capScanRows(found, data.q));
    }
    const read = async (extra: string, params: unknown[], limit?: number, rank?: string) => {
      const cap = limit ? ` limit ${limit}` : "";
      const order = rank ? ` order by ${rank}, i.name` : " order by i.name";
      return sql.query<Record<string, unknown>>(
        `select ${cols} from items i left join inventory_categories c on c.id = i.category_id where 1=1${typeSql}${extra}${order}${cap}`,
        params,
      );
    };
    let rows: Record<string, unknown>[] = [];
    if (!data.picker) {
      const params: unknown[] = [];
      let extra = "";
      if (data.q) {
        params.push(`%${data.q}%`);
        extra = ` and (i.name ilike $1 or coalesce(i.code,'') ilike $1 or coalesce(i.sales_description,'') ilike $1)`;
      }
      rows = await read(extra, params);
    } else {
      if (data.ids.length) rows = await read(` and i.id = any($1::text[])`, [data.ids]);
      if (data.q) {
        const found = await read(` and ${pickerMatchSql("i")}`, [`%${data.q}%`, data.q], PICKER_LIMIT, pickerRankSql("i"));
        const seen = new Set(rows.map((row) => String(row.id)));
        rows = rows.concat(found.filter((row) => !seen.has(String(row.id))));
      }
    }
    return withUnits(rows);
  });

export const saveItem = createServerFn({ method: "POST", name: "masters.saveItem" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const id = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "inventory", id ? "edit" : "add");
    await ensureItemCatalog(sql);
    const name = String(data.name || "").trim();
    if (!name) throw new Error("Item name is required");
    const unit = String(data.unit || "").trim();
    if (!unit) throw new Error("Unit is required");
    const salesClip = clipSalesName(String(data.sales_description ?? data.sales_name ?? ""));
    if (!salesClip.ok) throw new Error(salesClip.reason);
    const salesName = salesClip.value || null;
    let isAssembly = data.is_assembly === true || data.item_kind === "ASSEMBLY";
    const kind = data.item_kind === "ASSEMBLY" ? "INVENTORY" : String(data.item_kind || (data.is_service ? "SERVICE" : "INVENTORY")).toUpperCase();
    if (isAssembly && kind !== "INVENTORY") throw new Error("An assembly must be a stock item");
    const isService = kind === "SERVICE" || kind === "EXPENSE";
    const expenseAccount = kind === "EXPENSE" || kind === "SERVICE" ? String(data.expense_account || "").trim() : "";
    if (kind === "EXPENSE" && !expenseAccount) throw new Error("Expense Account is required for Non-Stock / Expense items");
    const stockQty = kind === "INVENTORY" ? asNum(data.stock_qty) : 0;
    const categoryId = String(data.category_id || "").trim();
    // HSN / SAC: only for a pack that has an item tax code (India); a UAE company never reads or writes the column.
    let itemTaxCode = resolveItemTaxCode(data.hsn_code);
    if (itemTaxCode && packMeta("").itemTaxCodeLabel) {
      const minRows = await sql.query<{ gst_hsn_min_digits: number | null }>("select gst_hsn_min_digits from settings where id = 'company'").catch(() => []);
      const hsnProblem = hsnDigitsProblem(itemTaxCode, Number(minRows[0]?.gst_hsn_min_digits) || 0);
      if (hsnProblem) throw new Error(hsnProblem);
    }
    let keepItemTaxCode = Boolean(packMeta("").itemTaxCodeLabel) && "hsn_code" in data;
    // Fix 262: a UAE company that uses e-invoicing keeps an HS code on goods (the official rule needs it); 4 to 10 digits.
    if (!packMeta("").itemTaxCodeLabel && "hsn_code" in data) {
      const on = (await sql.query<{ einvoice_enabled: boolean | null }>("select einvoice_enabled from settings where id = 'company'").catch(() => []))[0]?.einvoice_enabled === true && moduleInLicence("einvoiceAE");
      if (on) {
        if (isService) {
          // Fix 270: a service carries its service accounting code (BTAE-17) in the same column; free text up to 20 characters.
          const sac = String(data.hsn_code ?? "").trim();
          const bad = serviceCodeProblem(sac);
          if (bad) throw new Error(bad);
          itemTaxCode = sac;
        } else {
          const hs = String(data.hsn_code ?? "").replace(/\s+/g, "");
          if (hs && !/^\d{4,10}$/.test(hs)) throw new Error("HS code must be 4 to 10 digits.");
          itemTaxCode = hs;
        }
        keepItemTaxCode = true;
      }
    }
    if (id) {
      const prev = await sql.query<{ code: string | null; sales_description: string | null; category_id: string | null; cost_price: number; unit: string | null; item_kind: string | null; is_assembly: boolean }>(
        "select code, sales_description, category_id, cost_price, unit, item_kind, is_assembly from items where id = $1",
        [id],
      );
      if (!prev[0]) throw new Error("Item not found");
      if (!("is_assembly" in data) && data.item_kind !== "ASSEMBLY" && kind === "INVENTORY") isAssembly = Boolean(prev[0].is_assembly);
      const cat = categoryId || prev[0].category_id || null;
      const moves = await sql.query<{ n: number }>("select count(*)::int as n from stock_movements where item_id = $1", [id]);
      const bomUse = await sql.query<{ n: number }>("select count(*)::int as n from manufacturing_bom_lines where item_id=$1", [id]);
      const ownBOM = await sql.query<{ n: number }>("select count(*)::int as n from manufacturing_boms where item_id=$1", [id]);
      const usedStock = asNum(moves[0]?.n) + asNum(bomUse[0]?.n) + asNum(ownBOM[0]?.n) > 0;
      if (usedStock && Boolean(prev[0].is_assembly) !== isAssembly) throw new Error("This item is used in stock or a BOM. Its Assembly type stays unchanged.");
      if (usedStock) {
        if (Math.abs(asNum(prev[0].cost_price) - asNum(data.cost_price)) > 0.0001) {
          throw new Error("This item has stock history. Change its value with a purchase, return, or stock valuation, not by editing the cost.");
        }
        if (String(prev[0].unit || "") !== unit) throw new Error("This item has stock history. The unit stays as it was.");
        if (String(prev[0].item_kind || "INVENTORY").toUpperCase() !== kind) {
          throw new Error("This item has stock history. The item type stays as it was.");
        }
      }
      if (usedStock) {
        await sql.query(
          `update items set name=$1, sales_description=$2, purchase_description=$3, unit_price=$4, cost_price=$5,
             unit=$6, min_stock=$7, is_service=$8, is_active=$9, item_kind=$10, expense_account=$11, category_id=$12, updated_at=now()
           where id=$13`,
          [
            name, salesName, name, asNum(data.unit_price), asNum(data.cost_price), unit,
            asNum(data.min_stock), isService, data.is_active !== false, kind, expenseAccount || null, cat, id,
          ],
        );
      } else {
        await sql.query(
          `update items set name=$1, sales_description=$2, purchase_description=$3, unit_price=$4, cost_price=$5,
             unit=$6, stock_qty=$7, min_stock=$8, is_service=$9, is_active=$10, item_kind=$11, expense_account=$12, category_id=$13, updated_at=now()
           where id=$14`,
          [
            name, salesName, name, asNum(data.unit_price), asNum(data.cost_price), unit, stockQty,
            asNum(data.min_stock), isService, data.is_active !== false, kind, expenseAccount || null, cat, id,
          ],
        );
      }
      if (String(prev[0].sales_description || "") !== String(salesName || "")) {
        await writeAudit(sql, staff, {
          action: "ITEM_SALES_NAME",
          entityType: "Item",
          entityId: id,
          entityNo: String(prev[0].code || name),
          oldData: { sales_name: prev[0].sales_description || "" },
          newData: { sales_name: salesName || "" },
        });
      }
      await syncBaseUnit(sql, id, unit);
      if (keepItemTaxCode) await sql.query("update items set hsn_code = $1 where id = $2", [itemTaxCode || null, id]);
      await sql.query("update items set is_assembly=$1 where id=$2", [isAssembly,id]);
      return { id };
    }
    if (!categoryId) throw new Error("Category is required");
    const settings = await getSettings(sql);
    const manual = settings.allow_manual_item_code === true && data.override_code === true;
    const newId = nid();
    const insertRow = async (code: string) => {
      await sql.query(
        `insert into items (id, code, name, name_ar, sales_description, purchase_description, unit_price, cost_price, unit, stock_qty, min_stock, is_service, item_type, item_kind, expense_account, category_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          newId, code, name, null, salesName, name,
          asNum(data.unit_price), asNum(data.cost_price), unit, kind === "INVENTORY" && stockQty > 0.0001 ? 0 : stockQty,
          asNum(data.min_stock), isService, "BOTH", kind, expenseAccount || null, categoryId,
        ],
      );
      await sql.query("update items set is_assembly=$1 where id=$2", [isAssembly,newId]);
    };
    let assigned = "";
    if (manual) {
      assigned = String(data.code || "").trim();
      if (!assigned) throw new Error("Enter an item code");
      const clash = await sql.query<{ id: string }>("select id from items where lower(coalesce(code,'')) = lower($1)", [assigned]);
      if (clash[0]) throw new Error("That item code is already used");
      const cats = await sql.query<{ prefix: string; next_no: number }>("select prefix, next_no from inventory_categories where id = $1", [categoryId]);
      const existing = cats[0]
        ? await sql.query<{ code: string }>("select code from items where code ilike $1", [`${String(cats[0].prefix)}-%`])
        : [];
      const preview = cats[0]
        ? formatItemCode(String(cats[0].prefix), chooseItemSequence(String(cats[0].prefix), existing.map((r) => asStr(r.code)), asNum(cats[0].next_no) || 1))
        : "";
      await withTx(sql, async () => {
        await insertRow(assigned);
      });
      await writeAudit(sql, staff, {
        action: "ITEM_CODE_MANUAL",
        entityType: "Item",
        entityId: newId,
        entityNo: assigned,
        oldData: { code: preview },
        newData: { code: assigned },
      });
    } else {
      let saved = false;
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 6 && !saved; attempt++) {
        try {
          assigned = await withTx(sql, async () => {
            const code = await allocateItemCode(sql, categoryId);
            await insertRow(code);
            return code;
          });
          saved = true;
        } catch (e) {
          lastErr = e;
          const msg = e instanceof Error ? e.message : String(e);
          if (!/unique|duplicate/i.test(msg)) throw e;
        }
      }
      if (!saved) throw lastErr instanceof Error ? lastErr : new Error("Could not assign an item code");
    }
    await writeAudit(sql, staff, { action: "CREATE_ITEM", entityType: "Item", entityId: newId, entityNo: assigned || name });
    if (salesName) {
      await writeAudit(sql, staff, {
        action: "ITEM_SALES_NAME",
        entityType: "Item",
        entityId: newId,
        entityNo: assigned || name,
        oldData: { sales_name: "" },
        newData: { sales_name: salesName },
      });
    }
    if (kind === "INVENTORY" && stockQty > 0.0001) {
      try {
        const today = new Date().toISOString().slice(0, 10);
        await applyStockIn(sql, newId, stockQty, asNum(data.cost_price), assigned || name, today, "Opening stock", true, {
          sourceType: "Opening stock",
          sourceId: newId,
        });
        const value = money(stockQty * asNum(data.cost_price));
        if (value > moneyHalfUnit()) {
          await postJournalEntry(sql, {
            date: today,
            voucherType: "JOURNAL",
            narration: `Opening stock — ${name}`,
            sourceType: "Opening stock",
            sourceId: `opening-stock:${newId}`,
            createdBy: staff.user_id,
            lines: [
              { code: "3000", debit: value, credit: 0, narration: `Opening stock — ${name}` },
              { code: "9004", debit: 0, credit: value, narration: `Opening stock — ${name}` },
            ],
          });
        }
      } catch (err) {
        await sql.query("delete from stock_alloc where item_id = $1", [newId]).catch(() => undefined);
        await sql.query("delete from stock_layers where item_id = $1", [newId]).catch(() => undefined);
        await sql.query("delete from stock_movements where item_id = $1", [newId]).catch(() => undefined);
        await sql.query("delete from items where id = $1", [newId]).catch(() => undefined);
        throw err instanceof Error ? err : new Error("Opening stock was not posted. The item was not saved.");
      }
    }
    await syncBaseUnit(sql, newId, unit);
    if (keepItemTaxCode) await sql.query("update items set hsn_code = $1 where id = $2", [itemTaxCode || null, newId]);
    return { id: newId };
  });

export const deleteItem = createServerFn({ method: "POST", name: "masters.deleteItem" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    await requireModule(sql, context.userId, "inventory", "delete");
    const usedInv = await sql.query<{ n: number }>("select count(*)::int as n from invoice_items where item_id = $1", [data.id]);
    const usedPur = await sql.query<{ n: number }>("select count(*)::int as n from purchase_items where item_id = $1", [data.id]);
    const usedMove = await sql.query<{ n: number }>("select count(*)::int as n from stock_movements where item_id = $1", [data.id]);
    if (asNum(usedInv[0]?.n) + asNum(usedPur[0]?.n) + asNum(usedMove[0]?.n) > 0) {
      throw new Error("Item is locked by invoices, bills or stock movements");
    }
    await sql.query("delete from item_units where item_id = $1", [data.id]).catch(() => undefined);
    await sql.query("delete from items where id = $1", [data.id]);
    return { ok: true };
  });

export const listSuppliers = createServerFn({ method: "GET", name: "masters.listSuppliers" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; limit?: number; id?: string; mode?: string }) => {
    const raw = Number(d?.limit);
    return {
      q: String(d?.q ?? ""),
      limit: Number.isInteger(raw) && raw > 0 ? Math.min(raw, 80) : 0,
      id: String(d?.id ?? "").trim(),
      mode: partyListMode(d?.mode),
    };
  })
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "vendors", "view");
    await onceSchema(sql, "party-details", () => ensurePartyDetailTables(sql));
    const q = data.q.trim();
    const params: unknown[] = [];
    let where = "";
    if (q) {
      params.push(`%${q}%`);
      where = `where name ilike $1 or supplier_code ilike $1 or coalesce(phone,'') ilike $1 or coalesce(to_jsonb(suppliers)->>'phone2','') ilike $1 or coalesce(mobile,'') ilike $1 or coalesce(email,'') ilike $1 or coalesce(city,'') ilike $1 or coalesce(address,'') ilike $1`;
    }
    let text = `select * from suppliers ${where} order by name`;
    // Fix 122: same two lists for vendors: 'recent' = vendors that already have a bill, latest bill first; 'owing' = balance not zero.
    if (!q && data.mode && (await smartPartyLists(sql, staff))) {
      text = data.mode === "recent"
        ? RECENT_SUPPLIERS_SQL
        : OWING_SUPPLIERS_SQL;
    }
    if (data.limit) {
      params.push(data.limit);
      text += ` limit $${params.length}`;
    }
    const rows = await sql.query<Record<string, unknown>>(text, params);
    if (data.id && !rows.some((row) => String(row.id) === data.id)) {
      const extra = await sql.query<Record<string, unknown>>("select * from suppliers where id = $1", [data.id]);
      if (extra[0]) rows.unshift(extra[0]);
    }
    return rows.map(mapSupplier);
  });

export const saveSupplier = createServerFn({ method: "POST", name: "masters.saveSupplier" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const id = data.id ? String(data.id) : "";
    await requireModule(sql, context.userId, "vendors", id ? "edit" : "add");
    await ensurePlaces(sql);
    await onceSchema(sql, "party-details", () => ensurePartyDetailTables(sql));
    const details = "party_details" in data ? JSON.stringify(readPartyDetails(data.party_details)) : null;
    const phone2 = "phone2" in data ? String(data.phone2 ?? "").trim() : null;
    const name = String(data.name || "").trim();
    if (!name) throw new Error("Name is required");
    let supplierPlaceId = String(data.place_of_supply_id || "").trim();
    if (supplierPlaceId) {
      const place = await sql.query<{ id: string; is_active: boolean | null }>("select id, is_active from places_of_supply where id = $1", [supplierPlaceId]);
      if (!place[0] || (place[0].is_active != null && !asBool(place[0].is_active))) throw new Error("State is not available");
    }
    const supplierTax = await resolvePartyTax(sql, { taxId: data.trn, placeId: supplierPlaceId });
    const supplierTreatment = partyTreatmentInput(data);
    const supplierTerms = partyTermsInput(data);
    supplierPlaceId = supplierTax.placeId;
    const supplierTrn = supplierTax.taxId;
    const settings = await getSettings(sql);
    const manual = isManualPartyNumbering(settings.vendor_numbering) && Boolean(String(data.supplier_code || "").trim());
    let code = String(data.supplier_code || "").trim();
    if (id) {
      if (!code) code = asStr((await sql.query<Record<string, unknown>>("select supplier_code from suppliers where id = $1", [id]))[0]?.supplier_code);
      if (!code) throw new Error("The selected record is not available");
      await assertPartyCodeFree(sql, "suppliers", "supplier_code", code, id);
    } else if (manual) {
      if (!code) throw new Error("Code and name are required");
      await assertPartyCodeFree(sql, "suppliers", "supplier_code", code);
    } else {
      code = await allocatePartyCode(sql, "suppliers", "supplier_code", name, "V");
    }
    if (id) {
      await writePartyRow(
        async (partyCode) => {
          await sql.query(
            `update suppliers set supplier_code=$1, name=$2, phone=$3, email=$4, address=$5, trn=$6, notes=$7, is_active=$8, city=$10, mobile=$11, party_details=coalesce($12, party_details), phone2=nullif(coalesce($13, phone2), ''), updated_at=now() where id=$9`,
            [partyCode, name, data.phone || null, data.email || null, data.address || null, supplierTrn || null, data.notes || null, data.is_active !== false, id, data.city || null, data.mobile || null, details, phone2],
          );
          if (packMeta("").partyState) await sql.query("update suppliers set place_of_supply_id = $1 where id = $2", [supplierPlaceId || null, id]);
          if (supplierTreatment.send) await sql.query("update suppliers set tax_treatment = $1 where id = $2", [supplierTreatment.value, id]);
          await writePartyTerms(sql, "suppliers", id, supplierTerms);
        },
        code,
        true,
      );
      return { id };
    }
    const newId = nid();
    const savedCode = await writePartyRow(
      async (partyCode) => {
        await sql.query(
          `insert into suppliers (id, supplier_code, name, phone, email, address, trn, notes, city, mobile, party_details, phone2) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [newId, partyCode, name, data.phone || null, data.email || null, data.address || null, supplierTrn || null, data.notes || null, data.city || null, data.mobile || null, details, phone2 || null],
        );
        if (packMeta("").partyState) await sql.query("update suppliers set place_of_supply_id = $1 where id = $2", [supplierPlaceId || null, newId]);
        if (supplierTreatment.send) await sql.query("update suppliers set tax_treatment = $1 where id = $2", [supplierTreatment.value, newId]);
        await writePartyTerms(sql, "suppliers", newId, supplierTerms);
      },
      code,
      manual,
    );
    return { id: newId, supplier_code: savedCode };
  });

export const deleteSupplier = createServerFn({ method: "POST", name: "masters.deleteSupplier" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    await requireModule(sql, context.userId, "vendors", "delete");
    await sql.query("delete from suppliers where id = $1", [data.id]);
    return { ok: true };
  });

export const saveSettings = createServerFn({ method: "POST", name: "masters.saveSettings" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();

    // Fix 683: the Settings screen sends what it showed (_base); refuse a save that would undo a change made meanwhile elsewhere.
    const staleBase = data._base && typeof data._base === "object" ? (data._base as Record<string, unknown>) : null;
    delete data._base;
    // Fix 684: "Reset section to defaults" marks its save so the audit row says so (never used for anything else)
    const resetOf = typeof data._reset === "string" ? data._reset.slice(0, 40) : "";
    delete data._reset;
    const keys = Object.keys(data);
    const taxOnly = keys.length > 0 && keys.every(isTaxSettingKey);
    const staff = await requireModule(sql, context.userId, taxOnly ? "taxSettings" : "settings", "edit");
    const hasTaxFields = keys.some(isTaxSettingKey);
    const proposed = { ...data };
    // Fix 688: changing a tax or e-invoicing setting needs its own tick (an old user keeps what Settings / Company gave them)
    if (!taxOnly && hasTaxFields) {
      const rawRow = (await sql.query<{ row: Record<string, unknown> }>("select to_jsonb(s) as row from settings s where id = 'company'").catch(() => [] as { row: Record<string, unknown> }[]))[0]?.row ?? null;
      const taxChanged = changedTaxKeys(data, rawRow ? (mapSetting(rawRow) as unknown as Record<string, unknown>) : null, rawRow);
      if (taxChanged.length) await requireModule(sql, context.userId, "taxSettings", "edit");
    }
    if ("bill_scan_templates" in data) {
      if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN") throw new Error("Only an administrator can change bill scanning templates.");
      if (typeof data.bill_scan_templates !== "string" || data.bill_scan_templates.length > 150000) throw new Error("Invalid bill scanning templates.");
      data.bill_scan_templates = JSON.stringify(savedBillScanTemplates(data.bill_scan_templates));
    }
    if ("backup_encryption_enabled" in data) {
      const current = await getSettings(sql);
      if (typeof data.backup_encryption_enabled !== "boolean" || data.backup_encryption_enabled !== current.backup_encryption_enabled) throw new Error("Use the Developer backup encryption switch to change this setting.");
    }
    if ("admin_locked_edit_enabled" in data) {
      const current = await getSettings(sql);
      if (typeof data.admin_locked_edit_enabled !== "boolean" || data.admin_locked_edit_enabled !== Boolean(current.admin_locked_edit_enabled)) throw new Error("Use the Developer locked-transaction editing switch to change this permission.");
    }
    if ("admin_journal_edit_enabled" in data) {
      const current = await getSettings(sql);
      if (typeof data.admin_journal_edit_enabled !== "boolean" || data.admin_journal_edit_enabled !== current.admin_journal_edit_enabled) throw new Error("Use the Developer journal editing switch to change this permission.");
    }
    for (const key of ["vendor_name", "copyright_holder", "support_email", "support_phone", "support_website", "branding_password", "brandingPassword"]) {
      if (key in data) throw new Error("Software branding is not changed from company settings.");
    }
    const developerOnly =
      typeof data.module_flags === "string" || typeof data.export_admin_flags === "string" || typeof data.wa_user_enabled === "boolean";
    if (developerOnly && staff.role !== "SUPERADMIN") {
      const current = await sql.query<{ module_flags: string; export_admin_flags: string; wa_user_enabled: boolean | null }>(
        "select module_flags, export_admin_flags, wa_user_enabled from settings where id = 'company'",
      );
      const row = current[0];
      const sameFlags = (next: string, prev: string) => {
        const left = parseFlagMap(next);
        const right = parseFlagMap(prev);
        const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
        for (const key of keys) {
          if ((left[key] !== false) !== (right[key] !== false)) return false;
        }
        return true;
      };
      const flagsChanged = typeof data.module_flags === "string" && !sameFlags(data.module_flags, row?.module_flags || "{}");
      const exportChanged = typeof data.export_admin_flags === "string" && !sameFlags(data.export_admin_flags, row?.export_admin_flags || "{}");
      const waNow = row?.wa_user_enabled == null ? true : Boolean(row.wa_user_enabled);
      const waChanged = typeof data.wa_user_enabled === "boolean" && data.wa_user_enabled !== waNow;
      if (flagsChanged || exportChanged || waChanged) {
        throw new Error("Only Developer can change module switches and Excel export access");
      }
    }
    if (typeof data.smart_party_lists === "boolean" && staff.role !== "ADMIN" && staff.role !== "SUPERADMIN") {
      const nowRow = await sql.query<{ smart_party_lists?: boolean | null }>("select smart_party_lists from settings where id = 'company'").catch(() => []);
      if (data.smart_party_lists !== (nowRow[0]?.smart_party_lists !== false)) throw new Error("Only an administrator can change the smart name lists.");
    }
    if (staff.role !== "SUPERADMIN" && (typeof data.hide_delete_buttons === "boolean" || typeof data.tally_admin_enabled === "boolean")) {
      const current = await sql.query<{ hide_delete_buttons?: boolean; tally_admin_enabled?: boolean }>(
        "select hide_delete_buttons, tally_admin_enabled from settings where id = 'company'",
      );
      const row = current[0];
      const hideNow = Boolean(row?.hide_delete_buttons);
      const tallyNow = Boolean(row?.tally_admin_enabled);
      if (typeof data.hide_delete_buttons === "boolean" && data.hide_delete_buttons !== hideNow) {
        throw new Error("Set by your software provider.");
      }
      if (typeof data.tally_admin_enabled === "boolean" && data.tally_admin_enabled !== tallyNow) {
        throw new Error("Set by your software provider.");
      }
    }
    if ("coh_enabled" in data && (staff.role !== "SUPERADMIN" || typeof data.coh_enabled !== "boolean")) throw new Error("Only Developer can change the COH Excel switch.");
    if (["coh_xlsx_path", "coh_cash_sheet", "coh_pdc_sheet", "coh_target_type", "coh_cash_table", "coh_pdc_table", "coh_layout", "coh_options"].some(key => key in data)) {
      const current = await sql.query<{coh_enabled:boolean}>("select coh_enabled from settings where id='company'");
      if (!cohFeatureOn(current[0]?.coh_enabled, staff.role)) throw new Error("COH Excel is switched off by Developer.");
    }
    if ("coh_layout" in data) {
      const checked = normalizeCohLayout(data.coh_layout);
      if (!checked.ok) throw new Error(checked.error);
      data.coh_layout = cohLayoutToText(checked.layout);
    }
    if ("coh_options" in data) {
      const checkedOptions = normalizeCohOptions(data.coh_options);
      if (!checkedOptions.ok) throw new Error(checkedOptions.error);
      data.coh_options = cohOptionsToText(checkedOptions.options);
    }
    if (["cash_accounts", "coh_xlsx_path", "coh_cash_sheet", "coh_pdc_sheet", "coh_target_type", "coh_cash_table", "coh_pdc_table", "pdc_alert_days"].some((key) => key in data)) {
      let accounts: { code: string; name: string }[];
      try {
        accounts = await sql.query<{ code: string; name: string }>("select code, name from accounts");
      } catch {
        accounts = [];
      }
      const cohError = cohSettingsError({
        cash_accounts: "cash_accounts" in data ? data.cash_accounts : undefined,
        coh_xlsx_path: "coh_xlsx_path" in data ? data.coh_xlsx_path : undefined,
        coh_cash_sheet: "coh_cash_sheet" in data ? data.coh_cash_sheet : undefined,
        coh_pdc_sheet: "coh_pdc_sheet" in data ? data.coh_pdc_sheet : undefined,
        coh_target_type: data.coh_target_type,
        coh_cash_table: data.coh_cash_table,
        coh_pdc_table: data.coh_pdc_table,
        pdc_alert_days: "pdc_alert_days" in data ? data.pdc_alert_days : undefined,
      }, accounts);
      if (cohError) throw new Error(cohError);
    }
    if (["country_code", "tax_regime", "currency_decimals"].some((key) => key in data)) {
      const current = await sql.query<Record<string, unknown>>("select country_code, tax_regime, currency_decimals from settings where id = 'company'").catch(() => []);
      assertCountryUnchanged(current[0], data);
    }
    // Company tax number, state and legal name: a pack with party states checks the number against the state (India: GSTIN).
    let companyState: string | null = null;
    if (packMeta("").partyState && ["vat_trn", "state_code", "legal_name"].some((key) => key in data)) {
      const cur = (await sql.query<{ vat_trn: string | null; state_code: string | null }>("select vat_trn, state_code from settings where id = 'company'").catch(() => []))[0];
      const checked = checkCompanyTax(activeRegime(), {
        taxId: "vat_trn" in data ? data.vat_trn : cur?.vat_trn,
        stateCode: "state_code" in data ? data.state_code : cur?.state_code,
      });
      if (!checked.ok) throw new Error(checked.error);
      if ("vat_trn" in data) data.vat_trn = checked.taxId;
      if ("state_code" in data || checked.stateCode !== String(cur?.state_code || "")) companyState = checked.stateCode;
    }
    // Fix 926: a changed UAE company tax number must be a TRN of 15 digits; empty = not registered
    if ("vat_trn" in data && activeRegime() === "AE") {
      const cur = (await sql.query<{ vat_trn: string | null }>("select vat_trn from settings where id = 'company'"))[0];
      if (!sameSettingValue(data.vat_trn, cur?.vat_trn)) {
        const checked = companyTrn(data.vat_trn);
        if (!checked.ok) throw new Error(checked.error);
        data.vat_trn = checked.trn;
      }
    }
    // Fix 115: the currency is one the program knows (its formal name, decimals and words come from the catalog); invoice decimals 0 to 3
    if (typeof data.currency === "string" && data.currency.trim()) {
      // a currency the books already hold is kept as it is (old books); a new choice must be one of the list
      const heldRows = await sql.query<{ currency: string | null }>("select currency from settings where id = 'company'").catch(() => []);
      const held = String(heldRows[0]?.currency ?? "").trim().toUpperCase();
      const known = knownCurrency(data.currency);
      if (known) data.currency = known;
      else if (held !== data.currency.trim().toUpperCase()) throw new Error("This currency is not in the program's currency list.");
    }
    let invoiceDecimalsValue: number | null | undefined;
    if ("invoice_decimals" in data) {
      const raw = data.invoice_decimals;
      if (raw === null || raw === undefined || raw === "") invoiceDecimalsValue = null;
      else {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0 || n > 3) throw new Error("Decimal places on invoices must be 0, 1, 2 or 3.");
        invoiceDecimalsValue = n;
      }
    }
    const fields = [
      "company_name", "company_short_name", "company_name_ar", "address", "phone", "email", "vat_trn",
      "invoice_prefix", "proforma_prefix", "credit_note_prefix", "purchase_prefix",
      "purchase_order_prefix", "vendor_payment_prefix", "receipt_prefix", "jv_prefix", "cash_accounts", "currency",
      "currency_symbol", "invoice_design", "invoice_title_en", "invoice_title_ar",
      "invoice_text_size", "invoice_accent", "invoice_lang",
      "invoice_company_size", "invoice_title_size", "invoice_print_opts",
      "bank_details", "logo_url", "stamp_url", "signature_url",
      "invoice_pdf_folder", "pdf_root_folder", "software_logo_url", "software_icon_url",
      "invoice_table_header_color", "invoice_table_header_text", "quotation_prefix",
      "debit_note_prefix", "advance_prefix", "payroll_prefix", "emp_payment_prefix", "employee_prefix",
    ] as const;
    if ("employee_prefix" in data) await ensureSettingsColumn(sql, "alter table settings add column if not exists employee_prefix text not null default 'EMP/'");
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const f of fields) {
      if (f in data) {
        params.push(data[f] ?? null);
        sets.push(`${f} = $${params.length}`);
      }
    }
    if (invoiceDecimalsValue !== undefined) {
      params.push(invoiceDecimalsValue);
      sets.push(`invoice_decimals = $${params.length}`);
    }
    if (typeof data.general_arabic === "boolean") {
      // Fix 645: Arabic on General documents (Invoice Design switch)
      await ensureSettingsColumn(sql, "alter table settings add column if not exists general_arabic boolean not null default false");
      params.push(data.general_arabic);
      sets.push(`general_arabic = $${params.length}`);
    }
    if ("currency_symbols_on" in data || "currency_totals_only" in data || "currency_symbol_scale" in data) {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists currency_symbols_on boolean not null default true");
      await ensureSettingsColumn(sql, "alter table settings add column if not exists currency_totals_only boolean not null default false");
      await ensureSettingsColumn(sql, "alter table settings add column if not exists currency_symbol_scale integer not null default 90");
    }
    if ("currency_symbols_on" in data) {
      if (typeof data.currency_symbols_on !== "boolean") throw new Error("Show currency symbols must be on or off.");
      params.push(data.currency_symbols_on);
      sets.push(`currency_symbols_on = $${params.length}`);
    }
    if ("currency_totals_only" in data) {
      if (typeof data.currency_totals_only !== "boolean") throw new Error("Report symbols must be on or off.");
      params.push(data.currency_totals_only);
      sets.push(`currency_totals_only = $${params.length}`);
    }
    if ("currency_symbol_scale" in data) {
      const n = Number(data.currency_symbol_scale);
      if (!Number.isInteger(n) || n < 50 || n > 200) throw new Error("Currency symbol size must be from 50% to 200%.");
      params.push(n);
      sets.push(`currency_symbol_scale = $${params.length}`);
    }
    if (companyState !== null) {
      params.push(companyState || null);
      sets.push(`state_code = $${params.length}`);
    }
    if (packMeta("").partyState && ("city" in data || "pincode" in data)) {
      // Fix 926: only what was sent. The screen sends the changed one alone; the other keeps its value.
      if ("city" in data) {
        params.push(String(data.city ?? "").trim() || null);
        sets.push(`city = $${params.length}`);
      }
      if ("pincode" in data) {
        const pin = checkPostalCode(activeRegime(), data.pincode);
        if (!pin.ok) throw new Error(pin.error);
        params.push(pin.code || null);
        sets.push(`pincode = $${params.length}`);
      }
    }
    if (packMeta("").partyState && typeof data.legal_name === "string") {
      params.push(data.legal_name.trim() || null);
      sets.push(`legal_name = $${params.length}`);
    }
    if (typeof data.vat_rate === "number") {
      params.push(data.vat_rate);
      sets.push(`vat_rate = $${params.length}`);
    }
    if (typeof data.show_stamp_on_pdf === "boolean") {
      params.push(data.show_stamp_on_pdf);
      sets.push(`show_stamp_on_pdf = $${params.length}`);
    }
    if (typeof data.stamp_size_pt === "number" || (typeof data.stamp_size_pt === "string" && data.stamp_size_pt !== "")) {
      const pt = Math.round(Number(data.stamp_size_pt));
      params.push(Number.isFinite(pt) ? Math.max(20, Math.min(200, pt)) : 68);
      sets.push(`stamp_size_pt = $${params.length}`);
    }
    if (typeof data.signature_size_pt === "number" || (typeof data.signature_size_pt === "string" && data.signature_size_pt !== "")) {
      const pt = Math.round(Number(data.signature_size_pt));
      params.push(Number.isFinite(pt) ? Math.max(20, Math.min(200, pt)) : 40);
      sets.push(`signature_size_pt = $${params.length}`);
    }
    if (typeof data.stamp_offset_pt === "number" || (typeof data.stamp_offset_pt === "string" && data.stamp_offset_pt !== "")) {
      const pt = Math.round(Number(data.stamp_offset_pt));
      params.push(Number.isFinite(pt) ? Math.max(-150, Math.min(150, pt)) : 0);
      sets.push(`stamp_offset_pt = $${params.length}`);
    }
    if (typeof data.signature_offset_pt === "number" || (typeof data.signature_offset_pt === "string" && data.signature_offset_pt !== "")) {
      const pt = Math.round(Number(data.signature_offset_pt));
      params.push(Number.isFinite(pt) ? Math.max(-150, Math.min(150, pt)) : 0);
      sets.push(`signature_offset_pt = $${params.length}`);
    }
    if (typeof data.stamp_offset_y_pt === "number" || (typeof data.stamp_offset_y_pt === "string" && data.stamp_offset_y_pt !== "")) {
      const pt = Math.round(Number(data.stamp_offset_y_pt));
      params.push(Number.isFinite(pt) ? Math.max(-100, Math.min(100, pt)) : 0);
      sets.push(`stamp_offset_y_pt = $${params.length}`);
    }
    if (typeof data.signature_offset_y_pt === "number" || (typeof data.signature_offset_y_pt === "string" && data.signature_offset_y_pt !== "")) {
      const pt = Math.round(Number(data.signature_offset_y_pt));
      params.push(Number.isFinite(pt) ? Math.max(-100, Math.min(100, pt)) : 0);
      sets.push(`signature_offset_y_pt = $${params.length}`);
    }
    if (typeof data.negative_stock_warn === "boolean") {
      params.push(data.negative_stock_warn);
      sets.push(`negative_stock_warn = $${params.length}`);
    }
    if (typeof data.negative_stock_block === "boolean") {
      params.push(data.negative_stock_block);
      sets.push(`negative_stock_block = $${params.length}`);
    }
    if (typeof data.price_memory_enabled === "boolean") {
      params.push(data.price_memory_enabled);
      sets.push(`price_memory_enabled = $${params.length}`);
    }
    if (typeof data.module_flags === "string") {
      params.push(data.module_flags || "{}");
      sets.push(`module_flags = $${params.length}`);
    }
    if (typeof data.export_admin_flags === "string") {
      params.push(data.export_admin_flags || "{}");
      sets.push(`export_admin_flags = $${params.length}`);
    }
    if (typeof data.sales_discount_enable === "boolean") {
      params.push(data.sales_discount_enable);
      sets.push(`sales_discount_enable = $${params.length}`);
    }
    if (typeof data.website === "string") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists website text not null default ''", { soft: true });
      params.push(String(data.website).trim().slice(0, 120));
      sets.push(`website = $${params.length}`);
    }
    if (typeof data.bill_scan_templates === "string") {
      params.push(data.bill_scan_templates);
      sets.push(`bill_scan_templates = $${params.length}`);
    }
    if (typeof data.invoice_layout_profiles === "string") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists invoice_layout_profiles text not null default ''", { soft: true });
      const text = String(data.invoice_layout_profiles);
      params.push(text.length > 200_000 ? "" : text);
      sets.push(`invoice_layout_profiles = $${params.length}`);
    }
    if (typeof data.invoice_custom_css === "string") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists invoice_custom_css text not null default ''", { soft: true });
      const { scopeInvoiceCss } = await import("@/lib/invoice-css");
      let layoutId = String(data.invoice_design || "");
      if (!layoutId) {
        const cur = await sql.query<{ invoice_design: string }>("select invoice_design from settings where id = 'company'").catch(() => [] as { invoice_design: string }[]);
        layoutId = String(cur[0]?.invoice_design || "tally");
      }
      const checked = scopeInvoiceCss(data.invoice_custom_css, layoutId);
      if (!checked.ok) throw new Error(`Custom style not saved: ${checked.error}`);
      params.push(String(data.invoice_custom_css));
      sets.push(`invoice_custom_css = $${params.length}`);
    }
    if (typeof data.invoice_custom_layouts === "string") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists invoice_custom_layouts text not null default ''", { soft: true });
      const { parseCustomLayouts, stringifyCustomLayouts } = await import("@/lib/invoice-custom-layouts");
      const { scopeInvoiceCss } = await import("@/lib/invoice-css");
      const list = parseCustomLayouts(data.invoice_custom_layouts);
      for (const item of list) {
        const checked = scopeInvoiceCss(item.profile.invoice_custom_css, item.base);
        if (!checked.ok) throw new Error(`Layout "${item.name}" not saved: ${checked.error}`);
      }
      params.push(stringifyCustomLayouts(list));
      sets.push(`invoice_custom_layouts = $${params.length}`);
    }
    if (typeof data.invoice_design_tools === "string") {
      const { parseDesignTools } = await import("@/lib/design-tools");
      params.push(JSON.stringify(parseDesignTools(data.invoice_design_tools)));
      sets.push(`invoice_design_tools = $${params.length}`);
    }
    if ("report_design" in data) {
      if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN") throw new Error("Only an administrator can change the report design.");
      if (typeof data.report_design !== "string" || data.report_design.length > 60000) throw new Error("Invalid report design.");
      const { normalizeReportDesign, reportDesignToText } = await import("@/lib/report-design");
      params.push(reportDesignToText(normalizeReportDesign(data.report_design)));
      sets.push(`report_design = $${params.length}`);
    }
    let docLayoutsParam = -1;
    if (typeof data.invoice_doc_layouts === "string") {
      docLayoutsParam = params.length;
      const { parseDocLayouts, stringifyDocLayouts } = await import("@/lib/doc-layouts");
      params.push(stringifyDocLayouts(parseDocLayouts(data.invoice_doc_layouts)));
      sets.push(`invoice_doc_layouts = $${params.length}`);
    }
    if (typeof data.invoice_design_presets === "string") {
      const { parsePresets, stringifyPresets } = await import("@/lib/design-tools");
      const { INVOICE_LAYOUTS } = await import("@/lib/invoice-theme");
      const known = new Set<string>(INVOICE_LAYOUTS.map((l) => String(l.id)));
      params.push(stringifyPresets(parsePresets(data.invoice_design_presets, (l) => known.has(l))));
      sets.push(`invoice_design_presets = $${params.length}`);
    }
    if (typeof data.invoice_custom_active === "string") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists invoice_custom_active text not null default ''", { soft: true });
      params.push(/^c[0-9]{1,6}$/.test(data.invoice_custom_active) ? data.invoice_custom_active : "");
      sets.push(`invoice_custom_active = $${params.length}`);
    }
    if (typeof data.invoice_below_paid === "string") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists invoice_below_paid text not null default 'BLOCK'", { soft: true });
      params.push(String(data.invoice_below_paid).toUpperCase() === "CREDIT" ? "CREDIT" : "BLOCK");
      sets.push(`invoice_below_paid = $${params.length}`);
    }
    if (typeof data.purchase_edit_lock === "boolean") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists purchase_edit_lock boolean not null default true");
      params.push(data.purchase_edit_lock);
      sets.push(`purchase_edit_lock = $${params.length}`);
    }
    if (typeof data.round_off_policy === "string") {
      const { ensureRoundOffAccount, ensureRoundOffSchema } = await import("@/lib/round-off-schema");
      const { ROUND_OFF_ACCOUNT, normalizeRoundOffPolicy, validateRoundOffPolicy } = await import("@/lib/round-off");
      await ensureRoundOffSchema(sql);
      const policy = normalizeRoundOffPolicy(data.round_off_policy);
      const problem = validateRoundOffPolicy(policy);
      if (problem) throw new Error(problem);
      // Fix 404: the chosen account must be an active income or expense account (the default 11046 is created if missing).
      await ensureRoundOffAccount(sql, policy.accountCode !== ROUND_OFF_ACCOUNT, policy.accountCode);
      params.push(JSON.stringify(policy));
      sets.push(`round_off_policy = $${params.length}`);
    }
    if (typeof data.gst_export_enabled === "boolean") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists gst_export_enabled boolean", { soft: true });
      params.push(data.gst_export_enabled);
      sets.push(`gst_export_enabled = $${params.length}`);
      if (data.gst_export_enabled) {
        const { ensureForeignPlace } = await import("@/lib/tax/packs/in/export-supply");
        if (usesComponentTax()) await ensureForeignPlace(sql);
      }
    }
    if (typeof data.itc_blocked_enabled === "boolean") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists itc_blocked_enabled boolean", { soft: true });
      params.push(data.itc_blocked_enabled);
      sets.push(`itc_blocked_enabled = $${params.length}`);
    }
    if (typeof data.gst_sez_same_state === "boolean") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists gst_sez_same_state boolean", { soft: true });
      params.push(data.gst_sez_same_state);
      sets.push(`gst_sez_same_state = $${params.length}`);
    }
    if (typeof data.rc_debit_pair === "boolean") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists rc_debit_pair boolean", { soft: true });
      params.push(data.rc_debit_pair);
      sets.push(`rc_debit_pair = $${params.length}`);
    }
    if (typeof data.place_of_supply === "boolean") {
      params.push(data.place_of_supply);
      sets.push(`place_of_supply = $${params.length}`);
    }
    if (typeof data.auto_download_pdf === "boolean") {
      params.push(data.auto_download_pdf);
      sets.push(`auto_download_pdf = $${params.length}`);
    }
    if (typeof data.show_tally2_total_row === "boolean") {
      params.push(data.show_tally2_total_row);
      sets.push(`show_tally2_total_row = $${params.length}`);
    }
    if (typeof data.hide_delete_buttons === "boolean") {
      params.push(data.hide_delete_buttons);
      sets.push(`hide_delete_buttons = $${params.length}`);
    }
    if (typeof data.smart_party_lists === "boolean") {
      params.push(data.smart_party_lists);
      sets.push(`smart_party_lists = $${params.length}`);
    }
    if (typeof data.user_signatures === "boolean") {
      params.push(data.user_signatures);
      sets.push(`user_signatures = $${params.length}`);
    }
    if (typeof data.einvoice_receive_provider === "string") {
      const provider = data.einvoice_receive_provider;
      if (!["", "azdan", "azdan_dev", "wafeq", "wafeq_live"].includes(provider)) throw new Error("Choose a provider that supports supplier invoices.");
      await ensureSettingsColumn(sql, "alter table settings add column if not exists einvoice_receive_provider text");
      params.push(provider || null);
      sets.push(`einvoice_receive_provider = $${params.length}`);
    }
    if (typeof data.einvoice_receive === "boolean") { // Fix 468
      await ensureSettingsColumn(sql, "alter table settings add column if not exists einvoice_receive boolean not null default false");
      params.push(data.einvoice_receive);
      sets.push(`einvoice_receive = $${params.length}`);
    }
    if (typeof data.allow_typed_lines === "boolean") { // Fix 467
      await ensureSettingsColumn(sql, "alter table settings add column if not exists allow_typed_lines boolean not null default true");
      params.push(data.allow_typed_lines);
      sets.push(`allow_typed_lines = $${params.length}`);
    }
    // Fix 936: price lists, repeating invoices, payment reminders, leave and gratuity
    for (const key of ["price_lists_on", "repeat_invoices_on", "reminders_on", "staff_benefits_on"] as const) {
      if (typeof data[key] !== "boolean") continue;
      await ensureSettingsColumn(sql, `alter table settings add column if not exists ${key} boolean not null default false`);
      params.push(data[key]);
      sets.push(`${key} = $${params.length}`);
    }
    for (const [key, start, min] of [["reminder_first_days", 3, 0], ["reminder_again_days", 7, 1]] as const) {
      if (data[key] === undefined) continue;
      const days = Number(data[key]);
      if (!Number.isInteger(days) || days < min || days > 365) throw new Error(`Enter ${min} to 365 days for the reminders.`);
      await ensureSettingsColumn(sql, `alter table settings add column if not exists ${key} integer not null default ${start}`);
      params.push(days);
      sets.push(`${key} = $${params.length}`);
    }
    if (data.reminder_text !== undefined) {
      const words = String(data.reminder_text ?? "").replace(/\r\n?/g, "\n").trim();
      if (words.length > REMINDER_TEXT_MAX) throw new Error(`The reminder can have up to ${REMINDER_TEXT_MAX} letters.`);
      await ensureSettingsColumn(sql, "alter table settings add column if not exists reminder_text text not null default ''");
      params.push(words);
      sets.push(`reminder_text = $${params.length}`);
    }
    if (data.staff_benefits !== undefined) {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists staff_benefits text not null default ''");
      params.push(JSON.stringify(rulesOf(data.staff_benefits, activeRegime(), true)));
      sets.push(`staff_benefits = $${params.length}`);
    }
    // Fix 935: bank reconciliation
    for (const [key, start] of [["bank_recon_on", false], ["bank_auto_on", true], ["bank_protect_on", true]] as const) {
      if (typeof data[key] !== "boolean") continue;
      await ensureSettingsColumn(sql, `alter table settings add column if not exists ${key} boolean not null default ${start}`);
      params.push(data[key]);
      sets.push(`${key} = $${params.length}`);
    }
    if (data.bank_auto_days !== undefined) {
      const days = Number(data.bank_auto_days);
      if (!Number.isInteger(days) || days < 0 || days > 30) throw new Error("Enter 0 to 30 days for the bank dates.");
      await ensureSettingsColumn(sql, "alter table settings add column if not exists bank_auto_days integer not null default 5");
      params.push(days);
      sets.push(`bank_auto_days = $${params.length}`);
    }
    // Fix 934: the credit limit rule
    if (typeof data.credit_limit_rule === "string") {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists credit_limit_rule text not null default 'SHOW'");
      params.push(creditRuleOf(data.credit_limit_rule));
      sets.push(`credit_limit_rule = $${params.length}`);
    }
    for (const key of ["credit_overdue_on", "credit_count_cheques"] as const) {
      if (typeof data[key] !== "boolean") continue;
      await ensureSettingsColumn(sql, `alter table settings add column if not exists ${key} boolean not null default false`);
      params.push(data[key]);
      sets.push(`${key} = $${params.length}`);
    }
    if (data.credit_overdue_days !== undefined) {
      const days = Number(data.credit_overdue_days);
      if (creditOverdueDays(days) !== days) throw new Error("Enter 1 to 999 days for the overdue check.");
      await ensureSettingsColumn(sql, "alter table settings add column if not exists credit_overdue_days integer not null default 60");
      params.push(days);
      sets.push(`credit_overdue_days = $${params.length}`);
    }
    for (const key of ["sale_customer_row", "sale_line_facts"] as const) { // Fix 855
      if (typeof data[key] !== "boolean") continue;
      await ensureSettingsColumn(sql, `alter table settings add column if not exists ${key} boolean not null default true`);
      params.push(data[key]);
      sets.push(`${key} = $${params.length}`);
    }
    if (typeof data.smart_item_lists === "boolean") {
      params.push(data.smart_item_lists);
      sets.push(`smart_item_lists = $${params.length}`);
    }
    if (typeof data.small_balance_settle === "boolean") {
      params.push(data.small_balance_settle);
      sets.push(`small_balance_settle = $${params.length}`);
    }
    if (typeof data.small_balance_limit === "number" && Number.isFinite(data.small_balance_limit)) {
      params.push(smallBalanceLimit(data.small_balance_limit));
      sets.push(`small_balance_limit = $${params.length}`);
    }
    // Fix 262: UAE e-invoicing switch and the seller's trade licence (the type must be one of the Ministry's four)
    if (typeof data.einvoice_enabled === "boolean" && moduleInLicence("einvoiceAE")) { // Fix 277: without the licence module the stored value is left alone
      params.push(data.einvoice_enabled);
      sets.push(`einvoice_enabled = $${params.length}`);
    }
    if (typeof data.gst_einvoice_applicable === "boolean" && moduleInLicence("einvoiceIN")) { // Fix 366: without the licence module the stored value is left alone
      params.push(data.gst_einvoice_applicable);
      sets.push(`gst_einvoice_applicable = $${params.length}`);
    }
    if (typeof data.gst_doc_extras === "boolean") {
      params.push(data.gst_doc_extras);
      sets.push(`gst_doc_extras = $${params.length}`);
    }
    if (data.gst_hsn_min_digits !== undefined && data.gst_hsn_min_digits !== null) {
      const n = Number(data.gst_hsn_min_digits);
      if (![0, 4, 6, 8].includes(n)) throw new Error("HSN / SAC minimum digits must be 0, 4, 6 or 8");
      params.push(n);
      sets.push(`gst_hsn_min_digits = $${params.length}`);
    }
    if (typeof data.quotation_reference_on === "boolean") {
      params.push(data.quotation_reference_on);
      sets.push(`quotation_reference_on = $${params.length}`);
    }
    if (typeof data.einvoice_auto_lock === "boolean") {
      params.push(data.einvoice_auto_lock);
      sets.push(`einvoice_auto_lock = $${params.length}`);
    }
    if (typeof data.einvoice_free_plan === "boolean") {
      params.push(data.einvoice_free_plan);
      sets.push(`einvoice_free_plan = $${params.length}`);
    }
    if (typeof data.trade_license_no === "string") {
      params.push(data.trade_license_no.trim().slice(0, 60));
      sets.push(`trade_license_no = $${params.length}`);
    }
    if (typeof data.trade_license_type === "string") {
      const licenceKind = data.trade_license_type.trim().toUpperCase();
      if (licenceKind && !["TL", "EID", "PAS", "CD"].includes(licenceKind)) throw new Error("Trade licence type must be TL, EID, PAS or CD");
      params.push(licenceKind);
      sets.push(`trade_license_type = $${params.length}`);
    }
    if (typeof data.einvoice_iban === "string") {
      // Fix 266: empty clears it; otherwise it must be a valid IBAN (stored upper case, no spaces)
      const iban = normalizeIban(data.einvoice_iban);
      if (iban) {
        const bad = ibanProblem(iban);
        if (bad) throw new Error(bad);
      }
      params.push(iban);
      sets.push(`einvoice_iban = $${params.length}`);
    }
    if (typeof data.einvoice_exempt_reason === "string") {
      // Fix 629: one of the official exemption reason codes, or empty
      const reason = data.einvoice_exempt_reason.trim().toUpperCase();
      if (reason && !EXEMPTION_REASONS.some((r) => r.code === reason)) throw new Error("Choose an exemption reason from the list");
      params.push(reason || null);
      sets.push(`einvoice_exempt_reason = $${params.length}`);
    }
    if (typeof data.trade_license_authority === "string") {
      params.push(data.trade_license_authority.trim().slice(0, 120));
      sets.push(`trade_license_authority = $${params.length}`);
    }
    if (typeof data.tally_admin_enabled === "boolean") {
      params.push(data.tally_admin_enabled);
      sets.push(`tally_admin_enabled = $${params.length}`);
    }
    if (typeof data.show_import_export === "boolean") {
      params.push(data.show_import_export);
      sets.push(`show_import_export = $${params.length}`);
    }
    if (typeof data.ui_new_window_browser === "boolean") {
      params.push(data.ui_new_window_browser);
      sets.push(`ui_new_window_browser = $${params.length}`);
    }
    if (typeof data.ui_new_window_electron === "boolean") {
      params.push(data.ui_new_window_electron);
      sets.push(`ui_new_window_electron = $${params.length}`);
    }
    if (typeof data.ui_scroll_browser === "boolean") {
      params.push(data.ui_scroll_browser);
      sets.push(`ui_scroll_browser = $${params.length}`);
    }
    if (typeof data.ui_scroll_electron === "boolean") {
      params.push(data.ui_scroll_electron);
      sets.push(`ui_scroll_electron = $${params.length}`);
    }
    if (typeof data.ui_hscroll_browser === "boolean") {
      params.push(data.ui_hscroll_browser);
      sets.push(`ui_hscroll_browser = $${params.length}`);
    }
    if (typeof data.ui_hscroll_electron === "boolean") {
      params.push(data.ui_hscroll_electron);
      sets.push(`ui_hscroll_electron = $${params.length}`);
    }
    if (typeof data.ui_save_delay_sec === "number" || (typeof data.ui_save_delay_sec === "string" && data.ui_save_delay_sec !== "")) {
      const delay = Math.round(Number(data.ui_save_delay_sec));
      params.push(Number.isFinite(delay) ? Math.max(1, Math.min(60, delay)) : 10);
      sets.push(`ui_save_delay_sec = $${params.length}`);
    }
    if (typeof data.ui_calc_enabled === "boolean") {
      params.push(data.ui_calc_enabled);
      sets.push(`ui_calc_enabled = $${params.length}`);
    }
    if (typeof data.ui_calc_size === "string") {
      params.push(data.ui_calc_size === "small" || data.ui_calc_size === "large" ? data.ui_calc_size : "medium");
      sets.push(`ui_calc_size = $${params.length}`);
    }
    for (const key of ["wa_user_enabled", "wa_show_log", "wa_btn_invoice", "wa_btn_receipt", "wa_btn_proforma", "wa_btn_credit_note", "wa_btn_customer", "wa_btn_send_me", "invoice_header_override"] as const) {
      if (typeof data[key] === "boolean") {
        params.push(data[key]);
        sets.push(`${key} = $${params.length}`);
      }
    }
    if (typeof data.invoice_header_pt === "number" || (typeof data.invoice_header_pt === "string" && data.invoice_header_pt !== "")) {
      const pt = Math.round(Number(data.invoice_header_pt));
      params.push(Number.isFinite(pt) ? Math.max(6, Math.min(16, pt)) : 10);
      sets.push(`invoice_header_pt = $${params.length}`);
    }
    if (typeof data.invoice_header_pad === "number" || (typeof data.invoice_header_pad === "string" && data.invoice_header_pad !== "")) {
      const pad = Math.round(Number(data.invoice_header_pad));
      params.push(Number.isFinite(pad) ? Math.max(2, Math.min(15, pad)) : 4);
      sets.push(`invoice_header_pad = $${params.length}`);
    }
    if (typeof data.pdc_alert_days === "number" && Number.isInteger(data.pdc_alert_days)) {
      params.push(Math.max(0, Math.min(366, data.pdc_alert_days)));
      sets.push(`pdc_alert_days = $${params.length}`);
    }
    if (typeof data.coh_enabled === "boolean") {
      params.push(data.coh_enabled); sets.push(`coh_enabled = $${params.length}`);
    }
    for (const f of ["coh_xlsx_path", "coh_cash_sheet", "coh_pdc_sheet", "coh_target_type", "coh_cash_table", "coh_pdc_table", "coh_layout", "coh_options", "backup_folder"] as const) {
      if (f in data) {
        params.push(data[f] ?? "");
        sets.push(`${f} = $${params.length}`);
      }
    }
    if (typeof data.allow_voucher_number_skip === "boolean") {
      params.push(data.allow_voucher_number_skip);
      sets.push(`allow_voucher_number_skip = $${params.length}`);
    }
    if ("receipt_numbering" in data) {
      params.push(/^manual$/i.test(String(data.receipt_numbering)) ? "manual" : "auto");
      sets.push(`receipt_numbering = $${params.length}`);
    }
    if ("vendor_payment_numbering" in data) {
      params.push(/^manual$/i.test(String(data.vendor_payment_numbering)) ? "manual" : "auto");
      sets.push(`vendor_payment_numbering = $${params.length}`);
    }
    if ("customer_numbering" in data) {
      params.push(/^manual$/i.test(String(data.customer_numbering)) ? "manual" : "auto");
      sets.push(`customer_numbering = $${params.length}`);
    }
    if ("vendor_numbering" in data) {
      params.push(/^manual$/i.test(String(data.vendor_numbering)) ? "manual" : "auto");
      sets.push(`vendor_numbering = $${params.length}`);
    }
    if (typeof data.doc_number_widths === "string") {
      const { sanitizeDocWidths } = await import("@/lib/doc-sequence");
      params.push(JSON.stringify(sanitizeDocWidths(data.doc_number_widths)));
      sets.push(`doc_number_widths = $${params.length}`);
    }
    if (typeof data.doc_number_starts === "string") {
      // Fix 929: only a changed start number is checked: one that was good when it was saved stays, although its series has gone on
      const { parseDocStarts, startNumberProblem } = await import("@/lib/doc-sequence");
      const { planDocumentNumber } = await import("./helpers");
      await ensureSettingsColumn(sql, "alter table settings add column if not exists doc_number_starts text not null default '{}'");
      const [held] = await sql.query<{ starts: string | null }>("select doc_number_starts as starts from settings where id = 'company'");
      const before = parseDocStarts(held?.starts);
      const starts = parseDocStarts(data.doc_number_starts);
      for (const [key, n] of Object.entries(starts)) {
        if (before[key] === n) continue;
        const [kind, prefix] = JSON.parse(key) as [string, string];
        const now = await planDocumentNumber(sql, kind, { prefix });
        const problem = startNumberProblem(String(n), now.last, now.lastNo);
        if (problem) throw new Error(problem);
      }
      params.push(JSON.stringify(starts));
      sets.push(`doc_number_starts = $${params.length}`);
    }
    if ("fy_start" in data) { // Fix 926: before, it could be set only when the company was created
      const start = String(data.fy_start ?? "").trim();
      if (start && !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(start)) throw new Error("The financial year start is not a valid date.");
      await ensureSettingsColumn(sql, "alter table settings add column if not exists fy_start text");
      params.push(start || null);
      sets.push(`fy_start = $${params.length}`);
    }
    let numberingNote = "";
    if ("numbering_mode" in data) {
      const mode = String(data.numbering_mode || "").trim().toUpperCase();
      if (mode !== "CONTINUOUS" && mode !== "YEARLY") throw new Error("Numbering system must be Continuous or Yearly.");
      try {
        await ensureSettingsColumn(sql, "alter table settings add column if not exists numbering_mode text default 'CONTINUOUS'");
        await ensureSettingsColumn(sql, "alter table settings add column if not exists fy_start text");
      } catch {
        /* the migration already added the columns */
      }
      const { DOC_SEQUENCES, YEARLY_KINDS, yearlyPrefixError } = await import("@/lib/doc-sequence");
      const prefixFields = [...new Set(DOC_SEQUENCES.filter((spec) => YEARLY_KINDS.includes(spec.kind)).map((spec) => spec.prefixField))];
      let row: Record<string, unknown> | undefined;
      try {
        const rows = await sql.query<Record<string, unknown>>(
          `select numbering_mode, ${prefixFields.join(", ")} from settings where id = 'company'`,
        );
        row = rows[0];
      } catch {
        row = undefined;
      }
      const prev = String(row?.numbering_mode || "CONTINUOUS").toUpperCase() === "YEARLY" ? "YEARLY" : "CONTINUOUS";
      if (mode === "YEARLY") {
        const prefixes: Record<string, unknown> = {};
        for (const spec of DOC_SEQUENCES) {
          if (!YEARLY_KINDS.includes(spec.kind)) continue;
          prefixes[spec.prefixField] = spec.prefixField in data ? data[spec.prefixField] : row?.[spec.prefixField];
        }
        const problem = yearlyPrefixError(prefixes);
        if (problem) throw new Error(problem);
      }
      if (prev !== mode) numberingNote = mode === "YEARLY" ? "Yearly" : "Continuous";
      params.push(mode);
      sets.push(`numbering_mode = $${params.length}`);
    }
    if (typeof data.job_work_enabled === "boolean") {
      if (data.job_work_enabled) {
        const flags = await sql.query<{ module_flags: string; job_work_enabled: boolean }>(
          "select module_flags, job_work_enabled from settings where id = 'company'",
        );
        const { isModuleEnabled } = await import("@/lib/module-flags");
        const developerOn = isModuleEnabled(flags[0]?.module_flags, "jobs");
        const already = flags[0]?.job_work_enabled === true;
        if (!developerOn && !already) throw new Error("Developer has not turned Job Work on");
      }
      params.push(data.job_work_enabled);
      sets.push(`job_work_enabled = $${params.length}`);
    }
    if (typeof data.job_settings === "string") {
      const { parseJobSettings } = await import("@/lib/job-settings");
      const { assertJobSettingAccounts } = await import("@/lib/server/income-accounts");
      const prefs = parseJobSettings(data.job_settings || "{}");
      await assertJobSettingAccounts(sql, prefs);
      params.push(JSON.stringify(prefs));
      sets.push(`job_settings = $${params.length}`);
    }
    if (typeof data.allow_manual_item_code === "boolean") {
      await ensureItemCatalog(sql);
      params.push(data.allow_manual_item_code);
      sets.push(`allow_manual_item_code = $${params.length}`);
    }
    if (typeof data.invoice_top_mm === "number") {
      params.push(Math.max(0, Math.min(40, Math.round(data.invoice_top_mm))));
      sets.push(`invoice_top_mm = $${params.length}`);
    }
    if (!sets.length) return { ok: true };
    sets.push("updated_at = now()");
    // Fix 325: the requested settings and their audit must save together; an old column never permits a subset-only retry.
    await withTx(sql, async () => {
      // Fix 678: read the written columns before and after, and keep one audit row of what really changed.
      const auditCols = settingsColumnsFromSets(sets);
      const readRow = async (lock = false) =>
        (await sql.query<{ row: Record<string, unknown> }>(
          lock ? "select to_jsonb(s) as row from settings s where id = 'company' for update" : "select to_jsonb(s) as row from settings s where id = 'company'",
        ))[0]?.row ?? null;
      const beforeRow = await readRow(true);
      if (!beforeRow) throw new Error("Company settings could not be loaded.");
      const current = staleBase || (!taxOnly && hasTaxFields) ? mapSetting(beforeRow) as unknown as Record<string, unknown> : null;
      if (!taxOnly && hasTaxFields && changedTaxKeys(proposed, current, beforeRow).length) {
        await requireModule(sql, context.userId, "taxSettings", "edit");
      }
      if (staleBase) {
        if (docLayoutsParam >= 0 && "invoice_doc_layouts" in staleBase) {
          const { mergeDocLayoutChanges } = await import("@/lib/doc-layouts");
          params[docLayoutsParam] = mergeDocLayoutChanges(staleBase.invoice_doc_layouts, beforeRow.invoice_doc_layouts, params[docLayoutsParam]);
          delete staleBase.invoice_doc_layouts;
        }
        const stale = staleSettingKeys(staleBase, current, proposed);
        if (stale.length) {
          throw new Error(`Changed in another window or on another PC: ${stale.slice(0, 6).join(", ")}. Reload Settings and review those changes before saving.`);
        }
      }
      await sql.query(`update settings set ${sets.join(", ")} where id = 'company'`, params);
      const change = auditCols.length ? settingsChange(beforeRow, await readRow(), auditCols) : null;
      if (change) {
        await writeAudit(sql, staff, { action: "SETTINGS_CHANGE", entityType: "Settings", entityId: "company", notes: resetOf ? `Reset section to defaults (${resetOf}): ${change.notes}` : change.notes, oldData: change.oldData, newData: change.newData });
      }
      if (typeof data.bill_scan_templates === "string") await writeAudit(sql, staff, { action: "BILL_SCAN_TEMPLATES", entityType: "Settings", notes: "Supplier bill scanning mappings updated" });
      if (companyState) {
        // The company's own state is the usual place of supply: default to it until someone chooses another.
        await ensurePlaces(sql);
        await defaultPlaceFromState(sql, companyState);
      }
      if (numberingNote) {
        await writeAudit(sql, staff, {
          action: "NUMBERING_SYSTEM",
          entityType: "Settings",
          notes: `Numbering system changed to ${numberingNote}`,
        });
      }
    });
    if (typeof data.currency === "string" && data.currency) setCompanyCurrency(data.currency);
    return { ok: true };
  });

export const listStaff = createServerFn({ method: "GET", name: "masters.listStaff" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "users", "view");
    const rows = await sql.query<Record<string, unknown>>("select * from staff_users order by created_at");
    return rows
      .filter((r) => String(r.username || "").toLowerCase() !== "superadmin")
      .map((r) => ({
      id: String(r.id),
      user_id: String(r.user_id),
      username: r.username ? String(r.username) : null,
      name: String(r.name),
      email: r.email ? String(r.email) : null,
      role: String(r.role),
      permissions: String(r.permissions || "{}"),
      is_active: asBool(r.is_active),
    }));
  });

export const updateStaff = createServerFn({ method: "POST", name: "masters.updateStaff" })
  .middleware([authMiddleware])
  .validator((d: { id: string; role?: string; permissions?: string; is_active?: boolean; name?: string; password?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const me = await requireModule(sql, context.userId, "users", "edit");
    if (me.role !== "ADMIN" && me.role !== "SUPERADMIN") throw new Error("Only the administrator can edit users");
    const existing = await sql.query<Record<string, unknown>>("select * from staff_users where id = $1", [data.id]);
    if (!existing[0]) throw new Error("User not found");
    const role = assertStaffRole(data.role || String(existing[0].role || ""));
    // Engine cap (Owner 2026-11-03): switching an inactive user on counts as adding one.
    // The cap counts the user being switched on, unless that user is a SuperAdmin or the person acting is the Developer.
    const reactivating = (data.is_active ?? true) && !asBool(existing[0].is_active) && role !== "SUPERADMIN";
    const capped = reactivating && userCapApplies(me.role);
    if (capped) assertUserRoom(await countActiveStaff(sql, data.id));
    const permissions = data.permissions ?? stringifyPermissions(defaultsForRole(role));
    const passwordHash = data.password ? await hashPassword(data.password) : null;
    if (passwordHash) {
      await sql.query(
        `update staff_users set role=$1, permissions=$2, is_active=$3, name=coalesce($4, name), password_hash=$5, updated_at=now() where id=$6`,
        [role, permissions, data.is_active ?? true, data.name || null, passwordHash, data.id],
      );
    } else {
      await sql.query(
        `update staff_users set role=$1, permissions=$2, is_active=$3, name=coalesce($4, name), updated_at=now() where id=$5`,
        [role, permissions, data.is_active ?? true, data.name || null, data.id],
      );
    }
    if (capped && (await userCapExceeded(sql))) {
      await sql.query("update staff_users set is_active = false, updated_at = now() where id = $1", [data.id]);
      throw new Error(userLimitMessage(activeEngine()));
    }
    return { ok: true };
  });

export const listAudit = createServerFn({ method: "GET", name: "masters.listAudit" })
  .middleware([authMiddleware])
  .validator((d?: { from?: string; to?: string; q?: string; sortBy?: string; sortDir?: string; settingsSummary?: boolean }) => ({
    from: String(d?.from || ""),
    to: String(d?.to || ""),
    q: String(d?.q || "").trim(),
    sortBy: String(d?.sortBy || ""),
    settingsSummary: d?.settingsSummary === true,
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const viewer = await requireModule(sql, context.userId, "logs", "view");
    const from = data.from || "2000-01-01";
    const to = data.to || new Date().toISOString().slice(0, 10);
    if (data.settingsSummary) {
      const rows = await sql.query<Record<string, unknown>>(
        `select id, user_id, user_name, action, entity_type, notes, created_at
           from audit_logs
          where action = 'SETTINGS_CHANGE' and entity_type = 'Settings'
            and ($1::boolean or (coalesce(user_id, '') <> 'superadmin-local'
              and lower(regexp_replace(coalesce(user_name, ''), '[[:space:]]', '', 'g')) <> 'superadmin'))
          order by created_at desc, id asc limit 8`,
        [viewer.role === "SUPERADMIN"],
      );
      const events = rows
        .filter((row) => !auditRowHiddenFrom(row, viewer.role))
        .map((row) => ({
          id: String(row.id),
          userName: String(row.user_name || ""),
          action: "SETTINGS_CHANGE",
          entityType: "Settings",
          entityId: "",
          entityNo: "",
          customerName: "",
          amount: null,
          notes: String(row.notes || ""),
          createdAt: String(row.created_at),
          before: null,
          after: null,
        }));
      return { from, to, activity: events, events, versions: [], chains: [] };
    }
    const q = data.q;
    const like = q ? `%${q}%` : null;
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      date: { sql: "created_at", kind: "date" },
      user: { sql: "user_name", kind: "text" },
      action: { sql: "action", kind: "text" },
      doc: { sql: "entity_no", kind: "doc" },
      amount: { sql: "amount", kind: "number" },
    }, "created_at desc nulls last, id asc");
    let activity: Record<string, unknown>[];
    try {
      activity = await sql.query<Record<string, unknown>>(
        like
          ? `select id, user_id, user_name, action, entity_type, entity_id, entity_no, customer_name, amount, notes, created_at
             from audit_logs
             where created_at::date >= $1 and created_at::date <= $2
               and (action ilike $3 or entity_type ilike $3 or coalesce(entity_no,'') ilike $3 or coalesce(customer_name,'') ilike $3 or coalesce(user_name,'') ilike $3)
             order by ${order} limit 500`
          : `select id, user_id, user_name, action, entity_type, entity_id, entity_no, customer_name, amount, notes, created_at
             from audit_logs
             where created_at::date >= $1 and created_at::date <= $2
             order by ${order} limit 500`,
        like ? [from, to, like] : [from, to],
      );
    } catch {
      activity = await sql.query<Record<string, unknown>>(
        like
          ? `select id, user_id, user_name, action, entity_type, entity_id, entity_no, customer_name, amount, notes, created_at
             from audit_logs
             where created_at::date >= $1 and created_at::date <= $2
               and (action ilike $3 or entity_type ilike $3 or coalesce(entity_no,'') ilike $3 or coalesce(customer_name,'') ilike $3 or coalesce(user_name,'') ilike $3)
             order by ${order} limit 500`
          : `select id, user_id, user_name, action, entity_type, entity_id, entity_no, customer_name, amount, notes, created_at
             from audit_logs
             where created_at::date >= $1 and created_at::date <= $2
             order by ${order} limit 500`,
        like ? [from, to, like] : [from, to],
      );
    }
    const events = activity
      .filter((r) => !auditRowHiddenFrom(r, viewer.role))
      .filter((r) => !isDatabaseAuditRow(String(r.action || ""), String(r.entity_type || "")))
      .map((r) => ({
      id: String(r.id),
      userName: r.user_name ? String(r.user_name) : "",
      action: String(r.action),
      entityType: String(r.entity_type),
      entityId: r.entity_id ? String(r.entity_id) : "",
      entityNo: r.entity_no ? String(r.entity_no) : "",
      customerName: r.customer_name ? String(r.customer_name) : "",
      amount: r.amount == null ? null : asNum(r.amount),
      notes: r.notes ? String(r.notes) : "",
      createdAt: String(r.created_at),
      before: null,
      after: null,
    }));
    const purchaseIds = events.filter((event) => event.entityType === "Purchase" && event.entityId).map((event) => event.entityId);
    if (purchaseIds.length) {
      const labels = await supplierLabelsByPurchaseId(sql, purchaseIds);
      for (const event of events) {
        const label = event.entityType === "Purchase" ? labels.get(event.entityId) : "";
        if (label) event.entityNo = label;
      }
    }
    let journalRows: Record<string, unknown>[];
    try {
      journalRows = await sql.query<Record<string, unknown>>(
        like
          ? `select v.id, v.entry_no, v.voucher_date, v.voucher_type, v.ref_no, v.narration, v.source_type, v.source_id,
                    coalesce(v.reversed_by, '') as reversed_by, coalesce(v.reversal_of, '') as reversal_of,
                    coalesce(v.status, '') as status, coalesce(v.journal_kind, '') as journal_kind,
                    coalesce(v.version, 1) as version, coalesce(v.replacement_of, '') as replacement_of,
                    coalesce(v.replaced_by, '') as replaced_by, coalesce(v.reversal_reason, '') as reversal_reason,
                    coalesce(sum(l.debit),0) as debit,
                    coalesce(max(case when l.account_code in ('2000','5000','1001','1002','1003','1004','1005','1006','5001','2001') then l.debit + l.credit else 0 end), 0) as face
             from vouchers v left join voucher_lines l on l.voucher_id = v.id
             where v.voucher_date >= $1 and v.voucher_date <= $2
               and (v.ref_no ilike $3 or v.narration ilike $3 or coalesce(v.source_type,'') ilike $3 or v.voucher_type ilike $3 or coalesce(v.source_id,'') ilike $3)
             group by v.id order by v.voucher_date desc, v.entry_no desc limit 800`
          : `select v.id, v.entry_no, v.voucher_date, v.voucher_type, v.ref_no, v.narration, v.source_type, v.source_id,
                    coalesce(v.reversed_by, '') as reversed_by, coalesce(v.reversal_of, '') as reversal_of,
                    coalesce(v.status, '') as status, coalesce(v.journal_kind, '') as journal_kind,
                    coalesce(v.version, 1) as version, coalesce(v.replacement_of, '') as replacement_of,
                    coalesce(v.replaced_by, '') as replaced_by, coalesce(v.reversal_reason, '') as reversal_reason,
                    coalesce(sum(l.debit),0) as debit,
                    coalesce(max(case when l.account_code in ('2000','5000','1001','1002','1003','1004','1005','1006','5001','2001') then l.debit + l.credit else 0 end), 0) as face
             from vouchers v left join voucher_lines l on l.voucher_id = v.id
             where v.voucher_date >= $1 and v.voucher_date <= $2
             group by v.id order by v.voucher_date desc, v.entry_no desc limit 800`,
        like ? [from, to, like] : [from, to],
      );
    } catch {
      journalRows = await sql.query<Record<string, unknown>>(
        like
          ? `select v.id, v.entry_no, v.voucher_date, v.voucher_type, v.ref_no, v.narration, v.source_type, v.source_id,
                    coalesce(v.reversed_by, '') as reversed_by, coalesce(v.reversal_of, '') as reversal_of,
                    coalesce(sum(l.debit),0) as debit,
                    coalesce(max(case when l.account_code in ('2000','5000','1001','1002','1003','1004','1005','1006','5001','2001') then l.debit + l.credit else 0 end), 0) as face
             from vouchers v left join voucher_lines l on l.voucher_id = v.id
             where v.voucher_date >= $1 and v.voucher_date <= $2
               and (v.ref_no ilike $3 or v.narration ilike $3 or coalesce(v.source_type,'') ilike $3)
             group by v.id order by v.voucher_date desc, v.entry_no desc limit 800`
          : `select v.id, v.entry_no, v.voucher_date, v.voucher_type, v.ref_no, v.narration, v.source_type, v.source_id,
                    coalesce(v.reversed_by, '') as reversed_by, coalesce(v.reversal_of, '') as reversal_of,
                    coalesce(sum(l.debit),0) as debit,
                    coalesce(max(case when l.account_code in ('2000','5000','1001','1002','1003','1004','1005','1006','5001','2001') then l.debit + l.credit else 0 end), 0) as face
             from vouchers v left join voucher_lines l on l.voucher_id = v.id
             where v.voucher_date >= $1 and v.voucher_date <= $2
             group by v.id order by v.voucher_date desc, v.entry_no desc limit 800`,
        like ? [from, to, like] : [from, to],
      );
    }
    const journals = journalRows.map((r) => {
      const reversalOf = String(r.reversal_of || "");
      const reversedBy = String(r.reversed_by || "");
      const storedKind = String(r.journal_kind || "");
      const kind =
        storedKind ||
        (String(r.voucher_type) === "REVERSAL" || reversalOf ? "REVERSAL" : "ORIGINAL");
      const status = String(r.status || "") || (reversedBy ? "REVERSED" : "POSTED");
      return {
        id: String(r.id),
        entryNo: asNum(r.entry_no),
        date: String(r.voucher_date || "").slice(0, 10),
        type: String(r.voucher_type || ""),
        refNo: r.ref_no ? String(r.ref_no) : "",
        narration: r.narration ? String(r.narration) : "",
        sourceType: r.source_type ? String(r.source_type) : "",
        sourceId: r.source_id ? String(r.source_id) : "",
        amount: asNum(r.face) || asNum(r.debit),
        kind,
        status,
        version: asNum(r.version) || 1,
        reversesJournalId: reversalOf,
        replacementOf: String(r.replacement_of || ""),
        replacedBy: String(r.replaced_by || ""),
        reversalReason: String(r.reversal_reason || ""),
        live: status === "POSTED" && kind !== "REVERSAL" && !reversedBy && !reversalOf,
      };
    });
    const chainMap = new Map<string, typeof journals>();
    for (const j of journals) {
      const key = j.sourceId ? `${j.sourceType}:${j.sourceId}` : `ref:${j.refNo || j.entryNo}`;
      const list = chainMap.get(key) || [];
      list.push(j);
      chainMap.set(key, list);
    }
    const chains = [...chainMap.entries()].map(([key, list]) => {
      list.sort((a, b) => a.entryNo - b.entryNo);
      const current = [...list].reverse().find((j) => j.live) || list[list.length - 1];
      return {
        key,
        refNo: current?.refNo || list[0]?.refNo || "",
        sourceType: list[0]?.sourceType || "",
        sourceId: list[0]?.sourceId || "",
        currentAmount: current?.amount || 0,
        journals: list,
      };
    });
    const docAmt = new Map<string, number>();
    try {
      const docs = await sql.query<{ kind: string; id: string; amt: number }>(
        `select 'Invoice' as kind, id, total_amount as amt from invoices
         union all select 'Receipt', id, amount + coalesce(discount_amount, 0) from receipts
         union all select 'CreditNote', id, amount from credit_notes
         union all select 'Purchase', id, total_amount from purchases
         union all select 'VendorPayment', id, amount + coalesce(discount_amount, 0) from vendor_payments`,
      );
      for (const d of docs) docAmt.set(`${d.kind}:${d.id}`, asNum(d.amt));
    } catch {
      /* older books */
    }
    for (const c of chains) {
      const fromDoc = docAmt.get(`${c.sourceType}:${c.sourceId}`);
      if (fromDoc != null && fromDoc > 0) c.currentAmount = fromDoc;
    }
    const versions = journals
      .filter((j) => !j.live)
      .map((j) => ({
        id: j.id,
        entryNo: j.entryNo,
        date: j.date,
        type: j.type,
        refNo: j.refNo,
        narration: j.narration,
        sourceType: j.sourceType,
        amount: j.amount,
        kind: j.kind === "REVERSAL" ? "Reversal (audit)" : j.status === "REVERSED" ? "Replaced version" : j.kind,
      }));
    return {
      from,
      to,
      activity: events.map((e) => ({
        id: e.id,
        userName: e.userName,
        action: e.action,
        entityType: e.entityType,
        entityNo: e.entityNo,
        customerName: e.customerName,
        amount: e.amount,
        notes: e.notes,
        createdAt: e.createdAt,
      })),
      events,
      versions,
      chains,
    };
  });

export const exportTable = createServerFn({ method: "GET", name: "masters.exportTable" })
  .middleware([authMiddleware])
  .validator((d: { table: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const table = data.table;
    const screens: ExportScreen[] = ["customers", "vendors", "inventory", "accounts"];
    if (!screens.includes(table as ExportScreen)) throw new Error("Unknown export");
    const screen = table as ExportScreen;
    const staff = await ensureStaff(sql, context.userId);
    const settings = staff.role === "ADMIN" ? await getSettings(sql) : null;
    const block = masterExportBlock(staff.role, staff.is_active !== false, settings?.export_admin_flags, screen);
    if (block === "pin") await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    else if (block) throw new Error(block);
    if (table === "customers") {
      const rows = await sql.query<Record<string, unknown>>("select customer_code, name, phone1, phone2, email, address, trn, balance from customers order by name");
      return { headers: ["customer_code", "name", "phone1", "phone2", "email", "address", "trn", "balance"], rows: rows.map((r) => Object.values(r).map((v) => v ?? "")) };
    }
    if (table === "vendors") {
      const rows = await sql.query<Record<string, unknown>>("select supplier_code, name, phone, email, address, trn, balance from suppliers order by name");
      return { headers: ["supplier_code", "name", "phone", "email", "address", "trn", "balance"], rows: rows.map((r) => Object.values(r).map((v) => v ?? "")) };
    }
    if (table === "inventory") {
      const rows = await sql.query<Record<string, unknown>>("select code, name, unit_price, cost_price, unit, stock_qty, min_stock, item_type from items order by name");
      return { headers: ["code", "name", "unit_price", "cost_price", "unit", "stock_qty", "min_stock", "item_type"], rows: rows.map((r) => Object.values(r).map((v) => v ?? "")) };
    }
    if (table === "accounts") {
      const rows = await sql.query<Record<string, unknown>>("select code, name, type, is_system from accounts order by code");
      return { headers: ["code", "name", "type", "is_system"], rows: rows.map((r) => Object.values(r).map((v) => v ?? "")) };
    }
    throw new Error("Unknown export");
  });

export const logSecurityEvent = createServerFn({ method: "POST", name: "masters.logSecurityEvent" })
  .middleware([authMiddleware])
  .validator((d: { action: string; notes?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can record this change");
    const action = String(data.action || "").trim();
    if (action !== "CHANGE_RESTORE_PASSWORD" && action !== "CHANGE_HI_SEC_PIN" && action !== "SUPERADMIN_PASSWORD_CHANGE") {
      throw new Error("Unknown security event");
    }
    await writeAudit(sql, staff, {
      action,
      entityType: "Developer",
      entityId: action === "CHANGE_HI_SEC_PIN" ? "hi-sec" : action === "SUPERADMIN_PASSWORD_CHANGE" ? "superadmin" : "restore-password",
      notes: String(data.notes || "Changed").slice(0, 200),
    });
    return { ok: true };
  });

export type { ModuleKey };

