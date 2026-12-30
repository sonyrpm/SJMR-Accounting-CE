/**
 * The shape of a "server function" (Fix 117). Every function in `src/lib/server/*.ts` is declared with createServerFn({ method, name }).
 * The same handler runs in two places:
 *  - in this window (the old way: SQL goes to the main PC statement by statement), or
 *  - on the main PC (the books server runs the handler next to the database and sends back the result only).
 * Which one is decided per call by the window (see `local-fn.ts` and `server-fn-client.ts`). This file has no browser code, so the
 * main PC can load it too (see `server-fns-entry.ts`).
 */
type HandlerCtx<T> = { data: T; context: { userId: string } };

export type ServerFnMethod = "GET" | "POST";
export type ServerFnEntry = {
  name: string;
  method: ServerFnMethod;
  /** Validate and run the handler for this user. Nothing else happens here (no sign-in check, no queue). */
  exec: (rawData: unknown, userId: string) => Promise<unknown>;
};

type Registry = Map<string, ServerFnEntry>;
const holder = globalThis as typeof globalThis & { __sjmrServerFns__?: Registry };
/** One registry per program (the window and the main PC each have their own). Shared through globalThis so a reloaded module keeps it. */
export const serverFnRegistry: Registry = (holder.__sjmrServerFns__ ??= new Map());

/** The user of the request the main PC is running now (set by `desktop/server-fns-host.mjs`), or "". */
function requestUserId(): string {
  const get = (globalThis as { __sjmrRequestUser?: () => string | undefined }).__sjmrRequestUser;
  return typeof get === "function" ? String(get() || "") : "";
}

export type FnHooks = {
  /** Browser only: the signed-in user, the sign-in rules of this window and the "run remotely?" decision. Absent on the main PC. */
  run?: <R>(info: { name: string; method: ServerFnMethod; serial: boolean }, input: { data?: unknown } | undefined, exec: (rawData: unknown, userId: string) => Promise<R>) => Promise<R>;
};

export class ServerFnBuilder<TData = unknown> {
  private method: ServerFnMethod;
  private validate?: (d: TData) => TData;
  private serial: boolean;
  private name: string;
  private hooks: FnHooks;

  constructor(method: ServerFnMethod, name: string, serial: boolean, hooks: FnHooks, validate?: (d: TData) => TData) {
    this.method = method;
    this.name = name;
    this.serial = serial;
    this.hooks = hooks;
    this.validate = validate;
  }

  middleware(_m: unknown) {
    return this;
  }

  validator<V>(fn: (d: V) => V): ServerFnBuilder<V> {
    return new ServerFnBuilder<V>(this.method, this.name, this.serial, this.hooks, fn);
  }

  handler<R>(h: (ctx: HandlerCtx<TData>) => Promise<R>) {
    const { method, name, serial, hooks } = this;
    const validate = this.validate;
    const exec = async (rawData: unknown, userId: string): Promise<R> => {
      const data = validate ? validate(rawData as TData) : (rawData as TData);
      const result = await h({ data, context: { userId } });
      if (result === undefined) throw new Error("Books action returned no data");
      return result;
    };
    // Only the main PC's own factory (no window hooks) fills the registry. The program's server also loads the window build to draw
    // pages (server-side rendering); that copy must never take the place of the main PC's one: an action that calls another action
    // (the POS sale saves an invoice and a receipt, the dashboard figures use the report actions) would go through the window's
    // sign-in check and fail with "Sign in once on this computer" (found in Fix 123).
    if (name && !hooks.run) serverFnRegistry.set(name, { name, method, exec: exec as ServerFnEntry["exec"] });
    return (input?: { data?: unknown }): Promise<R> => {
      if (hooks.run) return hooks.run({ name, method, serial }, input, exec);
      // main PC: the books server calls `runRegisteredFn`. An action that calls another action (the POS bill saves an invoice and a
      // receipt) runs it for the same user, inside the same request and the same transaction.
      const raw = input && typeof input === "object" && "data" in input ? input.data : undefined;
      const userId = String((input as { userId?: string } | undefined)?.userId || requestUserId() || "");
      return exec(raw, userId);
    };
  }
}

export function makeFnFactory(hooks: FnHooks) {
  return function createLocalFn(opts?: { method?: ServerFnMethod; serial?: boolean; name?: string }) {
    const method = opts?.method ?? "GET";
    return new ServerFnBuilder(method, opts?.name || "", opts?.serial ?? method === "POST", hooks);
  };
}

/** Run a registered function for a user (the books server calls this). */
export function runRegisteredFn(name: string, rawData: unknown, userId: string): Promise<unknown> {
  const entry = serverFnRegistry.get(name);
  if (!entry) return Promise.reject(Object.assign(new Error("Unknown books action"), { code: "unknown-fn" }));
  return entry.exec(rawData, userId);
}
