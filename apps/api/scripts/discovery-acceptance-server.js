// Explicit browser acceptance server using the configured real PostgreSQL database.
import 'dotenv/config';
import { createPool } from '../src/db.js';
import { createStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { startDiscoveryWorker } from '../src/discovery.worker.js';
import { hashPassword } from '../src/auth.js';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';

const db = createPool();
await db.query('SELECT id FROM products LIMIT 1');
const account = await createStore(db).createUser({ name: 'Discovery Acceptance', email: `discovery-test-${randomBytes(16).toString('hex')}@example.com`, passwordHash: await hashPassword('discovery acceptance passphrase') });
const metadata = new URL('../../../.artifacts/discovery-acceptance-user.json', import.meta.url);
await mkdir(new URL('.', metadata), { recursive: true });
await writeFile(metadata, JSON.stringify({ id: account.id, email: account.email }));
// This worker can never claim or expire another account's jobs.
const store = createStore(db, { workerUserId: account.id });
const stop = startDiscoveryWorker({ store, agentUrl: 'http://127.0.0.1:8011', token: process.env.AGENT_INTERNAL_TOKEN });
const server = createApp({ store, webOrigin: 'http://127.0.0.1:5174', secureCookies: false, agentUrl: 'http://127.0.0.1:8011' }).listen(5011, '127.0.0.1', () => console.log('Supabase acceptance API: http://127.0.0.1:5011'));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stop(); server.close(async () => { await db.end(); process.exit(0); }); });
