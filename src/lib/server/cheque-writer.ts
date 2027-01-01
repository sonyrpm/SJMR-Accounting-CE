import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { knownAccountKind } from "@/lib/account-kind";
import { BANK_LAYOUTS } from "@/lib/cheque-bank-layouts";
import {
  cleanPayeeList,
  engineRequest,
  validateCalibration,
  type Calibration,
  type WriterConfig,
  type WriterRequest,
  type WriterBank,
  type EnginePreviewData,
  type EnginePrinter,
  type NativeLayout,
} from "@/lib/cheque-writer-model";
import { checkTemplateSettings, type TemplateSaved } from "@/lib/template-settings";
type Sql = Awaited<ReturnType<typeof appSql>>;
function engine() {
  const host = (
    globalThis as {
      __sjmrFnHost?: () => { chequeEngine?: (action: string, input?: unknown) => Promise<unknown> };
    }
  ).__sjmrFnHost?.();
  if (typeof window !== "undefined" || !host?.chequeEngine)
    throw new Error(
      "Cheque printing needs the updated books server on the main PC. No local books changes were made.",
    );
  return host.chequeEngine;
}
async function stored(sql: Sql) {
  const rows = await sql.query<{ config: string }>(
    "select config from cheque_writer_settings where id='designs'",
  );
  const raw = rows[0]?.config || "";
  const config = raw
    ? (JSON.parse(raw) as WriterConfig)
    : { version: 1 as const, revision: 0, layouts: structuredClone(BANK_LAYOUTS), banks: {} };
  if (config.version !== 1)
    throw new Error("Unsupported cheque design settings. Update the program.");
  return { raw, config };
}
async function banks(sql: Sql): Promise<WriterBank[]> {
  const rows = await sql.query<{
    id: string;
    code: string;
    name: string;
    bank_no: string;
    type: string;
    account_kind: string;
  }>(
    "select id,code,name,bank_no,type,account_kind from accounts where is_active=true order by code",
  );
  return rows
    .filter((row) => (row.account_kind || knownAccountKind(row.code, row.type)) === "bank")
    .map((row) => ({ id: row.id, code: row.code, name: row.name, bankNo: row.bank_no || "" }));
}
function bounded(data: unknown) {
  if (!data || typeof data !== "object" || JSON.stringify(data).length > 20 * 1024 * 1024)
    throw new Error("Choose a cheque design under 20 MB.");
}
async function requirePrintAccess(sql: Sql, userId: string) {
  await requireModule(sql, userId, "chequePrint", "view");
  try {
    await requireModule(sql, userId, "vendorPayments", "add");
  } catch {
    await requireModule(sql, userId, "vendorPayments", "edit");
  }
}
async function request(data: WriterRequest, sql: Sql) {
  bounded(data);
  const bank = (await banks(sql)).find((row) => row.id === data.bankId);
  if (!bank) throw new Error("Select an active bank account from this company.");
  const rows = await sql.query<{ currency: string }>(
    "select currency from settings where id='company'",
  );
  const cal = validateCalibration(data.calibration),
    v = data.values;
  if (
    !v ||
    typeof v.payee !== "string" ||
    v.payee.length > 500 ||
    typeof v.number !== "string" ||
    v.number.length > 80 ||
    typeof v.amount !== "string" ||
    typeof v.date !== "string" ||
    typeof v.blankDate !== "boolean" ||
    typeof v.payeeCaps !== "boolean" ||
    typeof v.crossed !== "boolean" ||
    typeof v.noBearer !== "boolean" ||
    (v.wording !== null && (typeof v.wording !== "string" || v.wording.length > 2000))
  )
    throw new Error("Check the cheque details.");
  return {
    ...engineRequest(data.layout, cal, v, bank, rows[0]?.currency || "AED", {
      outline: data.outline === true,
    }),
    followGuides: data.followGuides !== false,
  };
}
export const getChequeWriter = createServerFn({
  method: "GET",
  name: "cheque-writer.getChequeWriter",
})
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    engine();
    const sql = await appSql();
    await requireModule(sql, context.userId, "chequePrint", "view");
    const state = await stored(sql);
    const rows = await sql.query<{ currency: string }>(
      "select currency from settings where id='company'",
    );
    return { config: state.config, banks: await banks(sql), currency: rows[0]?.currency || "AED" };
  });
