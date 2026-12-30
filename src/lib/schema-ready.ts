/** Readiness is stored on the database object itself. Two companies never share one "books" key. */
const ready = new WeakMap<object, Map<string, Promise<void>>>();
let generation = 0;

export function resetSchemaReady() {
  generation += 1;
}

/**
 * The object caches are kept on. A books connection normally is its own scope. The main PC (Fix 117) opens one short connection per
 * action; those share one scope per open company (`__scope`), so the one-time table checks run once, not once per action.
 */
export function sqlScope(sql: object): object {
  return (sql as { __scope?: object }).__scope ?? sql;
}

function bucket(sql: object) {
  const scope = sqlScope(sql);
  let map = ready.get(scope);
  if (!map) {
    map = new Map();
    ready.set(scope, map);
  }
  return map;
}

export async function onceSchema(sql: object, name: string, work: () => Promise<void>) {
  const map = bucket(sql);
  const key = `${generation}:${name}`;
  const existing = map.get(key);
  if (existing) return existing;
  const pending = work().catch((err) => {
    map.delete(key);
    throw err;
  });
  map.set(key, pending);
  return pending;
}

/** An already-present column is fine. Any other failure must be retried. */
export function keepGoingOnlyIfExists(err: unknown): undefined {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (msg.includes("already exists") || msg.includes("duplicate column") || msg.includes("duplicate key")) return undefined;
  throw err instanceof Error ? err : new Error(msg);
}
