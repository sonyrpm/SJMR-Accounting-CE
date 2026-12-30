/** @param {{tables:Record<string,Record<string,any>[]>}} file */
export function assertYearEndBackup(file) {
  if (!file?.tables || typeof file.tables !== "object") throw new Error("Choose a valid company backup file.");
  const t = file.tables;
  const runs = t.year_end_runs || [];
  const periods = t.year_end_periods || [];
  const system = (t.vouchers || []).filter((v) =>
    ["YEAR_END_CLOSE", "YEAR_END_REOPEN"].includes(v.source_type),
  );
  if (!runs.length && !periods.length && !system.length) return;
  for (const name of [
    "year_end_config",
    "year_end_guard",
    "year_end_runs",
    "year_end_periods",
    "year_end_legacy",
  ])
    if (!Array.isArray(t[name]))
      throw new Error(`Incomplete year-end backup: ${name}.`);
  if (t.year_end_config.length !== 1 || !t.year_end_config[0].confirmed)
    throw new Error("Backup lacks the confirmed financial calendar.");
  const vouchers = new Map((t.vouchers || []).map((v) => [v.id, v]));
  const ids = new Map(runs.map((r) => [r.id, r]));
  for (const r of runs) {
    if (!r.backup_ref || !["CLOSE", "REOPEN"].includes(r.action))
      throw new Error("Incomplete closing history.");
    if (r.journal_id) {
      const v = vouchers.get(r.journal_id);
      if (
        !v ||
        v.source_id !== r.id ||
        v.source_type !==
          (r.action === "CLOSE" ? "YEAR_END_CLOSE" : "YEAR_END_REOPEN")
      )
        throw new Error("Closing history does not match its journal.");
    }
    if (r.action === "REOPEN" && !ids.has(r.linked_run_id))
      throw new Error("Reopen history has lost its original close.");
  }
  for (const v of system)
    if (!runs.some((r) => r.journal_id === v.id))
      throw new Error(
        "Backup contains system closing journals without closing history.",
      );
  for (const p of periods) {
    const r = ids.get(p.close_id);
    if (
      !r ||
      r.action !== "CLOSE" ||
      String(r.start_date).slice(0, 10) !== String(p.start_date).slice(0, 10) ||
      Number(r.revision) !== Number(p.revision)
    )
      throw new Error("Period lock does not match closing history.");
    if (
      p.status === "REOPENED" &&
      !runs.some((x) => x.action === "REOPEN" && x.linked_run_id === r.id)
    )
      throw new Error("Reopened period lacks reversal history.");
  }
}
