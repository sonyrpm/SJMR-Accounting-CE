import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { ensureStaff } from "@/lib/staff";
import { isSuperAdminId } from "@/lib/super-admin";

export const recordCloudLog = createServerFn({ method: "POST", name: "cloud-log.recordCloudLog" })
  .middleware([authMiddleware])
  .validator((d: { localId?: string; fileId?: string; size?: number; status?: string; error?: string }) => ({
    localId: String(d?.localId || ""),
    fileId: String(d?.fileId || ""),
    size: Number(d?.size || 0),
    status: String(d?.status || ""),
    error: String(d?.error || "").slice(0, 300),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN" && !isSuperAdminId(staff.user_id)) {
      throw new Error("Only an administrator can record a cloud backup.");
    }
    if (!data.localId) throw new Error("Cloud log rejected. That local backup does not exist.");
    // The window checks that the local backup exists in its vault before it asks for this log (the main PC cannot see the vault).
    const status = data.status === "failed" ? "failed" : "success";
    const error = data.error.replace(/ya29\.[A-Za-z0-9_-]+/g, "").slice(0, 300);
    if (data.fileId) {
      const same = await sql.query<{ id: string }>(
        "select id from cloud_backup_log where drive_file_id = $1 and status = $2 limit 1",
        [data.fileId, status],
      );
      if (same.length) return { ok: true };
    } else {
      const same = await sql.query<{ id: string }>(
        "select id from cloud_backup_log where local_backup_id = $1 and status = $2 and error_message = $3 limit 1",
        [data.localId, status, error],
      );
      if (same.length) return { ok: true };
    }
    await sql.query(
      `insert into cloud_backup_log (id, local_backup_id, drive_file_id, size_bytes, status, uploaded_at, retry_count, error_message)
       values ($1,$2,$3,$4,$5,now(),0,$6)`,
      [nid(), data.localId, data.fileId, data.size, status, error],
    );
    return { ok: true };
  });
