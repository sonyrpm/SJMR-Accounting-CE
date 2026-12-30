import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asNum, asStr } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { requireModule, writeAudit, ensureStaff } from "@/lib/staff";
import { isChequeMethod, isPdcCashAccount } from "@/lib/cheque-desc";
import { isPdcHoldingAccount } from "@/lib/pdc-accounts";
import {
  asPrinterPaper,
  asPageUnit,
  asPrintStartSide,
  canonicalCrossing,
  emptyChequeTemplate,
  parseChequeFields,
  type ChequeOrientation,
  type ChequeTemplate,
  type ChequeWordsStyle,
} from "@/lib/cheque-print";

function asOrientation(v: unknown): ChequeOrientation {
  return String(v || "").toLowerCase() === "portrait" ? "portrait" : "landscape";
}

function asWordsStyle(v: unknown): ChequeWordsStyle {
  return String(v || "").toUpperCase() === "US" ? "US" : "UK";
}

function mapTemplate(row: Record<string, unknown>): ChequeTemplate {
  const font = asStr(row.font_family) || "Noto Sans";
  return {
    id: asStr(row.id),
    name: asStr(row.name),
    bankAccountCode: asStr(row.bank_account_code),
    orientation: asOrientation(row.orientation),
    feedOrientation: asOrientation(row.feed_orientation || row.orientation),
    printerPaper: asPrinterPaper(row.printer_paper),
    pageUnit: asPageUnit(row.page_unit),
    paperSource: asStr(row.paper_source) || "Manual Feed",
    printStartSide: asPrintStartSide(row.print_start_side),
    pageWidthMm: asNum(row.page_width_mm) || 190,
    pageHeightMm: asNum(row.page_height_mm) || 85,
    shiftRightMm: asNum(row.shift_right_mm),
    shiftDownMm: asNum(row.shift_down_mm),
    widthExtendMm: asNum(row.width_extend_mm),
    fields: parseChequeFields(row.fields_json, font),
    payeePrefix: asStr(row.payee_prefix),
    payeeSuffix: asStr(row.payee_suffix),
    payeeWrap: asBool(row.payee_wrap),
    amountPrefix: asStr(row.amount_prefix),
    amountSuffix: asStr(row.amount_suffix),
    amountNoTrailingZeros: asBool(row.amount_no_trailing_zeros),
    wordsPrefix: asStr(row.words_prefix),
    wordsSuffix: asStr(row.words_suffix),
    wordsCaps: asBool(row.words_caps),
    wordsWrapMm: asNum(row.words_wrap_mm),
    wordsFit: String(row.words_fit || "").toLowerCase() === "shrink" ? "shrink" : "wrap",
    wordsLineHeight: asNum(row.words_line_height) || 1.25,
    crossing: canonicalCrossing(asStr(row.crossing) || "A/C Payee Only"),
    wordsStyle: asWordsStyle(row.words_style),
    dateFormat: asStr(row.date_format) || "DD/MM/YYYY",
    payeeRtl: asBool(row.payee_rtl),
    fontFamily: font,
  };
}

async function requirePaymentPrint(sql: Awaited<ReturnType<typeof appSql>>, userId: string) {
  try {
    return await requireModule(sql, userId, "vendorPayments", "add");
  } catch {
    return requireModule(sql, userId, "vendorPayments", "edit");
  }
}

async function loadTemplates(sql: Awaited<ReturnType<typeof appSql>>): Promise<ChequeTemplate[]> {
  try {
    const rows = await sql.query<Record<string, unknown>>("select * from cheque_templates order by name");
    return rows.map(mapTemplate);
  } catch {
    return [];
  }
}

async function resolveChequeBankCode(sql: Awaited<ReturnType<typeof appSql>>, cashAccount?: string | null) {
  const label = String(cashAccount || "").trim().toLowerCase();
  if (!label || isPdcCashAccount(label)) return "";
  if (/wio/.test(label)) return "1006";
  if (/adcb|unb/.test(label)) return "1001";
  if (/petty/.test(label)) return "1004";
  const found = await sql.query<{ code: string; name: string; type: string; report_group: string | null; account_kind: string | null }>(
    `select code, name, type, report_group, account_kind from accounts where is_active = true and (lower(name) like $1 or lower(code) = $2) order by code limit 1`,
    [`%${label}%`, label],
  ).catch(() => [] as Array<{ code: string; name: string; type: string; report_group: string | null; account_kind: string | null }>);
  const hit = found[0];
  if (!hit?.code) return "";
  if (hit.code === "1005" || hit.code === "6003" || isPdcHoldingAccount({
    code: hit.code,
    name: hit.name,
    type: hit.type,
    reportGroup: hit.report_group || "",
    accountKind: hit.account_kind || "",
  })) return "";
  return hit.code;
}

