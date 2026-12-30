import { parentPort, workerData } from 'node:worker_threads';
import { createPgliteEngine } from './pglite-engine.mjs';

const engine = await createPgliteEngine({ dataDir: workerData.dataDir });
let session = await engine.openSession();
let chain = Promise.resolve();
parentPort.postMessage({ ready: true });
parentPort.on('message', message => {
  chain = chain.then(async () => {
    try {
      let result;
      if (message.op === 'query') result = await session.query(...message.args);
      else if (message.op === 'exec') result = await session.exec(...message.args);
      else if (message.op === 'reset') { await session.close(); session = await engine.openSession(); }
      else if (message.op === 'close') { await session.close(); await engine.close(); }
      else throw new Error('Unknown experimental worker operation');
      parentPort.postMessage({ id: message.id, result });
    } catch (error) {
      // Do not transfer SQL, bound values or connection details into diagnostics.
      parentPort.postMessage({ id: message.id, error: { message: 'PGlite worker operation failed', code: error.code || 'WORKER_ERROR' } });
    }
  });
});
