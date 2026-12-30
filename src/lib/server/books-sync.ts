/**
 * Fix 386: pull the open company of another SJMR main PC into this one (Developer tool). One way, only the differences are written.
 * The other PC is only read: it shows an approval message once (installation id + PC name) and keeps a list of approved PCs.
 * The keys, the address and the network calls stay in the main PC's server (desktop/books-sync.mjs); this file holds the rules and the database part.
 */
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { ensureStaff, writeAudit } from "@/lib/staff";
import { exportBooksFrom, syncBooksTables, type BooksFile, type SyncStats } from "@/lib/local-backup";
import type { Sql } from "@/lib/db";

type SyncHost = (action: string, data?: unknown) => Promise<unknown>;

function syncHost(): SyncHost {
  const value = (globalThis as { __sjmrFnHost?: () => { booksSync?: SyncHost } }).__sjmrFnHost?.();
  if (!value?.booksSync || typeof window !== "undefined") throw new Error("Pull needs the current SJMR server on the main PC. Update and restart SJMR on both PCs.");
  return value.booksSync;
}

async function adminOnly(sql: Sql, userId: string) {
  const staff = await ensureStaff(sql, userId);
  if (!staff.is_active) throw new Error("This account is disabled");
  const role = String(staff.role || "").toUpperCase();
  if (role !== "ADMIN" && role !== "SUPERADMIN") throw new Error("Only an administrator can do this.");
  return staff;
}

async function superAdminOnly(sql: Sql, userId: string) {
  const staff = await ensureStaff(sql, userId);
  if (!staff.is_active) throw new Error("This account is disabled");
  if (String(staff.role || "").toUpperCase() !== "SUPERADMIN") throw new Error("Only the Developer can do this.");
  return staff;
}

/** The one-time token of the books server process: a window cannot know it. */
function requireSyncToken(token: string) {
  const want = (globalThis as { __sjmrSyncToken?: string }).__sjmrSyncToken;
  if (!want || token !== want) throw new Error("Not allowed.");
}

export type SyncOverview = {
  source: { enabled: boolean; peers: { installId: string; name: string; since: string; lastPull: string; lastIp: string }[]; pending: { installId: string; name: string; ip: string; at: number; code: string }[] };
  target: { address: string; paired: boolean; waiting: boolean; code: string; lastPull: null | { at: string; tables?: number; inserted?: number; updated?: number; deleted?: number } };
  installId: string;
  computerName: string;
};

/** Everything the Developer card shows. */
export const syncOverview = createServerFn({ method: "GET", serial: false, name: "books-sync.syncOverview" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await adminOnly(await appSql(), context.userId);
    return (await syncHost()("overview")) as SyncOverview;
  });

/** Light check for the approval message on the other PC (administrators only; polled). */
export const syncPending = createServerFn({ method: "GET", serial: false, name: "books-sync.syncPending" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await adminOnly(await appSql(), context.userId);
    return (await syncHost()("pending")) as SyncOverview["source"]["pending"];
  });

/** This PC may be asked for its company data (default Off). Developer. */
export const syncSetEnabled = createServerFn({ method: "POST", name: "books-sync.syncSetEnabled" })
  .middleware([authMiddleware])
  .validator((d: { on: boolean }) => ({ on: d?.on === true }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await superAdminOnly(sql, context.userId);
    await syncHost()("setEnabled", { on: data.on });
    await writeAudit(sql, staff, { action: "BOOKS_SYNC_SHARING", entityType: "Sync", entityId: "sharing", newData: { enabled: data.on }, notes: data.on ? "Other PCs may ask to pull this company (each needs an approval)." : "Other PCs can no longer pull this company." });
    return { ok: true as const };
  });

const idOnly = (d: { installId: string }) => ({ installId: String(d?.installId || "") });

export const syncApprove = createServerFn({ method: "POST", name: "books-sync.syncApprove" })
  .middleware([authMiddleware]).validator(idOnly)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await adminOnly(sql, context.userId);
    const res = (await syncHost()("approve", data)) as { name: string };
    await writeAudit(sql, staff, { action: "BOOKS_SYNC_APPROVED", entityType: "Sync", entityId: data.installId, newData: { name: res.name }, notes: `PC "${res.name}" may pull this company's data.` });
    return { ok: true as const };
  });

export const syncReject = createServerFn({ method: "POST", name: "books-sync.syncReject" })
  .middleware([authMiddleware]).validator(idOnly)
  .handler(async ({ data, context }) => {
    await adminOnly(await appSql(), context.userId);
    await syncHost()("reject", data);
    return { ok: true as const };
  });