function pickTemplate(templates: ChequeTemplate[], bankCode: string, accountTemplateId: string, preferredId?: string) {
  if (preferredId) {
    const hit = templates.find((t) => t.id === preferredId);
    if (hit) return hit;
  }
  if (accountTemplateId) {
    const hit = templates.find((t) => t.id === accountTemplateId);
    if (hit) return hit;
  }
  if (bankCode) {
    const hit = templates.find((t) => t.bankAccountCode === bankCode);
    if (hit) return hit;
  }
  return templates[0] || emptyChequeTemplate();
}

export const listChequeTemplates = createServerFn({ method: "GET", name: "cheque-print.listChequeTemplates" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    try {
      await requireModule(sql, context.userId, "chequePrint", "view");
    } catch {
      try {
        await requireModule(sql, context.userId, "accounts", "view");
      } catch {
        await requirePaymentPrint(sql, context.userId);
      }
    }
    const templates = await loadTemplates(sql);
    const banks = await sql.query<{ code: string; name: string }>(
      `select code, name from accounts where is_active = true and type = 'ASSET' and code like '100%' order by code`,
    ).catch(() => [] as Array<{ code: string; name: string }>);
    return {
      templates,
      banks: banks.filter((b) => b.code !== "1005"),
    };
  });

async function writeChequeTemplate(
  sql: Awaited<ReturnType<typeof appSql>>,
  staff: Awaited<ReturnType<typeof ensureStaff>>,
  data: ChequeTemplate,
) {
  const id = data.id || nid();
  const fieldsJson = JSON.stringify(parseChequeFields(data.fields || {}, String(data.fontFamily || "Noto Sans")));
  const existing = data.id
    ? await sql.query<{ id: string }>("select id from cheque_templates where id = $1", [id])
    : [];
    const params = [
      id,
      String(data.name || "").trim() || "Cheque template",
      String(data.bankAccountCode || "").trim(),
      asOrientation(data.feedOrientation || data.orientation),
      Math.max(40, Math.min(320, Number(data.pageWidthMm) || 190)),
      Math.max(30, Math.min(220, Number(data.pageHeightMm) || 85)),
      Number(data.shiftRightMm) || 0,
      Number(data.shiftDownMm) || 0,
      Math.max(0, Number(data.widthExtendMm) || 0),
      fieldsJson,
      String(data.payeePrefix ?? "**"),
      String(data.payeeSuffix ?? "**"),
      Boolean(data.payeeWrap),
      String(data.amountPrefix ?? "**"),
      String(data.amountSuffix ?? "**"),
      Boolean(data.amountNoTrailingZeros),
      String(data.wordsPrefix ?? "**"),
      String(data.wordsSuffix ?? "**"),
      Boolean(data.wordsCaps),
      canonicalCrossing(String(data.crossing || "A/C Payee Only")),
      asWordsStyle(data.wordsStyle),
      String(data.dateFormat || "DD/MM/YYYY"),
      Boolean(data.payeeRtl),
      String(data.fontFamily || "Noto Sans"),
      asOrientation(data.feedOrientation || data.orientation),
      String(data.paperSource || "Manual Feed"),
      Math.max(0, Number(data.wordsWrapMm) || 0),
      String(data.wordsFit || "").toLowerCase() === "shrink" ? "shrink" : "wrap",
      Math.max(0.9, Math.min(2.4, Number(data.wordsLineHeight) || 1.25)),
      asPrinterPaper(data.printerPaper),
      asPageUnit(data.pageUnit),
      asPrintStartSide(data.printStartSide),
    ];
    if (existing[0]) {
      await sql.query(
        `update cheque_templates set
          name=$2, bank_account_code=$3, orientation=$4, page_width_mm=$5, page_height_mm=$6,
          shift_right_mm=$7, shift_down_mm=$8, width_extend_mm=$9, fields_json=$10,
          payee_prefix=$11, payee_suffix=$12, payee_wrap=$13, amount_prefix=$14, amount_suffix=$15,
          amount_no_trailing_zeros=$16, words_prefix=$17, words_suffix=$18, words_caps=$19,
          crossing=$20, words_style=$21, date_format=$22, payee_rtl=$23, font_family=$24,
          feed_orientation=$25, paper_source=$26, words_wrap_mm=$27,
          words_fit=$28, words_line_height=$29, printer_paper=$30, page_unit=$31, print_start_side=$32, updated_at=now()
         where id=$1`,
        params,
      );
    } else {
      await sql.query(
        `insert into cheque_templates (
          id, name, bank_account_code, orientation, page_width_mm, page_height_mm,
          shift_right_mm, shift_down_mm, width_extend_mm, fields_json,
          payee_prefix, payee_suffix, payee_wrap, amount_prefix, amount_suffix,
          amount_no_trailing_zeros, words_prefix, words_suffix, words_caps,
          crossing, words_style, date_format, payee_rtl, font_family,
          feed_orientation, paper_source, words_wrap_mm, words_fit, words_line_height, printer_paper, page_unit, print_start_side
        ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32)`,
        params,
      );
    }
    if (data.bankAccountCode) {
      await sql.query("update accounts set cheque_template_id = $1 where code = $2", [id, data.bankAccountCode]).catch(() => undefined);
    }
    await writeAudit(sql, staff, {
      action: existing[0] ? "UPDATE_CHEQUE_TEMPLATE" : "CREATE_CHEQUE_TEMPLATE",
      entityType: "ChequeTemplate",
      entityId: id,
      entityNo: String(data.name || id),
    });
    return { id };
}

