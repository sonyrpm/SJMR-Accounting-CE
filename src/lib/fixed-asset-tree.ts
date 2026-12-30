/** Parent link is by account id. Codes such as 4001-001 are only the display number. */

export function isCategoryParentCode(code: string) {
  return code === "4001" || code === "4002" || code === "4003";
}

export function isContraAsset(code: string, kind: string) {
  return code === "4004" || kind === "accum-dep";
}

export function isRollupParent(code: string, childCount: number) {
  return childCount > 0 || isCategoryParentCode(code);
}

export function nextChildCode(parentCode: string, used: Iterable<string>) {
  const parent = String(parentCode || "").trim();
  if (!parent) return "";
  const re = new RegExp("^" + parent.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "-(\\d+)$");
  const taken = new Set([...used].map((code) => String(code || "").trim()).filter(Boolean));
  let max = 0;
  let found = false;
  for (const code of taken) {
    const hit = code.match(re);
    if (!hit) continue;
    found = true;
    const n = parseInt(hit[1], 10);
    if (n > max) max = n;
  }
  let n = found ? max + 1 : 1;
  while (n <= 999) {
    const code = `${parent}-${String(n).padStart(3, "0")}`;
    if (!taken.has(code)) return code;
    n += 1;
  }
  return "";
}

export function isChildCode(parentCode: string, code: string) {
  const parent = String(parentCode || "").trim();
  const clean = String(code || "").trim();
  if (!parent || parent === "4004") return false;
  return new RegExp(`^${parent.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d{3}$`).test(clean);
}

export function childCodeAllowed(parentCode: string, code: string, used: Iterable<string>) {
  const clean = String(code || "").trim();
  if (!isChildCode(parentCode, clean)) return false;
  if (clean === "4001" || clean === "4002" || clean === "4003" || clean === "4004") return false;
  return ![...used].includes(clean);
}

export type ParentRow = {
  id: string;
  code: string;
  kind: string;
  active: boolean;
  parentId: string;
};

export function parentRejection(row: ParentRow | null, childId = ""): string {
  if (!row) return "Choose a parent fixed-asset account.";
  if (isContraAsset(row.code, row.kind)) return "Accumulated depreciation cannot be a parent.";
  if (!row.active) return "That parent account is inactive.";
  if (row.kind !== "fixed-asset") return "The parent must be a fixed asset, not another account type.";
  if (row.parentId) return "Choose a top-level fixed asset such as Cars, Furniture, or Computers.";
  if (childId && row.id === childId) return "An account cannot be its own parent.";
  return "";
}

/** Walk parent ids. True when the link would loop. */
export function parentCycle(childId: string, parentId: string, parentOf: Map<string, string>) {
  let cursor = parentId;
  const seen = new Set<string>();
  while (cursor) {
    if (cursor === childId || seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = parentOf.get(cursor) || "";
  }
  return false;
}