export const syncRemove = createServerFn({ method: "POST", name: "books-sync.syncRemove" })
  .middleware([authMiddleware]).validator(idOnly)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await adminOnly(sql, context.userId);
    await syncHost()("remove", data);
    await writeAudit(sql, staff, { action: "BOOKS_SYNC_REMOVED", entityType: "Sync", entityId: data.installId, notes: "A PC was taken off the list of PCs that may pull this company." });
    return { ok: true as const };
  });

// ---- the pulling PC ----

/** Ask the other PC for approval. It answers with the code to compare. */
export const syncPair = createServerFn({ method: "POST", name: "books-sync.syncPair" })
  .middleware([authMiddleware])
  .validator((d: { address: string }) => ({ address: String(d?.address || "") }))
  .handler(async ({ data, context }) => {
    await superAdminOnly(await appSql(), context.userId);
    return (await syncHost()("pairStart", data)) as { code: string };
  });

export const syncPairCheck = createServerFn({ method: "POST", name: "books-sync.syncPairCheck" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await superAdminOnly(await appSql(), context.userId);
    return (await syncHost()("pairCheck")) as { state: "none" | "pending" | "paired" | "rejected"; code?: string };
  });

export const syncForget = createServerFn({ method: "POST", name: "books-sync.syncForget" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await superAdminOnly(await appSql(), context.userId);
    await syncHost()("forget");
    return { ok: true as const };
  });

const nameOf = (file: BooksFile) => String((file.tables.settings || []).find((r) => r.id === "company")?.company_name || "").trim();

export type PullResult = { ok: true; stats: SyncStats; sourceName: string; safetyCopy: string } | { ok: false; needsConfirm: true; message: string };

/**
 * Pull now: the other PC's export, a safety copy of this company, then only the differing rows. Developer (SuperAdmin).
 * A different company name needs `confirmOther`: the screen asks first.
 */
export const syncPull = createServerFn({ method: "POST", name: "books-sync.syncPull" })
  .middleware([authMiddleware])
  .validator((d: { confirmOther?: boolean }) => ({ confirmOther: d?.confirmOther === true }))
  .handler(async ({ data, context }): Promise<PullResult> => {
    const sql = await appSql();
    const staff = await superAdminOnly(sql, context.userId);
    const host = syncHost();
    const text = (await host("fetchExport")) as string;
    const file = JSON.parse(text) as BooksFile;
    const mine = await sql.query<{ company_name: string | null }>("select company_name from settings where id = 'company'");
    const myName = String(mine[0]?.company_name || "").trim();
    const theirName = nameOf(file);
    if (!data.confirmOther && myName && theirName && myName.toLowerCase() !== theirName.toLowerCase()) {
      return { ok: false, needsConfirm: true, message: `The other PC's company is "${theirName}" but this PC's company is "${myName}". Pulling replaces this company's data with that company's. Continue only if that is what you want.` };
    }
    const copy = (await host("safetyCopy")) as { name?: string } | string | null;
    const stats = await syncBooksTables(sql, file);
    await host("markPulled", { tables: stats.tables, inserted: stats.inserted, updated: stats.updated, deleted: stats.deleted });
    await writeAudit(sql, staff, { action: "BOOKS_SYNC_PULL", entityType: "Sync", entityId: "pull", newData: { tables: stats.changedTables, inserted: stats.inserted, updated: stats.updated, deleted: stats.deleted }, notes: `Pulled "${theirName}" from another PC (${stats.inserted} new, ${stats.updated} changed, ${stats.deleted} removed rows).` });
    return { ok: true, stats, sourceName: theirName, safetyCopy: typeof copy === "string" ? copy : String(copy?.name || "") };
  });

/**
 * The export that the source PC's server gives to an approved PC. It is not reachable from a window: only the books server calls it,
 * with a one-time token that exists in that process alone, after it checked the approved PC's key.
 */
export const syncExportForPeer = createServerFn({ method: "GET", serial: false, name: "books-sync.syncExportForPeer" })
  .middleware([authMiddleware])
  .validator((d: { token: string; companyId?: string }) => ({ token: String(d?.token || ""), companyId: String(d?.companyId || "") }))
  .handler(async ({ data }) => {
    requireSyncToken(data.token);
    const sql = await appSql();
    return exportBooksFrom(sql, data.companyId ? { companyId: data.companyId } : undefined);
  });