export const saveChequeTemplate = createServerFn({ method: "POST", name: "cheque-print.saveChequeTemplate" })
  .middleware([authMiddleware])
  .validator((d: ChequeTemplate) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "chequePrint", "edit");
    return writeChequeTemplate(sql, staff, data);
  });

export const deleteChequeTemplate = createServerFn({ method: "POST", name: "cheque-print.deleteChequeTemplate" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "chequePrint", "edit");
    await sql.query("update accounts set cheque_template_id = null where cheque_template_id = $1", [data.id]).catch(() => undefined);
    await sql.query("delete from cheque_templates where id = $1", [data.id]);
    await writeAudit(sql, staff, {
      action: "DELETE_CHEQUE_TEMPLATE",
      entityType: "ChequeTemplate",
      entityId: data.id,
    });
    return { ok: true };
  });

export const loadChequePrint = createServerFn({ method: "GET", name: "cheque-print.loadChequePrint" })
  .middleware([authMiddleware])
  .validator((d: { paymentId?: string; templateId?: string; sample?: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    if (data.sample || !data.paymentId) {
      try {
        await requireModule(sql, context.userId, "chequePrint", "view");
      } catch {
        try {
          await requireModule(sql, context.userId, "accounts", "view");
        } catch {
          await requirePaymentPrint(sql, context.userId);
        }
      }
      let templates = await loadTemplates(sql);
      const tpl = pickTemplate(templates, "", "", data.templateId);
      if (!templates.some((t) => t.id === tpl.id)) templates = [tpl, ...templates];
      return {
        sample: true,
        templates,
        templateId: tpl.id,
        payment: null as null,
        values: {
          date: new Date().toISOString().slice(0, 10),
          payee: "Test Vendor LLC",
          amount: 3434.44,
          memo: "",
          chequeNo: "000000",
        },
      };
    }
    await requirePaymentPrint(sql, context.userId);
    const templates = await loadTemplates(sql);
    const rows = await sql.query<Record<string, unknown>>(
      `select p.*, coalesce(s.name, p.description, p.notes, p.pdc_offset_code) as party_name
       from vendor_payments p left join suppliers s on s.id = p.supplier_id
       where p.id = $1`,
      [data.paymentId],
    );
    const r = rows[0];
    if (!r) throw new Error("Payment not found");
    if (!isChequeMethod(asStr(r.payment_method))) throw new Error("Print Cheque is only for PDC payments");
    const cashAccount = asStr(r.cash_account);
    const bankCode = await resolveChequeBankCode(sql, cashAccount);
    let accountTemplateId = "";
    if (bankCode) {
      const acc = await sql.query<{ cheque_template_id: string | null }>(
        "select cheque_template_id from accounts where code = $1",
        [bankCode],
      ).catch(() => [] as Array<{ cheque_template_id: string | null }>);
      accountTemplateId = asStr(acc[0]?.cheque_template_id);
    }
    const tpl = pickTemplate(templates, bankCode, accountTemplateId, data.templateId);
    return {
      sample: false,
      templates,
      templateId: tpl.id,
      payment: {
        id: asStr(r.id),
        paymentNo: asStr(r.payment_no),
        cashAccount,
        bankCode,
        status: asStr(r.pdc_status) || "PENDING",
        chequePrintedAt: r.cheque_printed_at ? String(r.cheque_printed_at) : "",
      },
      values: {
        date: asStr(r.cheque_date || r.payment_date).slice(0, 10),
        payee: asStr(r.party_name) || asStr(r.description) || asStr(r.payment_no),
        amount: asNum(r.amount),
        memo: asStr(r.payment_no),
        chequeNo: asStr(r.cheque_no),
      },
    };
  });

export const markChequePrinted = createServerFn({ method: "POST", name: "cheque-print.markChequePrinted" })
  .middleware([authMiddleware])
  .validator((d: { paymentId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requirePaymentPrint(sql, context.userId);
    const rows = await sql.query<Record<string, unknown>>(
      "select id, payment_no, payment_method, pdc_status, amount from vendor_payments where id = $1",
      [data.paymentId],
    );
    if (!rows[0]) throw new Error("Payment not found");
    if (!isChequeMethod(asStr(rows[0].payment_method))) throw new Error("Not a PDC payment");
    await sql.query("update vendor_payments set cheque_printed_at = now() where id = $1", [data.paymentId]);
    await writeAudit(sql, staff, {
      action: "CHEQUE_PRINTED",
      entityType: "VendorPayment",
      entityId: data.paymentId,
      entityNo: asStr(rows[0].payment_no),
      amount: asNum(rows[0].amount),
      notes: `Physical cheque printed. PDC status remains ${asStr(rows[0].pdc_status) || "PENDING"}`,
    });
    return { ok: true, printedAt: new Date().toISOString() };
  });

export const exportChequeTemplateFile = createServerFn({ method: "GET", name: "cheque-print.exportChequeTemplateFile" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (staff.role !== "SUPERADMIN") throw new Error("Only Developer can export a cheque template");
    const templates = await loadTemplates(sql);
    const tpl = templates.find((t) => t.id === data.id);
    if (!tpl) throw new Error("Select a saved template first");
    const copy = { ...tpl, id: "" };
    const safe = String(tpl.name || "cheque-template").replace(/[^\w.-]+/g, "_");
    return {
      filename: `${safe}.json`,
      json: JSON.stringify({ kind: "sjmr-cheque-template", version: 1, template: copy }, null, 2),
    };
  });

export const importChequeTemplateFile = createServerFn({ method: "POST", name: "cheque-print.importChequeTemplateFile" })
  .middleware([authMiddleware])
  .validator((d: { json: string; overwrite?: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    let staff: Awaited<ReturnType<typeof ensureStaff>>;
    try {
      staff = await requireModule(sql, context.userId, "chequePrint", "view");
    } catch {
      staff = await requireModule(sql, context.userId, "settings", "view");
    }
    let parsed: { kind?: string; template?: ChequeTemplate };
    try {
      parsed = JSON.parse(String(data.json || "")) as { kind?: string; template?: ChequeTemplate };
    } catch {
      throw new Error("That file is not a cheque template");
    }
    const template = parsed.template;
    if (!template || parsed.kind !== "sjmr-cheque-template" || !template.fields) {
      throw new Error("That file is not a cheque template");
    }
    const name = String(template.name || "").trim();
    if (!name) throw new Error("Template name is missing");
    const existing = await sql.query<{ id: string }>("select id from cheque_templates where lower(name) = lower($1) limit 1", [name]);
    if (existing[0] && !data.overwrite) return { needsConfirm: true as const, name };
    const saved = await writeChequeTemplate(sql, staff, {
      ...template,
      name,
      id: existing[0] ? asStr(existing[0].id) : "",
    });
    return { needsConfirm: false as const, id: saved.id, name };
  });
