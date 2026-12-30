import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { ensureStaff, writeAudit } from "@/lib/staff";
import { requireModule } from "@/lib/staff";
import { roPictureCall } from "@/lib/ro-pictures";
import { companyROFolder } from "@/lib/server/picture-folder";
import { clampMarkPt, clampOffsetPt, clampOffsetYPt, SIGN_DEFAULT_PT } from "@/lib/mark-size";
import { creatorKind, signatureAllowedFor } from "@/lib/user-signature";
import type { Sql } from "@/lib/db";
import type { Setting, Staff } from "@/lib/types";

/** Fix 337: one signature per user. The picture is a file in the company Pictures folder on the main PC; the books keep its name. */

const SIGNATURE_FILE = /^[a-f0-9]{64}\.(?:jpg|png)$/;
const known = new WeakSet<object>();

async function tableReady(sql: Sql): Promise<boolean> {
  if (known.has(sql as object)) return true;
  const rows = await sql.query<{ r: string | null }>("select to_regclass('document_creators')::text as r");
  if (!rows[0]?.r) return false;
  known.add(sql as object);
  return true;
}

/** Remembers who created a document (first creator wins, an edit never changes it). Internal only: no screen shows it. */
export async function recordCreator(sql: Sql, docType: string, docId: string, staff: Pick<Staff, "id"> | null | undefined): Promise<void> {
  if (!staff?.id || !docId || !(await tableReady(sql))) return;
  await sql.query(
    "insert into document_creators (doc_type, doc_id, user_id) values ($1,$2,$3) on conflict (doc_type, doc_id) do nothing",
    [docType, docId, staff.id],
  );
}

const NAME_TABLE: Record<string, string> = {
  invoice: "invoices",
  proforma: "proformas",
  receipt: "receipts",
  quotation: "quotations",
  payment: "vendor_payments",
  journal: "vouchers",
};

/** The staff user who created a document: the record, else (older documents) the one active user whose name was saved on it. */
export async function creatorOf(sql: Sql, kind: string, docId: string): Promise<string | null> {
  const type = creatorKind(kind);
  if (!type || !docId) return null;
  if (await tableReady(sql)) {
    const found = await sql.query<{ user_id: string }>("select user_id from document_creators where doc_type = $1 and doc_id = $2", [type, docId]);
    if (found[0]?.user_id) return found[0].user_id;
  }
  const table = NAME_TABLE[type];
  if (!table) return null;
  const rows = await sql.query<{ created_by: string | null }>(`select created_by from ${table} where id = $1`, [docId]);
  const name = String(rows[0]?.created_by || "").trim();
  if (!name) return null;
  const users = await sql.query<{ id: string }>("select id from staff_users where is_active = true and lower(name) = lower($1)", [name]);
  return users.length === 1 ? users[0].id : null;
}

type UserSig = { file: string | null; size: number | null; ox: number | null; oy: number | null };

async function userSig(sql: Sql, userId: string): Promise<UserSig | null> {
  const rows = await sql.query<Record<string, unknown>>(
    "select signature_file, signature_size_pt, signature_offset_pt, signature_offset_y_pt from staff_users where id = $1 and is_active = true",
    [userId],
  );
  if (!rows[0]) return null;
  const n = (v: unknown) => (v == null || v === "" ? null : asNum(v));
  return { file: rows[0].signature_file ? asStr(rows[0].signature_file) : null, size: n(rows[0].signature_size_pt), ox: n(rows[0].signature_offset_pt), oy: n(rows[0].signature_offset_y_pt) };
}

async function readFile(sql: Sql, file: string): Promise<string | null> {
  if (!SIGNATURE_FILE.test(file)) return null;
  try {
    const files = (await roPictureCall("read", { folder: await companyROFolder(sql), assets: [file], tolerant: true })) as Record<string, string>;
    return files[file] || null;
  } catch {
    return null;
  }
}

/** Print settings: while the company switch is on, a document carries its creator's signature (and size / position).
 *  No signature, no file, switch off: the company signature stays (receipts and payment vouchers print none, Fix 785). */
export async function settingsForDocument(sql: Sql, kind: string, docId: string, s: Setting): Promise<Setting> {
  if (!signatureAllowedFor(kind) || s.user_signatures !== true) return s;
  const userId = await creatorOf(sql, kind, docId);
  if (!userId) return s;
  // Fix 785: a receipt or payment voucher made by a user who has no signature picture of their own prints no picture at all
  // (only the Authorized signature line), never the company or voucher picture. Other documents keep the company signature.
  const noPicture: Setting = { ...s, signature_url: null, signature_user_own: true };
  const voucher = kind === "receipt" || kind === "payment";
  const sig = await userSig(sql, userId);
  if (!sig?.file) return voucher ? noPicture : s;
  const data = await readFile(sql, sig.file);
  if (!data) return voucher ? noPicture : s;
  return {
    ...s,
    signature_url: data,
    signature_user_own: true,
    signature_size_pt: sig.size == null ? s.signature_size_pt : clampMarkPt(sig.size, SIGN_DEFAULT_PT),
    signature_offset_pt: sig.ox == null ? s.signature_offset_pt : clampOffsetPt(sig.ox),
    signature_offset_y_pt: sig.oy == null ? s.signature_offset_y_pt : clampOffsetYPt(sig.oy),
  };
}

