import { randomUUID } from 'node:crypto';
import { createProductStore } from './products.store.js';
import { createBrowserDemoStore } from './browser-demo.store.js';
import {createChatStore} from './chat.store.js';
import {createOrganizationStore} from './organizations.store.js';
import {createCallStore} from './calls.store.js';
import {createHandoffStore} from './handoff.store.js';
import {createSupportDashboardStore} from './support-dashboard.store.js';
import {createBookingStore} from './booking.store.js';
import {createAnalyticsStore} from './analytics.store.js';
import {createCustomerDashboardStore} from './customer-dashboard.store.js';

const sessionColumns = `d.id, d.status, d.details, d.created_at, d.updated_at,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('at', e.created_at, 'type', e.event_type, 'message', e.message, 'context', e.context) ORDER BY e.created_at, e.id)
    FROM demo_events e WHERE e.session_id = d.id AND e.user_id = d.user_id), '[]'::jsonb) AS events`;
const serialize = row => row && ({ ...row.details, id: row.id, status: row.status, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(), events: row.events });

export function createStore(db, options = {}) {
  return {
    ...createProductStore(db, options),
    ...createBrowserDemoStore(db, options),
    ...createChatStore(db),
    ...createOrganizationStore(db),
    ...createCallStore(db),
    ...createHandoffStore(db),
    ...createSupportDashboardStore(db),
    ...createBookingStore(db),
    ...createAnalyticsStore(db),
    ...createCustomerDashboardStore(db),
    async createUser({ name, email, passwordHash }) {
      const { rows } = await db.query('INSERT INTO users(id, name, email, password_hash) VALUES($1, $2, $3, $4) RETURNING id, name, email', [randomUUID(), name, email, passwordHash]);
      return rows[0];
    },
    async findUser(email) {
      return (await db.query('SELECT id, name, email, password_hash FROM users WHERE email = $1', [email])).rows[0];
    },
    async createLogin(userId, tokenHash, expiresAt) {
      await db.query('DELETE FROM auth_sessions WHERE expires_at <= now()');
      await db.query('INSERT INTO auth_sessions(token_hash, user_id, expires_at) VALUES($1, $2, $3)', [tokenHash, userId, expiresAt]);
    },
    async getLogin(tokenHash) {
      return (await db.query(`SELECT u.id, u.name, u.email FROM auth_sessions a JOIN users u ON u.id = a.user_id
        WHERE a.token_hash = $1 AND a.expires_at > now()`, [tokenHash])).rows[0];
    },
    async deleteLogin(tokenHash) {
      await db.query('DELETE FROM auth_sessions WHERE token_hash = $1', [tokenHash]);
    },
    async listSessions(userId, limit, offset) {
      const { rows } = await db.query(`SELECT ${sessionColumns} FROM demo_sessions d WHERE d.user_id = $1
        ORDER BY d.created_at DESC, d.id DESC LIMIT $2 OFFSET $3`, [userId, limit + 1, offset]);
      return { sessions: rows.slice(0, limit).map(serialize), hasMore: rows.length > limit };
    },
    async getSession(userId, id) {
      return serialize((await db.query(`SELECT ${sessionColumns} FROM demo_sessions d WHERE d.user_id = $1 AND d.id = $2`, [userId, id])).rows[0]);
    },
    async createSession(userId, details) {
      const id = randomUUID();
      await db.query(`WITH inserted AS (
        INSERT INTO demo_sessions(id, user_id, status, details) VALUES($1, $2, 'prepared', $3::jsonb) RETURNING id, user_id
      ) INSERT INTO demo_events(user_id, session_id, event_type, message)
        SELECT user_id, id, 'prepared', 'Demo setup saved.' FROM inserted`, [id, userId, JSON.stringify(details)]);
      return this.getSession(userId, id);
    },
    async transition(userId, id, from, to, message) {
      // Conditional update and event insert are atomic, including concurrent requests.
      const result = await db.query(`WITH updated AS (
        UPDATE demo_sessions SET status = $4, updated_at = now()
        WHERE user_id = $1 AND id = $2 AND status = $3 RETURNING id, user_id
      ) INSERT INTO demo_events(user_id, session_id, event_type, message)
        SELECT user_id, id, $4, $5 FROM updated RETURNING session_id`, [userId, id, from, to, message]);
      return result.rows.length ? this.getSession(userId, id) : null;
    },
  };
}
