import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { isIP } from 'node:net';

export function normalizeProductUrl(value) {
  if (typeof value !== 'string' || value.length > 2000) throw new Error('Enter a website URL under 2,000 characters.');
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port || isIP(url.hostname) || url.hostname.includes(':') || !url.hostname.includes('.') || /(^|\.)(localhost|local|internal|test|invalid)$/.test(url.hostname)) throw new Error('Enter a public HTTP or HTTPS website URL without credentials or custom ports.');
  url.hash = '';
  return url.href;
}

export function productRoutes(store) {
  const router = Router();
  const limiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: Number(process.env.PRODUCT_DISCOVERY_LIMIT || 100), keyGenerator: req => req.user.id,
    standardHeaders: 'draft-8', legacyHeaders: false, message: { message: 'Discovery limit reached. Try again in an hour.' } });
  router.post('/', limiter, async (req, res) => {
    let url;
    try { url = normalizeProductUrl(req.body?.url); }
    catch (error) { return res.status(400).json({ message: error.message.startsWith('Invalid URL') ? 'Enter a valid website URL.' : error.message }); }
    const product = await store.registerProduct(req.user.id, url);
    res.status(['queued', 'discovering'].includes(product.status) ? 202 : 200).json({ product });
  });
  router.get('/', async (req, res) => {
    const offset = Number(req.query.offset || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return res.status(400).json({ message: 'Invalid pagination.' });
    res.json(await store.listProducts(req.user.id, offset));
  });
  router.use('/:id', (req, res, next) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) return res.status(404).json({ message: 'Product not found.' });
    next();
  });
  router.get('/:id', async (req, res) => {
    const product = await store.getProduct(req.user.id, req.params.id);
    if (!product) return res.status(404).json({ message: 'Product not found.' });
    res.json({ product });
  });
  router.patch('/:id', async (req, res) => {
    const current = await store.getProduct(req.user.id, req.params.id);
    if (!current) return res.status(404).json({ message: 'Product not found.' });
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : undefined;
    if (name !== undefined && (!name || name.length > 200)) {
      return res.status(400).json({ message: 'Product name must be 1–200 characters.' });
    }
    let url;
    if (req.body?.url !== undefined) {
      try { url = normalizeProductUrl(req.body.url); }
      catch (error) { return res.status(400).json({ message: error.message }); }
    }
    const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim().slice(0, 2000) : undefined;
    try {
      const product = await store.updateProduct(req.user.id, req.params.id, { name, url, summary });
      res.json({ product });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ message: 'You already have a product with this URL.' });
      throw error;
    }
  });
  router.delete('/:id', async (req, res) => {
    try {
      const deleted = await store.deleteProduct(req.user.id, req.params.id);
      if (!deleted) return res.status(404).json({ message: 'Product not found.' });
      if (deleted.activeConflict) return res.status(409).json({ message: 'Cannot delete a product while a live call is active. End the call first.' });
      res.json({ deleted: true, id: deleted.id });
    } catch (error) {
      if (error.code === '23503') return res.status(409).json({ message: 'Cannot delete a product that is still referenced by another record.' });
      throw error;
    }
  });
  router.put('/:id/login', async (req, res) => {
    const current = await store.getProduct(req.user.id, req.params.id);
    if (!current) return res.status(404).json({ message: 'Product not found.' });
    const loginUrl = typeof req.body?.loginUrl === 'string' ? req.body.loginUrl.trim().slice(0, 2000) : '';
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().slice(0, 500) : '';
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 500) : '';
    if (loginUrl) {
      try { normalizeProductUrl(loginUrl); }
      catch (error) { return res.status(400).json({ message: error.message }); }
    }
    const config = (!loginUrl && !username && !password) ? null : { loginUrl, username, password };
    const product = await store.updateProductLogin(req.user.id, req.params.id, config);
    res.json({ product });
  });
  router.post('/:id/retry', limiter, async (req, res) => {
    const current = await store.getProduct(req.user.id, req.params.id);
    if (!current) return res.status(404).json({ message: 'Product not found.' });
    const product = await store.retryProduct(req.user.id, req.params.id);
    if (!product) return res.status(409).json({ message: 'Only failed discoveries can be retried.' });
    res.status(202).json({ product });
  });
  return router;
}
