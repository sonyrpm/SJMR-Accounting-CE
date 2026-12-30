/**
 * Fix 713: re-use a full customer or vendor list this window already loaded when the table's fingerprint (masters.customersStamp /
 * masters.suppliersStamp: every column of every row) has not changed since. Any change to any row, including a balance, loads the
 * list again. If the main PC cannot give a fingerprint (an older program), the list is loaded every time, as before.
 */
const lastLoaded = new Map<string, { stamp: string; rows: unknown }>();

export async function loadIfChanged<T>(key: string, stamp: () => Promise<string>, load: () => Promise<T>): Promise<T> {
  // The fingerprint is taken before the list, so a change made in between only causes one more load later.
  const now = await stamp().catch(() => "");
  const last = lastLoaded.get(key);
  if (now && last && last.stamp === now) return last.rows as T;
  const rows = await load();
  if (now) lastLoaded.set(key, { stamp: now, rows });
  else lastLoaded.delete(key);
  return rows;
}

/** For tests. */
export function forgetLoadedLists() {
  lastLoaded.clear();
}
