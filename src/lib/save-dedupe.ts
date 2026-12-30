/**
 * Plan v3 section 7 (PSQL Phase 2b): a second click on Save while the same save is still running gets the first save's answer.
 * "Same save" = same action, same signed-in user and exactly the same input. Nothing is merged once the first save has finished,
 * so two equal documents saved on purpose one after the other are still two saves.
 */
const savesInFlight = new Map<string, Promise<unknown>>();

export function stableSaveJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSaveJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableSaveJson(record[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function saveKey(name: string, userId: string, data: unknown): string {
  return `${name}\u0000${userId}\u0000${stableSaveJson(data)}`;
}

/** Start the save, or return the one with the same key that is still running. */
export function coalesceSave<R>(key: string, start: () => Promise<R>): Promise<R> {
  const running = savesInFlight.get(key);
  if (running) return running as Promise<R>;
  const started = start();
  savesInFlight.set(key, started);
  const forget = () => {
    if (savesInFlight.get(key) === started) savesInFlight.delete(key);
  };
  started.then(forget, forget);
  return started;
}

/** Plan v3 section 7 (Phase 2b): one id per press of Save, kept for every retry of that save. */
export function newSaveRequestId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}
