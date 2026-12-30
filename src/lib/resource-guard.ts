import { officeBridge } from "@/lib/office-bridge";

/**
 * Fix 164 (Owner): a heavy job (print / PDF / export of a large report) must not start while the computer is already above 80 %
 * memory or processor, and a document that is far too large for one print is refused. A full audit print of 20,000 rows froze a PC.
 * The numbers come from the program's own window (Electron main process: system memory and a 0.4 s processor sample).
 * When the numbers cannot be read the job is allowed: this guard must never block work by mistake.
 */
export const RESOURCE_LIMIT_PCT = 80;
export const PRINT_MAX_HTML_CHARS = 6_000_000;

export type MachineLoad = { memoryPct?: number; cpuPct?: number; heapPct?: number };

export function loadVerdict(load: MachineLoad, limit = RESOURCE_LIMIT_PCT): string {
  const over: string[] = [];
  if (Number.isFinite(load.memoryPct) && (load.memoryPct as number) > limit) over.push(`memory ${Math.round(load.memoryPct as number)}%`);
  if (Number.isFinite(load.cpuPct) && (load.cpuPct as number) > limit) over.push(`processor ${Math.round(load.cpuPct as number)}%`);
  if (Number.isFinite(load.heapPct) && (load.heapPct as number) > limit) over.push(`program memory ${Math.round(load.heapPct as number)}%`);
  return over.length ? `This computer is busy (${over.join(", ")}, limit ${limit}%). Nothing was started. Close other programs or wait a minute, then try again.` : "";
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

/** Empty text = go ahead. Otherwise the plain-words reason the job was not started. */
export async function heavyJobBlocked(): Promise<string> {
  const load: MachineLoad = { heapPct: rendererHeapPct() };
  try {
    const bridge = officeBridge() as { resourceStatus?: () => Promise<MachineLoad> } | undefined;
    if (bridge?.resourceStatus) Object.assign(load, await bridge.resourceStatus());
  } catch {
    /* numbers unavailable: allow */
  }
  return loadVerdict(load);
}