export const chequeWriterPrinters = createServerFn({
  method: "GET",
  name: "cheque-writer.chequeWriterPrinters",
})
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "chequePrint", "view");
    return (await engine()("printers")) as { printers: EnginePrinter[]; source: string; note?: string };
  });
export const renderChequeWriter = createServerFn({
  method: "POST",
  serial: false,
  name: "cheque-writer.renderChequeWriter",
})
  .middleware([authMiddleware])
  .validator((data: WriterRequest) => data)
  .handler(async ({ context, data }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "chequePrint", "view");
    return (await engine()("preview", await request(data, sql))) as EnginePreviewData;
  });
export const outputChequeWriter = createServerFn({
  method: "POST",
  name: "cheque-writer.outputChequeWriter",
})
  .middleware([authMiddleware])
  .validator((data: WriterRequest & { action: "direct" | "dialog" | "pdf" }) => data)
  .handler(async ({ context, data }) => {
    const sql = await appSql();
    await requirePrintAccess(sql, context.userId);
    if (!["direct", "dialog", "pdf"].includes(data.action))
      throw new Error("Choose a cheque output action.");
    return (await engine()(data.action, await request(data, sql))) as {
      ok?: boolean;
      cancelled?: boolean;
      message?: string;
      pdf?: string;
    };
  });
export const chequeWriterImage = createServerFn({
  method: "POST",
  serial: false,
  name: "cheque-writer.chequeWriterImage",
})
  .middleware([authMiddleware])
  .validator((data: { data: string }) => data)
  .handler(async ({ context, data }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "chequePrint", "edit");
    bounded(data);
    return (await engine()("image", data)) as { background: { format: "png"; data: string } };
  });
type SaveInput = { revision: number } & (
  | { kind: "calibration"; bankId: string; layoutId: string; calibration: Calibration }
  | {
      kind: "all";
      bankId: string;
      isNew: boolean;
      layout: NativeLayout;
      calibration: Calibration;
    }
  | { kind: "layouts"; layouts: Record<string, NativeLayout>; replace: boolean }
  | { kind: "delete"; id: string }
  | { kind: "payees"; payees: string[] }
);
export const saveChequeWriter = createServerFn({
  method: "POST",
  name: "cheque-writer.saveChequeWriter",
})
  .middleware([authMiddleware])
  .validator((data: SaveInput) => data)
  .handler(async ({ context, data }) => {
    bounded(data);
    const invoke = engine(),
      sql = await appSql();
    await requireModule(
      sql,
      context.userId,
      "chequePrint",
      data.kind === "delete" ? "delete" : "edit",
    );
    if (!["calibration", "all", "layouts", "delete", "payees"].includes(data.kind))
      throw new Error("Choose a valid design action.");
    return withTx(sql, async () => {
      const { raw, config } = await stored(sql);
      if (config.revision !== data.revision)
        throw new Error("Cheque settings changed on another device. Reload before saving.");
      if (data.kind === "calibration") {
        const bank = (await banks(sql)).find((row) => row.id === data.bankId);
        if (!bank || !Object.hasOwn(config.layouts, data.layoutId))
          throw new Error("Select a current bank account and saved layout.");
        const calibration = validateCalibration(data.calibration),
          old = config.banks[bank.id];
        config.banks[bank.id] = {
          layoutId: data.layoutId,
          calibration: { ...old?.calibration, [data.layoutId]: calibration },
        };
      } else if (data.kind === "all") {
        // One save for everything of this bank account: the layout (measurements, photo, name) and the
        // account's calibration (offsets, text, printer, tray) go into the same record in one step.
        const bank = (await banks(sql)).find((row) => row.id === data.bankId);
        if (!bank) throw new Error("Select a current bank account.");
        const checked = (await invoke("validate-layouts", {
          layouts: { [String(data.layout?.id)]: data.layout },
        })) as { layouts: Record<string, NativeLayout> };
        const entries = Object.entries(checked.layouts);
        if (entries.length !== 1) throw new Error("Save one bank layout at a time.");
        const [id, layout] = entries[0];
        if (["__proto__", "constructor", "prototype"].includes(id))
          throw new Error("Choose a different bank layout ID; this name is reserved.");
        const exists = Object.hasOwn(config.layouts, id);
        if (data.isNew && exists) throw new Error("Choose a new layout ID.");
        if (!data.isNew && !exists) throw new Error("This bank layout no longer exists. Reload.");
        if (!exists) await requireModule(sql, context.userId, "chequePrint", "add");
        const calibration = validateCalibration(data.calibration),
          old = config.banks[bank.id];
        config.layouts[id] = layout;
        config.banks[bank.id] = {
          layoutId: id,
          calibration: { ...old?.calibration, [id]: calibration },
        };
      } else if (data.kind === "layouts") {
        const checked = (await invoke("validate-layouts", { layouts: data.layouts })) as {
          layouts: Record<string, NativeLayout>;
        };
        for (const [id, layout] of Object.entries(checked.layouts)) {
          if (["__proto__", "constructor", "prototype"].includes(id))
            throw new Error("Choose a different bank layout ID; this name is reserved.");
          if (!Object.hasOwn(config.layouts, id))
            await requireModule(sql, context.userId, "chequePrint", "add");
          if (!Object.hasOwn(config.layouts, id) || data.replace === true)
            config.layouts[id] = layout;
        }
      } else if (data.kind === "payees") {
        const list = cleanPayeeList(data.payees);
        if (list.length) config.payees = list;
        else delete config.payees;
      } else {
        if (!Object.hasOwn(config.layouts, data.id))
          throw new Error("Bank layout no longer exists.");
        if (Object.values(config.banks).some((bank) => bank.layoutId === data.id))
          throw new Error(
            "This layout is assigned to a bank account. Assign another layout before deleting it.",
          );
        if (Object.keys(config.layouts).length <= 1)
          throw new Error("Keep at least one bank layout.");
        delete config.layouts[data.id];
      }
      const names = Object.values(config.layouts).map((layout) =>
        (layout.display_name || layout.id).trim().toLowerCase(),
      );
      if (new Set(names).size !== names.length)
        throw new Error("Bank layout names must be unique.");
      config.revision += 1;
      const json = JSON.stringify(config);
      if (json.length > 20 * 1024 * 1024)
        throw new Error("The layout library is too large. Use smaller photos.");
      const saved = await sql.query(
        "insert into cheque_writer_settings(id,config) values('designs',$1) on conflict(id) do update set config=excluded.config where cheque_writer_settings.config=$2 returning id",
        [json, raw],
      );
      if (!saved.length) throw new Error("Cheque settings changed. Reload before saving.");
      return { config };
    });
  });

