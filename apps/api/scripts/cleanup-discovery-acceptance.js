// Removes only the exact temporary account recorded by test-discovery-flow.py.
import 'dotenv/config';
import { readFile, unlink } from 'node:fs/promises';
import { createPool } from '../src/db.js';

const path = new URL('../../../.artifacts/discovery-acceptance-user.json', import.meta.url);
const account = JSON.parse(await readFile(path, 'utf8'));
if (!/^discovery-test-[a-f0-9]{32}@example\.com$/.test(account.email)) throw new Error('Refusing to remove an account outside the acceptance-test namespace.');
const db = createPool();
try {
  const result = await db.query('DELETE FROM users WHERE id = $1 AND email = $2 RETURNING id', [account.id, account.email]);
  console.log(`Removed ${result.rows.length} temporary acceptance account; its test records cascade.`);
  await unlink(path);
} finally { await db.end(); }
