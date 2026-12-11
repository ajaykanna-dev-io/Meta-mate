import { Router } from 'express';
import { randomBytes, scrypt, createHash, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { rateLimit } from 'express-rate-limit';

const derive = promisify(scrypt);
const scryptOptions = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const lifetime = 7 * 24 * 60 * 60 * 1000;
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// A valid dummy hash makes unknown-email logins do the same password work.
const dummyHash = `scrypt:${'00'.repeat(16)}:${'00'.repeat(64)}`;

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await derive(password, salt, 64, scryptOptions);
  return `scrypt:${salt}:${hash.toString('hex')}`;
}
export async function verifyPassword(password, stored) {
  const [algorithm, salt, expected] = stored.split(':');
  if (algorithm !== 'scrypt' || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{128}$/.test(expected)) return false;
  const actual = await derive(password, salt, 64, scryptOptions);
  return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}

export function createAuth({ store, secureCookies = process.env.NODE_ENV === 'production', authLimit = 20 }) {
  const cookieName = secureCookies ? '__Host-metamate_session' : 'metamate_session';
  const sameSite = process.env.COOKIE_SAMESITE || (secureCookies ? 'none' : 'lax');
  const cookieOptions = { httpOnly: true, secure: secureCookies, sameSite, path: '/' };
  function readToken(req) {
    const value = (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
  }
  async function issue(req, res, user) {
    const previous = readToken(req);
    if (previous) await store.deleteLogin(tokenHash(previous));
    const token = randomBytes(32).toString('hex');
    await store.createLogin(user.id, tokenHash(token), new Date(Date.now() + lifetime));
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: lifetime });
  }
  const authenticate=async req=>{const token=readToken(req);return token?await store.getLogin(tokenHash(token)):null;};
  const requireUser = async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const user = await authenticate(req);
    if (!user) return res.status(401).json({ message: 'Please sign in to continue.' });
    req.user = user;
    next();
  };
  const router = Router();
  const identity=async user=>({id:user.id,name:user.name,email:user.email,workspaces:await store.listOrganizations(user.id)});
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: authLimit, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { message: 'Too many authentication attempts. Try again in 15 minutes.' } });
  router.post('/register', limiter, async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;
    if (!name || name.length > 120 || email.length > 254 || !emailPattern.test(email) || typeof password !== 'string' || password.length < 15 || password.length > 128) {
      return res.status(400).json({ message: 'Enter a name, valid email, and a password of 15–128 characters.' });
    }
    try {
      const user = await store.createUser({ name, email, passwordHash: await hashPassword(password) });
      await issue(req, res, user);
      res.status(201).json({ user:await identity(user) });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ message: 'Unable to create this account. Try signing in or use another email.' });
      throw error;
    }
  });
  router.post('/login', limiter, async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;
    if (!emailPattern.test(email) || email.length > 254 || typeof password !== 'string' || !password.length || password.length > 128) return res.status(400).json({ message: 'Enter a valid email and password.' });
    const user = await store.findUser(email);
    const valid = await verifyPassword(password, user?.password_hash || dummyHash);
    if (!user || !valid) return res.status(401).json({ message: 'Invalid email or password.' });
    await issue(req, res, user);
    res.json({ user:await identity(user) });
  });
  router.get('/me', requireUser, async(req, res) => res.json({ user:await identity(req.user) }));
  router.post('/logout', async (req, res) => {
    const token = readToken(req);
    if (token) await store.deleteLogin(tokenHash(token));
    res.clearCookie(cookieName, cookieOptions);
    res.json({ success: true });
  });
  return { router, requireUser, authenticate };
}
