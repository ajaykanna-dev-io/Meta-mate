import pg from 'pg';

export function createPool() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required. Configure PostgreSQL in apps/api/.env and run npm run db:migrate.');
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
  });
  pool.on('error', error => console.error('PostgreSQL pool error:', error.code || 'connection failure'));
  return pool;
}