// ---- Template Printer: copies of a picture at an exact size (the picture, layout and PDF are made in the window) ----
export type TemplatePrinterInfo = {
  name: string;
  is_default: boolean;
  papers: { name: string; width_mm: number; height_mm: number; is_a4: boolean }[];
};
export const chequeTemplatePrinters = createServerFn({
  method: "GET",
  name: "cheque-writer.chequeTemplatePrinters",
})
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "chequePrint", "view");
    return (await engine()("template-printers")) as { printers: TemplatePrinterInfo[]; note?: string };
  });
export const chequeTemplatePrint = createServerFn({
  method: "POST",
  name: "cheque-writer.chequeTemplatePrint",
})
  .middleware([authMiddleware])
  .validator((data: Record<string, unknown>) => data)
  .handler(async ({ context, data }) => {
    const sql = await appSql();
    await requirePrintAccess(sql, context.userId);
    return (await engine()("template-print", data)) as {
      ok: boolean;
      cancelled: boolean;
      message: string;
    };
  });
export const getChequeTemplateSettings = createServerFn({
  method: "GET",
  name: "cheque-writer.getChequeTemplateSettings",
})
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "chequePrint", "view");
    const rows = await sql.query<{ config: string }>(
      "select config from cheque_writer_settings where id='template'",
    );
    let saved: unknown;
    try {
      saved = rows[0]?.config ? JSON.parse(rows[0].config) : {};
    } catch {
      saved = {};
    }
    return checkTemplateSettings(saved);
  });
export const saveChequeTemplateSettings = createServerFn({
  method: "POST",
  name: "cheque-writer.saveChequeTemplateSettings",
})
  .middleware([authMiddleware])
  .validator((data: TemplateSaved) => data)
  .handler(async ({ context, data }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "chequePrint", "edit");
    const value = checkTemplateSettings(data);
    await sql.query(
      "insert into cheque_writer_settings(id,config) values('template',$1) on conflict(id) do update set config=excluded.config",
      [JSON.stringify(value)],
    );
    return value;
  });
