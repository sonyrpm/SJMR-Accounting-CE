/**
 * One save at a time per window (Fix 99).
 *
 * Two saves started together in one window share one database session, so `withTx` saw the second as "nested" and used a
 * savepoint inside the first save's transaction: the second reported success, then the first one's rollback erased both.
 * Every POST (and any handler marked serial) now waits for the one before it. A save that is part of another save (the
 * POS bill saving its invoice and receipt) is marked with `nested` and runs straight away inside its parent.
 */
export function createSaveQueue(waitLimitMs = 180_000) {
  let tail: Promise<unknown> = Promise.resolve();
  let nestedNext = false;

  /** Mark the very next call as part of the save that is running now. */
  function nested<T>(run: () => Promise<T>): Promise<T> {
    nestedNext = true;
    try {
      return run();
    } finally {
      nestedNext = false;
    }
  }

  /** Run `job` after every earlier save has finished (a failed save never blocks the next one). */
  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const isNested = nestedNext;
    nestedNext = false;
    if (isNested) return job();
    const previous = tail;
    const turn = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        previous.catch(() => undefined),
        // a save that never ends must not freeze every later save for good
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, waitLimitMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
      return job();
    })();
    tail = turn.catch(() => undefined);
    return turn;
  }

  /** True while the next call is marked as part of the running save (Phase 2b: such calls are never merged with another click). */
  function isNestedNext() {
    return nestedNext;
  }

  return { enqueue, nested, isNestedNext };
}

export const saveQueue = createSaveQueue();

/** Use around a save that a running save starts itself: `await insideSave(() => saveInvoice({ data }))`. */
export const insideSave = saveQueue.nested;
