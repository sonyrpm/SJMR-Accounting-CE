/**
 * The company a window was opened in. Every books request of the window carries it (`x-sjmr-company`), and the main PC refuses
 * the request when another company is open now, so a window that missed a company switch can never post into the wrong books.
 * Unbound (no value) = no check, as before.
 */
let bound = "";
let generationBound = "";

/**
 * Phase 5 (Plan v3 8.3): the books protocol version this window speaks. A company in the new database refuses saves from a
 * window that reports a lower version (or none) than its storage descriptor's minClientVersion.
 */
export const BOOKS_CLIENT_VERSION = "5.0.0";

export function bindCompany(id: string, generation?: number | string): void {
  bound = String(id || "");
  generationBound = generation === undefined || generation === null ? "" : String(generation);
}

/** The books generation the window signed in with (bumped when a company moves to the new database). */
export function boundGeneration(): string {
  return generationBound;
}

export function boundCompany(): string {
  return bound;
}

export function resetBoundCompany(): void {
  bound = "";
  generationBound = "";
}
