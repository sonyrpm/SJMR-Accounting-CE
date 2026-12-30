// Runtime boundary. PGlite stays the default and is returned unchanged (same instance, callbacks, worker lifecycle, NodeFS flush
// hooks and physical archives). Phase 5: a company whose storage descriptor says engine=native opens the native engine, only
// when the native flag is ON (OFF by default); otherwise ENGINE_BACKEND_UNAVAILABLE.
import { createEngine as createPgliteEngine } from './books-engine-client.mjs';
export { enginePaths } from './books-engine-client.mjs';

export const BOOKS_ENGINE_CONTRACT = Object.freeze({
  version: 1,
  backend: 'pglite',
  preservesLegacyResults: true,
  physicalArchive: 'pglite-datadir',
  transactionOwner: 'books-server-save-queue',
});

// Pre-merge review finding 1: the helpers live in books-engine-client.mjs (no import cycle) and are re-exported here.
export { commitRolledBack, commitRolledBackError, commitUncertainError, isCommitText, COMMIT_ROLLED_BACK_TEXT, COMMIT_UNCERTAIN_TEXT } from './books-engine-client.mjs';

export function createEngine(options, config = {}) {
  if (config.backend === 'native') {
    if (!config.nativeEnabled) {
      const error = new Error('This application currently supports PGlite books only; the native database is switched off.');
      error.code = 'ENGINE_BACKEND_UNAVAILABLE';
      throw error;
    }
    // Loaded only for a native company: the PGlite-only installer does not ship the pg driver (Phase 6 adds it).
    let real = null;
    const ready = import('./books-native-engine.mjs').then(m => { real = m.createNativeBooksEngine(config.native); return real.waitReady; });
    ready.catch(() => {});
    const need = () => { if (!real) throw Object.assign(new Error('The books engine is still starting.'), { code: 'ENGINE_CLOSED' }); return real; };
    return {
      kind: 'native',
      waitReady: ready,
      query: (t, p) => need().query(t, p),
      exec: t => need().exec(t),
      transaction: fn => need().transaction(fn),
      confirmFlush: () => need().confirmFlush(),
      baseline: (...a) => need().baseline(...a),
      dumpDataDir: (...a) => need().dumpDataDir(...a),
      read: (t, p) => need().read(t, p),
      get poolSize() { return real?.poolSize || 1; },
      get stats() { return real?.stats || null; },
      identity: () => real?.identity() || null,
      cancel: () => real ? real.cancel() : Promise.resolve(false),
      close: async () => { await ready.catch(() => {}); if (real) await real.close(); },
    };
  }
  if (config.backend !== undefined && config.backend !== 'pglite') {
    const error = new Error('This application currently supports PGlite books only; no native migration has been enabled.');
    error.code = 'ENGINE_BACKEND_UNAVAILABLE';
    throw error;
  }
  return createPgliteEngine(options, config);
}
