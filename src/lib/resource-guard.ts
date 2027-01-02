import { officeBridge } from "@/lib/office-bridge";

/**
 * A heavy job (print / PDF / export of a large report) must not start while the computer is already too busy, and a
 * document that is far too large for one print is refused. A full audit print of 20,000 rows froze a PC.
 * The limits are a choice on each computer (Settings > Display > This computer). Standard: memory 95 %, processor 80 %.
 * The numbers come from the program's own window (Electron main process: system memory and a 0.4 s processor sample).
 * When the numbers cannot be read the job is allowed: this guard must never block work by mistake.
 */
export type LoadLimits = { memory: number; cpu: number };
/** 0 = no limit. */
export const DEFAULT_LOAD_LIMITS: LoadLimits = { memory: 95, cpu: 80 };
export const MEMORY_LIMIT_CHOICES = [80, 85, 90, 95, 98, 0];
export const CPU_LIMIT_CHOICES = [80, 90, 95, 0];
export const LOAD_LIMITS_KEY = "sjmr.load-limits";
/** This window's own memory: near its fixed end the window itself would stop, so this limit is not a choice. */
export const WINDOW_MEMORY_LIMIT_PCT = 80;
export const PRINT_MAX_HTML_CHARS = 6_000_000;

export type MachineLoad = { memoryPct?: number; cpuPct?: number; heapPct?: number };

const choice = (value: unknown, choices: number[], standard: number) => (typeof value === "number" && choices.includes(value) ? value : standard);

export function readLoadLimits(storage: Pick<Storage, "getItem"> | null | undefined): LoadLimits {
  try {
    const raw = JSON.parse(storage?.getItem(LOAD_LIMITS_KEY) || "{}") as Partial<LoadLimits> | null;
    return { memory: choice(raw?.memory, MEMORY_LIMIT_CHOICES, DEFAULT_LOAD_LIMITS.memory), cpu: choice(raw?.cpu, CPU_LIMIT_CHOICES, DEFAULT_LOAD_LIMITS.cpu) };
  } catch {
    return { ...DEFAULT_LOAD_LIMITS };
  }
}

/** Only a choice that differs from the standard is kept, so a later standard reaches everybody else. Returns false when it was not saved. */
export function writeLoadLimits(storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined, limits: LoadLimits): boolean {
  try {
    if (!storage) return false;
    const own: Partial<LoadLimits> = {};
    if (limits.memory !== DEFAULT_LOAD_LIMITS.memory) own.memory = limits.memory;
    if (limits.cpu !== DEFAULT_LOAD_LIMITS.cpu) own.cpu = limits.cpu;
    if (Object.keys(own).length) storage.setItem(LOAD_LIMITS_KEY, JSON.stringify(own));
    else storage.removeItem(LOAD_LIMITS_KEY);
    return true;
  } catch {
    return false;
  }
}

export function loadVerdict(load: MachineLoad, limits: LoadLimits = DEFAULT_LOAD_LIMITS): string {
  const over: string[] = [];
  const check = (value: number | undefined, limit: number, name: string) => {
    if (limit > 0 && Number.isFinite(value) && (value as number) > limit) over.push(`${name} ${Math.round(value as number)}%, limit ${limit}%`);
  };
  check(load.memoryPct, limits.memory, "memory");
  check(load.cpuPct, limits.cpu, "processor");
  if (over.length)
    return `This computer is busy (${over.join("; ")}). Nothing was started. Close other programs or wait a minute, then try again. The limit can be changed in Settings > Display > This computer.`;
  check(load.heapPct, WINDOW_MEMORY_LIMIT_PCT, "memory of this SJMR window");
  return over.length ? `This SJMR window is nearly full (${over.join("")}). Nothing was started. Save your work, close SJMR and open it again.` : "";
}

export function printSizeVerdict(html: string): string {
  return html.length > PRINT_MAX_HTML_CHARS
    ? "This report is too large to print in one go and could freeze the computer. Nothing was started. Use Export (Excel) for the full list, or narrow the dates."
    : "";
}

function rendererHeapPct(): number | undefined {
  const mem = (typeof performance !== "undefined" ? (performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory : undefined);
  return mem && mem.jsHeapSizeLimit > 0 ? (mem.usedJSHeapSize / mem.jsHeapSizeLimit) * 100 : undefined;
}

/** Memory and processor of this computer now, or null when this window cannot read them (a phone or a browser). */
export async function readMachineLoad(): Promise<MachineLoad | null> {
  try {
    const bridge = officeBridge() as { resourceStatus?: () => Promise<MachineLoad> } | undefined;
    const load = bridge?.resourceStatus ? await bridge.resourceStatus() : null;
    return load && (Number.isFinite(load.memoryPct) || Number.isFinite(load.cpuPct)) ? load : null;
  } catch {
    return null;
  }
}

export function pcStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // storage can be blocked
  }
}

/** Empty text = go ahead. Otherwise the plain-words reason the job was not started. */
export async function heavyJobBlocked(): Promise<string> {
  const load: MachineLoad = { heapPct: rendererHeapPct(), ...(await readMachineLoad()) };
  return loadVerdict(load, readLoadLimits(pcStorage()));
}
