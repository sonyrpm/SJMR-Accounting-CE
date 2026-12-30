/** In-app Hi-Sec PIN. Electron has no window.prompt, so this must be a real dialog. */

type HiSecAsk = {
  title: string;
  message: string;
  confirmLabel: string;
  /** CE Fix 16: "password" = any text (the backup password), else the 4-10 digit PIN */
  kind?: "password";
  resolve: (pin: string | null) => void;
};

let ask: HiSecAsk | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

export function subscribeHiSecAsk(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function peekHiSecAsk() {
  return ask;
}

export function answerHiSecAsk(pin: string | null) {
  const cur = ask;
  ask = null;
  emit();
  cur?.resolve(pin);
}

function openHiSecAsk(opts: { title: string; message: string; confirmLabel: string; kind?: "password" }): Promise<string | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    if (ask) ask.resolve(null);
    ask = { ...opts, resolve };
    emit();
  });
}

function clientSuperAdmin(role?: string | null) {
  const who = String(role || "").toUpperCase();
  if (who && who !== "SUPERADMIN") return false;
  if (typeof sessionStorage === "undefined") return false;
  try {
    return Boolean(sessionStorage.getItem("sjmr.superadmin-session"));
  } catch {
    return false;
  }
}

export async function confirmHiSecDelete(message: string, role?: string | null): Promise<string | null> {
  if (clientSuperAdmin(role)) {
    const { confirmChoice } = await import("@/components/confirm-dialog");
    const ok = await confirmChoice(message, { title: "Delete?", confirmLabel: "Delete", cancelLabel: "Cancel", danger: true });
    return ok ? "delete" : null;
  }
  return openHiSecAsk({
    title: "Hi-Sec PIN required",
    message,
    confirmLabel: "Delete",
  });
}

export async function askHiSecPin(why: string, role?: string | null): Promise<string | null> {
  if (clientSuperAdmin(role)) return "ok";
  return openHiSecAsk({
    title: "Hi-Sec PIN",
    message: why,
    confirmLabel: "Continue",
  });
}

/** CE Fix 16: the password of a locked backup file. null = cancelled. */
export function askBackupPassword(fileName: string): Promise<string | null> {
  return openHiSecAsk({ title: "Backup password", message: `${fileName} is locked. Enter the password this backup was made with.`, confirmLabel: "Open backup", kind: "password" });
}
