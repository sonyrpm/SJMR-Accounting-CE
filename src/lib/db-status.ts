/** Developer → Database panel: read-only status from the main PC (/__desktop/db-status). No password is ever part of it. */
export type DbCopy = { name: string; size: number; at: string };
export type DbStatus = {
  ok: boolean;
  error?: string;
  engine: "native" | "pglite" | null;
  open: boolean;
  company: string;
  busy: boolean;
  switching: boolean;
  queueLength: number;
  holderAgeMs: number;
  inTransaction: boolean;
  server: { connected: boolean; version: string; database: string; dbBytes: number | null; ms: number | null; error: string };
  native?: {
    service: { name: string; supported: boolean; state: string; startType: string; account: string } | null;
    host: string; port: number; user: string; clusterId: string; pgVersion: string; database: string;
    configFolder: string; dataFolder: string; dataFolderFound: boolean; pgBin: string; pgBinFound: boolean;
  };
  pglite?: { dataFolder: string; bytes: number | null; partial: boolean };
  copies: { folder: string; count: number; totalBytes: number; latest: DbCopy[]; keep: number; lastAt: string; lastOk: boolean | null; lastError: string; lastFile: string };
  checkedAt: string;
};

export function engineLabel(engine: DbStatus["engine"]): string {
  return engine === "native" ? "PostgreSQL (native)" : engine === "pglite" ? "PGlite (built-in)" : "Not open";
}

export function bytesText(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  const v = Number(n);
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  if (v < 1024 ** 3) return `${(v / 1024 / 1024).toFixed(1)} MB`;
  return `${(v / 1024 ** 3).toFixed(2)} GB`;
}

/** PGlite reports a PostgreSQL version and an internal database "postgres"; say what it is so it is not taken for the server. */
export function versionText(s: Pick<DbStatus, "engine" | "server">): string {
  const v = s.server.version || "";
  if (s.engine === "pglite") return v ? `PGlite (PostgreSQL ${v} compatible)` : "PGlite";
  return v;
}

const SECRET = /(password|pass(word)?\s*[:=]|app\.pass|maint\.pass)\s*\S*/gi;

/** Plain text for "Copy status". Only the fields below are copied; any secret-looking text is masked as a second guard. */
export function statusText(s: DbStatus): string {
  const L: string[] = [];
  L.push(`Engine: ${engineLabel(s.engine)}`);
  L.push(`Company: ${s.company || "—"} · Open: ${s.open ? "yes" : "no"} · Busy: ${s.busy ? "yes" : "no"}`);
  L.push(`Connection: ${s.server.connected ? `OK (${s.server.ms ?? "?"} ms)` : `NOT connected${s.server.error ? ` — ${s.server.error}` : ""}`}`);
  L.push(s.engine === "native"
    ? `Server version: ${s.server.version || "—"} · Database: ${s.server.database || "—"} · Size: ${bytesText(s.server.dbBytes)}`
    : `Engine version: ${versionText(s) || "—"} · Size: ${bytesText(s.server.dbBytes)}`);
  if (s.native) {
    const n = s.native;
    const sv = n.service;
    L.push(`Service: ${sv?.name || "—"} · ${sv?.supported ? `${sv.state || "?"} · start ${sv.startType || "?"} · account ${sv.account || "?"}` : "state not available on this system"}`);
    L.push(`Host: ${n.host}:${n.port} · User: ${n.user || "—"} · Cluster: ${n.clusterId || "—"} · Installed version: ${n.pgVersion || "—"}`);
    L.push(`Data folder: ${n.dataFolder}${n.dataFolderFound ? "" : " (not found)"}`);
    L.push(`Config folder: ${n.configFolder}`);
    L.push(`pg bin: ${n.pgBin}${n.pgBinFound ? "" : " (not found)"}`);
  }
  if (s.pglite) L.push(`PGlite folder: ${s.pglite.dataFolder || "—"} · Size: ${bytesText(s.pglite.bytes)}${s.pglite.partial ? " (partial)" : ""}`);
  const c = s.copies;
  L.push(`Safety copies: ${c.count} (${bytesText(c.totalBytes)}) · kept: ${c.keep} · folder: ${c.folder}`);
  L.push(`Last copy: ${c.lastAt || "—"} ${c.lastOk === false ? `FAILED: ${c.lastError}` : c.lastFile ? `(${c.lastFile})` : ""}`.trim());
  for (const r of c.latest) L.push(`  ${r.at} · ${r.name} · ${bytesText(r.size)}`);
  L.push(`Queue: ${s.queueLength} · Lock age: ${s.holderAgeMs} ms · In transaction: ${s.inTransaction ? "yes" : "no"}`);
  L.push(`Checked: ${s.checkedAt}`);
  return L.join("\n").replace(SECRET, "[hidden]");
}

export async function fetchDbStatus(test = false): Promise<DbStatus> {
  const { desktopBackupHeaders } = await import("@/lib/db-manage");
  const res = await fetch("/__desktop/db-status", { method: test ? "POST" : "GET", cache: "no-store", headers: await desktopBackupHeaders(), body: test ? "{}" : undefined });
  const json = (await res.json().catch(() => ({}))) as DbStatus;
  if (!res.ok || json.ok === false) throw new Error(String(json.error || "Could not read the database status"));
  return json;
}
