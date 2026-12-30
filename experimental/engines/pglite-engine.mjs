import { PGlite } from '@electric-sql/pglite';
import { exactTextOids, sessionEngine } from './session-engine.mjs';

export async function createPgliteEngine({ dataDir, ...limits } = {}) {
  delete limits.statementTimeoutMs;
  const db = new PGlite({ dataDir, parsers: Object.fromEntries(exactTextOids.map(oid => [oid, x => x])) });
  await db.waitReady;
  const configure = async () => {
    await db.query("select set_config('TimeZone','UTC',false), set_config('DateStyle','ISO, YMD',false)");
  };
  await configure();
  return sessionEngine('pglite', {
    async acquire() {
      return {
        query: (text, params) => db.query(text, params),
        exec: text => db.exec(text),
        async reset() { await db.exec('ROLLBACK'); await db.exec('DISCARD ALL'); await configure(); },
      };
    },
    close: () => db.close(),
  }, limits);
}
