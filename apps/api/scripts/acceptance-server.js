// Explicit, ephemeral browser-test server. Production always uses pg + DATABASE_URL.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/app.js';
import { createStore } from '../src/store.js';
import { startDiscoveryWorker } from '../src/discovery.worker.js';
import dotenv from 'dotenv';

const db = new PGlite();
await db.exec(await readFile(new URL('../migrations/001_initial.sql', import.meta.url), 'utf8'));
await db.exec(await readFile(new URL('../migrations/002_products.sql', import.meta.url), 'utf8'));
await db.exec(await readFile(new URL('../migrations/003_browser_demonstrations.sql', import.meta.url), 'utf8'));
await db.exec(await readFile(new URL('../migrations/004_browser_questions.sql', import.meta.url), 'utf8'));
await db.exec(await readFile(new URL('../migrations/005_session_chat.sql', import.meta.url), 'utf8'));
await db.exec(await readFile(new URL('../migrations/006_calls_and_handoff.sql', import.meta.url), 'utf8'));
await db.exec(await readFile(new URL('../migrations/007_team_departments.sql', import.meta.url), 'utf8'));
await db.exec(await readFile(new URL('../migrations/008_support_resolution.sql', import.meta.url), 'utf8'));
dotenv.config({ path: new URL('../.env', import.meta.url), quiet: true });
const store = createStore(db);
const stopWorker = startDiscoveryWorker({ store, agentUrl: 'http://127.0.0.1:8011', token: process.env.AGENT_INTERNAL_TOKEN });
const server = createApp({ store, webOrigin: 'http://127.0.0.1:5174', secureCookies: false, agentUrl: 'http://127.0.0.1:8011' }).listen(5011, '127.0.0.1', () => console.log('Ephemeral acceptance API: http://127.0.0.1:5011'));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopWorker(); server.close(async () => { await db.close(); process.exit(0); }); });
