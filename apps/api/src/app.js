import express from 'express';
import cors from 'cors';
import healthRoutes from './routes/health.routes.js';
import { createAuth } from './auth.js';
import { productRoutes } from './products.routes.js';
import { browserDemoRoutes } from './browser-demo.routes.js';
import {chatRoutes} from './chat.routes.js';
import {callRoutes} from './calls.routes.js';
import {createCallService} from './calls.service.js';
import {callVoiceRoutes} from './calls.voice.js';
import {publicRagRoutes} from './public-rag.routes.js';

function parseAllowedOrigins(raw) {
  const list = String(raw || '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return list.length ? list : ['http://localhost:5173'];
}

export function isOriginAllowed(origin, allowedRaw) {
  if (!origin) return false;
  const clean = String(origin).trim().replace(/\/$/, '');
  const list = Array.isArray(allowedRaw) ? allowedRaw : parseAllowedOrigins(allowedRaw);
  return list.includes('*') || list.includes(clean);
}

export function createApp({ store, agentUrl = process.env.AGENT_BASE_URL || 'http://127.0.0.1:8000', fetchImpl = fetch, webOrigin = process.env.WEB_ORIGIN || 'http://localhost:5173', secureCookies = process.env.NODE_ENV === 'production', authLimit = 20,agentToken=process.env.AGENT_INTERNAL_TOKEN } = {}) {
  if (!store) throw new Error('A PostgreSQL store is required.');
  const allowedOrigins = parseAllowedOrigins([webOrigin, process.env.CORS_ORIGINS].filter(Boolean).join(','));
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(cors({
    origin: (origin, cb) => (!origin || isOriginAllowed(origin, allowedOrigins) ? cb(null, true) : cb(null, false)),
    credentials: true,
  }));
  // Browsers supply Origin on unsafe fetches. Reject missing/foreign origins
  // as well as HTML form submissions to protect all cookie-authenticated writes.
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (!isOriginAllowed(req.get('Origin'), allowedOrigins)) return res.status(403).json({ message: 'Request origin is not allowed.' });
      if (req.method !== 'DELETE' && !req.is('application/json')) return res.status(415).json({ message: 'Use application/json for API requests.' });
    }
    next();
  });
  const auth = createAuth({ store, secureCookies, authLimit });
  const calls=createCallService({store,agentUrl,token:agentToken,fetchImpl});
  const voiceRouter=callVoiceRoutes({store,service:calls,agentUrl,token:agentToken,fetchImpl});
  app.use('/api', (req,res,next)=>/^\/calls\/[^/]+\/(voice|speech\/[^/]+)$/.test(req.path)?auth.requireUser(req,res,()=>voiceRouter(req,res,next)):next());
  app.use(express.json({ limit: '32kb' }));
  app.use('/api/health', healthRoutes);
  app.use('/api/public', publicRagRoutes({ agentUrl, agentToken, fetchImpl }));
  app.locals.auth=auth;
  app.locals.calls=calls;
  app.use('/api/auth', auth.router);
  app.use('/api',auth.requireUser,callRoutes(store,app.locals.calls));
  app.use('/api/products', auth.requireUser, productRoutes(store));
  app.use('/api/sessions', auth.requireUser);
  app.get('/api/sessions', async (req, res) => {
    const limit = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) return res.status(400).json({ message: 'Invalid history pagination.' });
    res.json(await store.listSessions(req.user.id, limit, offset));
  });
  app.use('/api/sessions/:id', (req, res, next) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) return res.status(404).json({ message: 'Session not found.' });
    next();
  });
  app.get('/api/sessions/:id', async (req, res) => {
    const session = await store.getSession(req.user.id, req.params.id);
    if (!session) return res.status(404).json({ message: 'Session not found.' });
    res.json({ session });
  });
  app.use('/api/sessions/:id/browser-demos', browserDemoRoutes(store));
  app.use('/api/sessions/:id/chat',chatRoutes({store,agentUrl,fetchImpl,token:agentToken}));
  app.post('/api/sessions', async (req, res) => {
    const body = req.body || {};
    const fields = ['productName', 'productUrl', 'prospectName', 'prospectEmail', 'company', 'goal', 'mode', 'ownerEmail'];
    const input = Object.fromEntries(fields.map(key => [key, typeof body[key] === 'string' ? body[key].trim() : '']));
    if (Object.values(input).some(value => value.length > 2000)) return res.status(400).json({ message: 'Please keep each field under 2,000 characters.' });
    if (!input.productName || !input.prospectName || !input.goal) return res.status(400).json({ message: 'Product name, prospect name, and demo goal are required.' });
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email.test(input.prospectEmail)) return res.status(400).json({ message: 'Enter a valid prospect email.' });
    try {
      const url = new URL(input.productUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
      input.productUrl = url.href;
    } catch { return res.status(400).json({ message: 'Enter an HTTP or HTTPS product URL without credentials.' }); }
    if (!['agent', 'assisted'].includes(input.mode)) return res.status(400).json({ message: 'Choose a valid demo mode.' });
    if (input.mode === 'assisted' && !email.test(input.ownerEmail)) return res.status(400).json({ message: 'Enter a team member email for an assisted demo.' });
    if (input.mode === 'agent') input.ownerEmail = '';
    let product = null;
    if (body.productId) {
      if (typeof body.productId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.productId)) return res.status(400).json({ message: 'Invalid product reference.' });
      product = await store.getProduct(req.user.id, body.productId);
      if (!product) return res.status(404).json({ message: 'Product not found.' });
      if (product.status !== 'ready') return res.status(409).json({ message: 'Wait for product discovery to finish before using it in a demo.' });
      input.productName = product.name;
      input.productUrl = product.url;
    }
    let plan = null;
    try {
      const response = await fetchImpl(`${agentUrl}/plans`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, productKnowledge: product?.knowledge || null }), signal: AbortSignal.timeout(5000),
      });
      if (response.ok) {
        const candidate = await response.json();
        if (candidate.kind === 'outline' && Array.isArray(candidate.steps) && candidate.steps.length && candidate.steps.every(step => typeof step.title === 'string' && typeof step.description === 'string')) plan = candidate;
      }
    } catch { /* Session setup remains available when the planner is offline. */ }
    // Ownership always comes from the verified login, never the request body.
    const session = await store.createSession(req.user.id, { ...input, productId: product?.id || null, plan, planningStatus: plan ? 'outline_ready' : 'unavailable' });
    res.status(201).json({ session });
  });
  app.patch('/api/sessions/:id/status', async (req, res) => {
    const transitions = { prepared: ['rehearsing', 'cancelled'], rehearsing: ['completed', 'cancelled'], completed: [], cancelled: [] };
    const current = await store.getSession(req.user.id, req.params.id);
    if (!current) return res.status(404).json({ message: 'Session not found.' });
    const status = req.body?.status;
    const activeRun = await store.hasActiveBrowserDemo(req.user.id,current.id);
    if (activeRun && status !== 'cancelled') return res.status(409).json({ message:'Stop or finish the browser demo before changing this session.' });
    if (activeRun && status === 'cancelled') await store.cancelBrowserDemo(req.user.id,current.id,activeRun.id);
    if (!transitions[current.status]?.includes(status)) return res.status(409).json({ message: 'This status change is not allowed.' });
    const message = { rehearsing: 'Local rehearsal started. No live call is connected.', completed: 'Rehearsal completed.', cancelled: 'Session cancelled.' }[status];
    const session = await store.transition(req.user.id, current.id, current.status, status, message);
    if (!session) return res.status(409).json({ message: 'The session changed. Refresh and try again.' });
    res.json({ session });
  });
  app.use((error, req, res, next) => {
    if(error.safe)return res.status(error.status).json({message:error.message,code:error.code});
    if (error.type === 'entity.parse.failed') return res.status(400).json({ message: 'Request body must be valid JSON.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ message: 'Request is too large.' });
    console.error('API request failed:', error.code || 'internal error');
    res.status(500).json({ message: 'Unable to complete the request. Please try again.' });
  });
  return app;
}
