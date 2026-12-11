import { randomUUID } from 'node:crypto';

const present = row => row && ({
  id: row.id,
  url: row.url,
  name: row.name,
  status: row.status,
  knowledge: row.knowledge,
  error: row.error,
  loginSummary: row.login_config ? { loginUrl: row.login_config.loginUrl || '', username: row.login_config.username || '', configured: true } : null,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString()
});

export function createProductStore(db, { workerUserId = null } = {}) {
  return {
    async registerProduct(userId, url) {
      const result = await db.query(`INSERT INTO products(id, user_id, url, name) VALUES($1, $2, $3, $4)
        ON CONFLICT(user_id, url) DO UPDATE SET url = EXCLUDED.url RETURNING *`, [randomUUID(), userId, url, new URL(url).hostname]);
      return present(result.rows[0]);
    },
    async listProducts(userId, offset = 0) {
      const { rows } = await db.query('SELECT * FROM products WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 51 OFFSET $2', [userId, offset]);
      return { products: rows.slice(0, 50).map(present), hasMore: rows.length > 50 };
    },
    async getProduct(userId, id) {
      return present((await db.query('SELECT * FROM products WHERE user_id = $1 AND id = $2', [userId, id])).rows[0]);
    },
    async updateProduct(userId, id, { name, url, summary } = {}) {
      const current = (await db.query('SELECT * FROM products WHERE user_id = $1 AND id = $2', [userId, id])).rows[0];
      if (!current) return null;
      const nextName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : current.name;
      const nextUrl = typeof url === 'string' && url.trim() ? url.trim() : current.url;
      let nextKnowledge = current.knowledge;
      if (typeof summary === 'string' && current.knowledge && typeof current.knowledge === 'object') {
        nextKnowledge = { ...current.knowledge, summary: summary.trim().slice(0, 2000) };
      }
      const { rows } = await db.query(
        `UPDATE products SET name = $3, url = $4, knowledge = $5::jsonb, updated_at = now()
         WHERE user_id = $1 AND id = $2 RETURNING *`,
        [userId, id, nextName, nextUrl, nextKnowledge ? JSON.stringify(nextKnowledge) : null],
      );
      return present(rows[0]);
    },
    async deleteProduct(userId, id) {
      const existing = (await db.query('SELECT id FROM products WHERE user_id = $1 AND id = $2', [userId, id])).rows[0];
      if (!existing) return null;
      const activeConv = (await db.query('SELECT id FROM conversations WHERE product_id = $1 AND ended_at IS NULL LIMIT 1', [id])).rows[0];
      if (activeConv) return { activeConflict: true };
      await db.query('DELETE FROM conversations WHERE product_id = $1 AND ended_at IS NOT NULL', [id]);
      const { rows } = await db.query('DELETE FROM products WHERE user_id = $1 AND id = $2 RETURNING id', [userId, id]);
      return rows[0] || null;
    },
    async updateProductLogin(userId, id, loginConfig) {
      return present((await db.query(`UPDATE products SET login_config = $3::jsonb, updated_at = now()
        WHERE user_id = $1 AND id = $2 RETURNING *`, [userId, id, loginConfig ? JSON.stringify(loginConfig) : null])).rows[0]);
    },
    async retryProduct(userId, id) {
      return present((await db.query(`UPDATE products SET status = 'queued', error = NULL, attempts = 0, locked_until = NULL,
        lease_id = NULL, updated_at = now() WHERE user_id = $1 AND id = $2 AND status = 'failed' RETURNING *`, [userId, id])).rows[0]);
    },
    async claimProduct() {
      await db.query(`UPDATE products SET status = 'failed', error = 'Discovery was interrupted twice. Please retry.',
        locked_until = NULL, lease_id = NULL, updated_at = now() WHERE status = 'discovering' AND locked_until < now() AND attempts >= 2
        AND ($1::uuid IS NULL OR user_id = $1)`, [workerUserId]);
      const { rows } = await db.query(`WITH next AS (
        SELECT id FROM products WHERE (status = 'queued' OR (status = 'discovering' AND locked_until < now())) AND attempts < 2
        AND ($2::uuid IS NULL OR user_id = $2)
        ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1
      ) UPDATE products p SET status = 'discovering', attempts = attempts + 1, lease_id = $1,
        locked_until = now() + interval '6 minutes', updated_at = now()
        FROM next WHERE p.id = next.id RETURNING p.*`, [randomUUID(), workerUserId]);
      return rows[0];
    },
    async finishProduct(id, leaseId, knowledge, error = null) {
      await db.query(`UPDATE products SET status = $3, knowledge = $4::jsonb, error = $5,
        name = COALESCE($6, name), locked_until = NULL, lease_id = NULL, updated_at = now()
        WHERE id = $1 AND lease_id = $2 AND status = 'discovering'`, [id, leaseId, error ? 'failed' : 'ready', knowledge ? JSON.stringify(knowledge) : null, error, knowledge?.productName || null]);
    },
  };
}
