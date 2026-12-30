import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import { DOC_SEQUENCES, formatDocSequence, normalizeWidth, specForKind, voucherSkipKey, VOUCHER_NUMBER_SETTINGS } from "@/lib/doc-sequence";
import { planDocumentNumber } from "./helpers";
import { requireActiveStaff, requireModule, writeAudit } from "@/lib/staff";
import { isManualNumbering } from "@/lib/voucher-no";

export const previewDocumentNumbers = createServerFn({ method: "POST", name: "doc-numbers.previewDocumentNumbers" })
  .middleware([authMiddleware])
  .validator((d?: { drafts?: Array<{ kind?: string; prefix?: string; width?: unknown }>; numberingMode?: string; fyStart?: string; starts?: string }) => ({
    drafts: Array.isArray(d?.drafts) ? d!.drafts.slice(0, 20) : [],
    numberingMode: d?.numberingMode == null ? undefined : String(d.numberingMode),
    fyStart: d?.fyStart == null ? undefined : String(d.fyStart),
    starts: d?.starts == null ? undefined : String(d.starts),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireActiveStaff(sql, context.userId);
    const drafts = new Map(data.drafts.filter((row) => row && specForKind(String(row.kind || ""))).map((row) => [String(row.kind), row]));
    const rows = [];
    for (const spec of DOC_SEQUENCES) {
      const draft = drafts.get(spec.kind);
      const planned = await planDocumentNumber(sql, spec.kind, {
        ...(draft
          ? { prefix: draft.prefix == null ? undefined : String(draft.prefix), width: normalizeWidth(draft.width) }
          : {}),
        ...(data.numberingMode != null ? { numberingMode: data.numberingMode } : {}),
        ...(data.fyStart != null ? { fyStart: data.fyStart } : {}),
        ...(data.starts != null ? { starts: data.starts } : {}),
      });
      rows.push({
        kind: spec.kind,
        label: spec.label,
        next: planned.no,
        warning: planned.warning,
        widthUsed: planned.widthUsed,
        prefix: planned.prefix,
        start: planned.start,
        last: planned.last,
        lastNo: planned.lastNo,
      });
    }
    return { rows };
  });

export const previewNextNumber = createServerFn({ method: "GET", name: "doc-numbers.previewNextNumber" })
  .middleware([authMiddleware])
  .validator((d?: { kind?: string; docDate?: string }) => ({
    kind: String(d?.kind || ""),
    docDate: typeof d?.docDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.docDate) ? d.docDate : undefined,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireActiveStaff(sql, context.userId);
    if (!specForKind(data.kind)) return { no: "", warning: "" };
    const planned = await planDocumentNumber(sql, data.kind, { docDate: data.docDate });
    return { no: planned.no, warning: planned.warning };
  });

export const skipNextVoucherNumber = createServerFn({ method: "POST", name: "doc-numbers.skipNextVoucherNumber" })
  .middleware([authMiddleware])
  .validator((d: { kind: string; docDate: string; expectedNo: string }) => {
    const kind = d?.kind;
    if (kind !== "receipt" && kind !== "vendorPayment") throw new Error("Choose a receipt or payment voucher.");
    if (typeof d.docDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.docDate)) throw new Error("Choose a document date first.");
    if (typeof d.expectedNo !== "string" || !d.expectedNo) throw new Error("The next voucher number is unavailable.");
    return { kind, docDate: d.docDate, expectedNo: d.expectedNo } as const;
  })
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const voucher = VOUCHER_NUMBER_SETTINGS[data.kind];
    const staff = await requireModule(sql, context.userId, voucher.module, "add");
    return withTx(sql, async () => {
      const [settings] = await sql.query<{ allow_voucher_number_skip: boolean; mode: string }>(
        `select allow_voucher_number_skip, ${voucher.modeField} as mode from settings where id = 'company' for update`,
      );
      if (settings?.allow_voucher_number_skip !== true) throw new Error("Allow skipping RV and PV numbers in Settings > Numbers & prefixes first.");
      if (isManualNumbering(settings.mode)) throw new Error("Skipping a number requires automatic voucher numbering.");

      const current = await planDocumentNumber(sql, data.kind, { docDate: data.docDate });
      if (current.no !== data.expectedNo) {
        return { no: current.no, warning: current.warning, skipped: "" };
      }

      const no = formatDocSequence(current.prefix, current.next + 1, current.widthUsed);
      await sql.query(
        "update settings set voucher_number_skips = coalesce(voucher_number_skips, '{}'::jsonb) || jsonb_build_object($1::text, $2::bigint) where id = 'company'",
        [voucherSkipKey(data.kind, current.prefix), current.next],
      );
      await writeAudit(sql, staff, {
        action: "SKIP_VOUCHER_NUMBER",
        entityType: data.kind === "receipt" ? "Receipt" : "VendorPayment",
        entityNo: current.no,
        notes: `Skipped in automatic numbering. Next number: ${no}.`,
        newData: { next: no, documentDate: data.docDate },
      });
      return { no, warning: current.warning, skipped: current.no };
    });
  });
