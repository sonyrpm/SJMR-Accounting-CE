import type { RegimePack } from "./types.ts";
import { AE_PACK } from "./packs/ae/index.ts";
import { IN_PACK } from "./packs/in/index.ts";
import { GEN_PACK } from "./packs/gen/index.ts";

/** Packs bundled in the program. New countries are added here. */
export const PACKS: Record<string, RegimePack> = { AE: AE_PACK, IN: IN_PACK, GEN: GEN_PACK };

export { DEFAULT_REGIME, normalizeRegime } from "./meta.ts";
import { resolveRegime } from "./meta.ts";

export function regimeFor(code: unknown): RegimePack {
  const id = resolveRegime(code);
  const pack = PACKS[id];
  if (!pack) throw new Error(`Tax regime "${id}" is not available in this version`);
  return pack;
}

export function availableRegimes(): { id: string; name: string; version: string }[] {
  return Object.values(PACKS).map((p) => ({ id: p.id, name: p.name, version: p.version }));
}
