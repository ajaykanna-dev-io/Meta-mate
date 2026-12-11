
import dotenv from 'dotenv';
import { createApp } from './app.js';
import { createPool } from './db.js';
import { createStore } from './store.js';
import { startDiscoveryWorker } from './discovery.worker.js';
import {createServer} from 'node:http';
import {attachCallSockets} from './calls.socket.js';

dotenv.config();

const pool = createPool();
try {
  await pool.query('SELECT id FROM users LIMIT 1');
  await pool.query('SELECT id FROM conversations LIMIT 1');
} catch (error) {
  console.error('PostgreSQL is not ready. Check DATABASE_URL and run npm run db:migrate.', error.code || 'connection failure');
  await pool.end();
  process.exit(1);
}
const store = createStore(pool);
const app = createApp({ store });
const stopWorker = startDiscoveryWorker({ store, agentUrl: process.env.AGENT_BASE_URL || 'http://127.0.0.1:8000', token: process.env.AGENT_INTERNAL_TOKEN,onBrowserEvent:(...args)=>app.locals.calls.emit(...args) });

// Server
const PORT = process.env.PORT || 5000;

const server = createServer(app);
const io=attachCallSockets(server,{app,store});
const callCleanup=setInterval(async()=>{try{for(const call of await store.expiredCalls())await app.locals.calls.end(call.customer_id,call.id);}catch(error){console.error('Call cleanup failed:',error.code||'service error');}},30000);callCleanup.unref();
server.listen(PORT, () => {
  console.log(`MetaMate API running on http://localhost:${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { clearInterval(callCleanup);stopWorker(); io.close(); server.close(async () => { await pool.end(); process.exit(0); }); });
}
