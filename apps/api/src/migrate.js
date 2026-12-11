import 'dotenv/config';
import { readFile, readdir } from 'node:fs/promises';
import { createPool } from './db.js';

const pool = createPool();
try {
  const directory = new URL('../migrations/', import.meta.url);
  const files = (await readdir(directory)).filter(file => /^\d+.*\.sql$/.test(file)).sort();
  for (const file of files) {
    await pool.query(await readFile(new URL(file, directory), 'utf8'));
    console.log(`Applied ${file}`);
  }
  console.log('MetaMate PostgreSQL schema is ready.');
} catch (error) {
  console.error('Migration failed:', error.code || 'connection failure');
  process.exitCode = 1;
} finally { await pool.end(); }
