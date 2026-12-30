import { Worker } from 'node:worker_threads';
import { engineError, sessionEngine } from './session-engine.mjs';

// A forced deadline permanently poisons this engine. Never reopen an empty memory
// database or a stale on-disk copy as an automatic "recovery".
export async function createIsolatedPgliteEngine({ dataDir, operationTimeoutMs = 5000, startupTimeoutMs = 15000, ...limits } = {}) {
  if (![operationTimeoutMs, startupTimeoutMs].every(x => Number.isSafeInteger(x) && x > 0)) throw new RangeError('Positive worker deadlines are required');
  const worker = new Worker(new URL('./pglite-query-worker.mjs', import.meta.url), { workerData: { dataDir } });
  const pending = new Map();
  let sequence = 0;
  let dead = false;
  let stopped;
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  function stop(code) {
    if (dead) return stopped;
    dead = true;
    const error = engineError(code, 'Isolated database stopped; reconcile before reopening or retrying');
    readyReject(error);
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); }
    pending.clear();
    stopped = worker.terminate();
    return stopped;
  }
  worker.on('message', message => {
    if (message.ready) { readyResolve(); return; }
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id); clearTimeout(item.timer);
    if (message.error) item.reject(engineError(message.error.code, message.error.message));
    else item.resolve(message.result);
  });
  worker.on('error', () => { stop('WORKER_STOPPED_OUTCOME_UNKNOWN'); });
  worker.on('exit', () => { stop('WORKER_STOPPED_OUTCOME_UNKNOWN'); });
  const startup = setTimeout(() => stop('WORKER_STARTUP_TIMEOUT'), startupTimeoutMs);
  try { await ready; } catch (error) { await stopped; throw error; } finally { clearTimeout(startup); }
  function rpc(op, ...args) {
    if (dead) return Promise.reject(engineError('WORKER_STOPPED', 'Isolated engine cannot be reused after termination'));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => stop('OPERATION_OUTCOME_UNKNOWN'), operationTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      try { worker.postMessage({ id, op, args }); }
      catch { stop('WORKER_STOPPED_OUTCOME_UNKNOWN'); }
    });
  }
  return sessionEngine('pglite', {
    immediateAbort: true,
    operationDeadline: true,
    async acquire() { return {
      query: (text, params) => rpc('query', text, params),
      exec: text => rpc('exec', text),
      cancel: () => stop('OPERATION_OUTCOME_UNKNOWN'),
      async reset() {
        if (dead) { await stopped; throw engineError('WORKER_STOPPED', 'Reconciliation is required before reopening'); }
        await rpc('reset');
      },
    }; },
    async close() {
      try { if (!dead) await rpc('close'); }
      finally { await stop('ENGINE_CLOSED'); }
    },
  }, limits);
}
