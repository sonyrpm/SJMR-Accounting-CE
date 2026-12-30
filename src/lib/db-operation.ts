/**
 * Database operation lock (Fix 142). While a backup, restore, import, clear, reset, delete or similar operation runs in this window,
 * the menu and the screens are locked and a status bar shows what is happening. When it ends the bar shows the result and the
 * window is free again. This file holds the state and the rules; `components/operation-bar.tsx` draws it.
 */
import { useSyncExternalStore } from "react";

export type OpPhase = "idle" | "pending" | "running" | "done" | "failed";

export type OpMeta = {
  title: string;
  /** Named steps, in order. The bar lists them and marks the current one. */
  steps?: string[];
  /** Offer "Stop after this batch": only for work that is done in separate safe batches. */
  cancellable?: boolean;
};

export type OpState = {
  phase: OpPhase;
  id: number;
  title: string;
  steps: string[];
  stepIndex: number;
  step: string;
  detail: string;
  /** 0..1, or null when the work is one long step with no countable parts (the bar shows moving stripes). */
  fraction: number | null;
  startedAt: number;
  endedAt: number;
  message: string;
  /** failed only: true = some books changed, false = nothing changed, null = not known */
  booksChanged: boolean | null;
  cancellable: boolean;
  stopRequested: boolean;
};

const IDLE: OpState = {
  phase: "idle",
  id: 0,
  title: "",
  steps: [],
  stepIndex: -1,
  step: "",
  detail: "",
  fraction: null,
  startedAt: 0,
  endedAt: 0,
  message: "",
  booksChanged: null,
  cancellable: false,
  stopRequested: false,
};

let state: OpState = IDLE;
let counter = 0;
const listeners = new Set<() => void>();

function set(next: OpState) {
  state = next;
  for (const fn of [...listeners]) fn();
}

export const getOperation = () => state;
export function subscribeOperation(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export const useOperation = () => useSyncExternalStore(subscribeOperation, getOperation, () => IDLE);

/** True while the menu and screens must stay locked. */
export const operationLocked = () => state.phase === "running";

export function clampFraction(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

export function percentText(fraction: number | null): string {
  const f = clampFraction(fraction);
  return f == null ? "" : `${Math.floor(f * 100)}%`;
}

export function elapsedText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** A rough "left" time from the work done so far; empty when it is too early or not countable. */
export function remainingText(fraction: number | null, elapsedMs: number): string {
  const f = clampFraction(fraction);
  if (f == null || f < 0.05 || f >= 1 || elapsedMs < 4000) return "";
  return elapsedText((elapsedMs / f) * (1 - f));
}

export type OpHandle = {
  readonly id: number;
  /** Locks the window and shows the bar. Call it after any question to the person (PIN, confirmation). */
  start(meta?: Partial<OpMeta>): void;
  step(index: number | string, detail?: string): void;
  progress(fraction: number | null, detail?: string): void;
  done(message?: string): void;
  fail(message: string, booksChanged?: boolean | null): void;
  /** The person pressed "Stop after this batch". */
  stopRequested(): boolean;
  /** Ends with no bar (the person cancelled before any work). */
  abandon(): void;
};

const mine = (id: number, phases: OpPhase[]) => state.id === id && phases.includes(state.phase);

export function beginOperation(meta: OpMeta): OpHandle {
  if (state.phase === "running" || state.phase === "pending") throw new Error("Another database operation is running. Wait until it finishes.");
  counter += 1;
  const id = counter;
  set({ ...IDLE, phase: "pending", id, title: meta.title, steps: meta.steps ?? [], cancellable: Boolean(meta.cancellable) });
  return {
    id,
    start(next) {
      if (!mine(id, ["pending"])) return;
      const steps = next?.steps ?? state.steps;
      set({
        ...state,
        phase: "running",
        title: next?.title ?? state.title,
        steps,
        cancellable: next?.cancellable ?? state.cancellable,
        stepIndex: steps.length ? 0 : -1,
        step: steps[0] ?? "",
        startedAt: Date.now(),
      });
    },
    step(index, detail) {
      if (!mine(id, ["running"])) return;
      const i = typeof index === "number" ? index : state.steps.indexOf(index);
      set({
        ...state,
        stepIndex: i >= 0 ? i : state.stepIndex,
        step: typeof index === "string" ? index : state.steps[index] ?? state.step,
        detail: detail ?? "",
        fraction: null,
      });
    },
    progress(fraction, detail) {
      if (!mine(id, ["running"])) return;
      set({ ...state, fraction: clampFraction(fraction), detail: detail ?? state.detail });
    },
    done(message) {
      if (!mine(id, ["running", "pending"])) return;
      set({ ...state, phase: "done", fraction: state.stopRequested ? state.fraction : 1, stepIndex: state.stopRequested ? state.stepIndex : state.steps.length, endedAt: Date.now(), message: message ?? "", cancellable: false });
    },
    fail(message, booksChanged = null) {
      if (!mine(id, ["running", "pending"])) return;
      set({ ...state, phase: "failed", endedAt: Date.now(), message, booksChanged, cancellable: false });
    },
    stopRequested: () => state.id === id && state.stopRequested,
    abandon() {
      if (state.id === id) set({ ...IDLE, id });
    },
  };
}

export function requestStop() {
  if (state.phase === "running" && state.cancellable) set({ ...state, stopRequested: true });
}

/** Closes the result bar (done or failed). A running operation cannot be closed. */
export function dismissOperation() {
  if (state.phase === "done" || state.phase === "failed") set({ ...IDLE, id: state.id });
}

/**
 * Runs `fn` as an operation. `fn` calls `op.start()` when the real work begins (after PIN and confirmation questions); with
 * `startNow` the lock starts at once. Returning `false` means the person cancelled: the bar is not shown.
 */
export async function runOperation<T>(meta: OpMeta & { startNow?: boolean; doneMessage?: string }, fn: (op: OpHandle) => Promise<T>): Promise<T> {
  const op = beginOperation(meta);
  if (meta.startNow) op.start();
  try {
    const result = await fn(op);
    if (result === false) op.abandon();
    else if (getOperation().id === op.id && getOperation().phase === "running") op.done(meta.doneMessage);
    else if (getOperation().id === op.id && getOperation().phase === "pending") op.abandon();
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : "The operation failed.";
    if (getOperation().id === op.id && getOperation().phase === "pending") op.abandon();
    else op.fail(message, null);
    throw err;
  }
}

/** Test helper: back to idle. */
export function resetOperationForTest() {
  set({ ...IDLE });
}