async function enabled(sql: Sql): Promise<boolean> {
  const rows = await sql.query<{ user_signatures: boolean | null }>("select user_signatures from settings where id = 'company'");
  return rows[0]?.user_signatures === true;
}

async function requireOwnStaff(sql: Sql, userId: string): Promise<Staff> {
  const staff = await ensureStaff(sql, userId);
  const rows = await sql.query<{ id: string }>("select id from staff_users where id = $1 and is_active = true", [staff.id]);
  if (!rows[0]) throw new Error("This sign-in has no personal signature. Sign in with your own user.");
  return staff;
}

export const getMySignature = createServerFn({ method: "GET", name: "user-signature.getMySignature" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const on = await enabled(sql);
    const company = (await sql.query<Record<string, unknown>>("select signature_size_pt, signature_offset_pt, signature_offset_y_pt from settings where id = 'company'"))[0] || {};
    const defaults = {
      size: clampMarkPt(asNum(company.signature_size_pt) || SIGN_DEFAULT_PT, SIGN_DEFAULT_PT),
      offsetX: clampOffsetPt(company.signature_offset_pt),
      offsetY: clampOffsetYPt(company.signature_offset_y_pt),
    };
    if (!on) return { enabled: false, own: false, data: null as string | null, size: null as number | null, offsetX: null as number | null, offsetY: null as number | null, defaults };
    const staff = await requireOwnStaff(sql, context.userId);
    const sig = await userSig(sql, staff.id);
    const data = sig?.file ? await readFile(sql, sig.file) : null;
    return { enabled: true, own: Boolean(sig?.file), data, size: sig?.size ?? null, offsetX: sig?.ox ?? null, offsetY: sig?.oy ?? null, defaults };
  });

export const saveMySignature = createServerFn({ method: "POST", name: "user-signature.saveMySignature" })
  .middleware([authMiddleware])
  .validator((d: { data?: string; size?: number | null; offsetX?: number | null; offsetY?: number | null }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    if (!(await enabled(sql))) throw new Error("Personal signatures are switched off in Company Settings.");
    const staff = await requireOwnStaff(sql, context.userId);
    let file: string | null | undefined;
    if (typeof data.data === "string" && data.data) {
      const folder = await companyROFolder(sql);
      const stored = (await roPictureCall("uploadLetterhead", { folder, data: data.data })) as { asset: string };
      file = stored.asset;
      await sql.query("update settings set ro_picture_folder = $1 where id = 'company' and ro_picture_folder is null", [folder]);
    }
    const num = (v: unknown, clamp: (x: unknown) => number) => (v == null || v === "" ? null : clamp(v));
    await sql.query(
      `update staff_users set ${file ? "signature_file = $2, " : ""}signature_size_pt = ${file ? "$3" : "$2"}, signature_offset_pt = ${file ? "$4" : "$3"}, signature_offset_y_pt = ${file ? "$5" : "$4"}, updated_at = now() where id = $1`,
      file
        ? [staff.id, file, num(data.size, (x) => clampMarkPt(x, SIGN_DEFAULT_PT)), num(data.offsetX, clampOffsetPt), num(data.offsetY, clampOffsetYPt)]
        : [staff.id, num(data.size, (x) => clampMarkPt(x, SIGN_DEFAULT_PT)), num(data.offsetX, clampOffsetPt), num(data.offsetY, clampOffsetYPt)],
    );
    await writeAudit(sql, staff, { action: "USER_SIGNATURE_SAVED", entityType: "StaffUser", entityId: staff.id, notes: file ? "Own signature picture saved" : "Own signature size or position changed" });
    return { ok: true as const };
  });

export const removeMySignature = createServerFn({ method: "POST", name: "user-signature.removeMySignature" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const staff = await requireOwnStaff(sql, context.userId);
    const had = await userSig(sql, staff.id);
    if (!had || (!had.file && had.size == null && had.ox == null && had.oy == null)) return { ok: true as const };
    await sql.query("update staff_users set signature_file = null, signature_size_pt = null, signature_offset_pt = null, signature_offset_y_pt = null, updated_at = now() where id = $1", [staff.id]);
    await writeAudit(sql, staff, { action: "USER_SIGNATURE_REMOVED", entityType: "StaffUser", entityId: staff.id });
    return { ok: true as const };
  });

/** An administrator can clear any user's signature (the user can upload a new one). */
export const clearUserSignature = createServerFn({ method: "POST", name: "user-signature.clearUserSignature" })
  .middleware([authMiddleware])
  .validator((d: { userId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "users", "edit");
    const id = String(data.userId || "");
    const rows = await sql.query<{ name: string }>("select name from staff_users where id = $1", [id]);
    if (!rows[0]) throw new Error("User not found.");
    await sql.query("update staff_users set signature_file = null, signature_size_pt = null, signature_offset_pt = null, signature_offset_y_pt = null, updated_at = now() where id = $1", [id]);
    await writeAudit(sql, staff, { action: "USER_SIGNATURE_CLEARED", entityType: "StaffUser", entityId: id, notes: `Signature of ${rows[0].name} cleared` });
    return { ok: true as const };
  });
