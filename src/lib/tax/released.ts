/**
 * A country whose pack is registered (company can be opened, masters saved) but whose tax documents are not released yet
 * refuses to save a posting document, so nothing is posted with a single-component tax or another country's accounts.
 * India: until P5 (documents use the GST engine).
 */
import { activeRegime, packMeta } from "./meta.ts";

/** Empty text when the open company's tax rules can post this document; otherwise the reason to show. */
export function documentsProblem(feature: string): string {
  const meta = packMeta(activeRegime());
  if (meta.documents) return "";
  return `${feature} is not available yet for ${meta.name} companies in this version: the tax documents are not released. Nothing was saved.`;
}

export function assertDocumentsReleased(feature: string): void {
  const problem = documentsProblem(feature);
  if (problem) throw new Error(problem);
}
