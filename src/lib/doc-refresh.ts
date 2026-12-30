/** Pure rules for showing a saved document on the first open. */

export const SAVED_REFRESH_FAILED = "Saved; could not refresh current details — Retry refresh.";

export const DOC_CHANGED_ELSEWHERE = "This document changed after you started editing. Your unsaved edits are still here.";

export type FetchGate = { started: boolean; settled: boolean };

export function reduceFetchGate(gate: FetchGate, event: { fetching: boolean; success: boolean }): FetchGate {
  if (gate.settled) return gate;
  if (event.fetching) return { started: true, settled: false };
  if (gate.started && event.success) return { started: true, settled: true };
  return gate;
}

export function editorReady(gate: FetchGate, hasData: boolean) {
  return gate.started && gate.settled && hasData;
}

export function shouldAdoptCommitted(input: {
  clean: boolean;
  documentId: string;
  previousToken: string;
  nextToken: string;
}): "keep" | "adopt" | "conflict" {
  if (!input.documentId || !input.nextToken) return "keep";
  if (!input.previousToken || input.previousToken === input.nextToken) return "keep";
  return input.clean ? "adopt" : "conflict";
}

export function responseIsCurrent(requestSeq: number, appliedSeq: number) {
  return requestSeq >= appliedSeq;
}

export function draftKeepsLocalEdit(input: { baseline: string; current: string; saving: boolean }) {
  if (input.saving || !input.baseline) return false;
  return input.current !== input.baseline;
}

export function saveNotice(savedLabel: string, refreshFailed: boolean) {
  return refreshFailed ? SAVED_REFRESH_FAILED : savedLabel;
}

export type DocSavedEvent = { company: string; kind: string; id: string };

export function docSavedEvent(input: DocSavedEvent): DocSavedEvent {
  return {
    company: String(input.company || "").slice(0, 120),
    kind: String(input.kind || "").slice(0, 40),
    id: String(input.id || "").slice(0, 80),
  };
}
