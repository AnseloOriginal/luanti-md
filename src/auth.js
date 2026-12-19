import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const COOKIE = 'ldm_session';
const USER_RE = /^[A-Za-z0-9_.-]{2,32}$/;

const sessions = new Map(); // token -> { user, expires }
const attempts = new Map(); // ip -> { count, resetAt }

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(pw, stored) {
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const calc = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  const want = Buffer.from(hash, 'hex');
  return calc.length === want.length && crypto.timingSafeEqual(calc, want);
}

function readUsers() {
  try {
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), { mode: 0o600 });
}

export function setPassword(name, password) {
  if (!USER_RE.test(name)) throw new Error('Username must be 2-32 characters: letters, digits, . _ -');
  if (String(password).length < 10) throw new Error('Password must be at least 10 characters');
  const users = readUsers();
  users[name] = { hash: hashPassword(password), updated: new Date().toISOString() };
  writeUsers(users);
}

/** Creates the first admin on a fresh install. Returns the generated password, or null if users exist. */
export function ensureAdmin() {
  if (Object.keys(readUsers()).length > 0) return null;
  const password = process.env.DASHBOARD_ADMIN_PASSWORD || crypto.randomBytes(12).toString('base64url');
  setPassword('admin', password);
  return process.env.DASHBOARD_ADMIN_PASSWORD ? '(from DASHBOARD_ADMIN_PASSWORD)' : password;
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookieHeader(value, maxAgeSec, secure) {
  return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

function sessionFor(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.expires < Date.now()) {
    sessions.delete(token);
    return null;
  }
  return { token, user: s.user };
}

function throttled(ip) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.resetAt < now) return false;
  return a.count >= 10;
}

function recordFailure(ip) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.resetAt < now) attempts.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
  else a.count += 1;
}

export async function registerAuth(app) {
  app.decorateRequest('user', null);

  app.addHook('onRequest', async (req, reply) => {
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/')) return;

    // Browsers cannot add custom headers cross-site, so this blocks CSRF alongside SameSite=Strict.
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-requested-with'] !== 'ldm') {
      return reply.code(403).send({ error: 'Missing X-Requested-With header' });
    }
    if (url === '/api/login' || url === '/api/session') return;

    const s = sessionFor(req);
    if (!s) return reply.code(401).send({ error: 'Sign in required' });
    req.user = s.user;
  });

  app.get('/api/session', async (req) => {
    const s = sessionFor(req);
    return { user: s ? s.user : null };
  });

  app.post('/api/login', async (req, reply) => {
    if (throttled(req.ip)) return reply.code(429).send({ error: 'Too many attempts. Try again in a few minutes.' });
    const { username, password } = req.body || {};
    const user = readUsers()[String(username)];
    // Hash even for unknown users so response time does not reveal which usernames exist.
    const ok = verifyPassword(String(password || ''), user ? user.hash : hashPassword('x'.repeat(12))) && Boolean(user);
    if (!ok) {
      recordFailure(req.ip);
      return reply.code(401).send({ error: 'Wrong username or password' });
    }
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(token, { user: username, expires: Date.now() + SESSION_TTL_MS });
    reply.header('Set-Cookie', cookieHeader(token, SESSION_TTL_MS / 1000, req.protocol === 'https'));
    return { user: username };
  });

  app.post('/api/logout', async (req, reply) => {
    const s = sessionFor(req);
    if (s) sessions.delete(s.token);
    reply.header('Set-Cookie', cookieHeader('', 0, req.protocol === 'https'));
    return { ok: true };
  });

  app.post('/api/password', async (req, reply) => {
    const { current, next } = req.body || {};
    const user = readUsers()[req.user];
    if (!user || !verifyPassword(String(current || ''), user.hash)) {
      return reply.code(400).send({ error: 'Current password is wrong' });
    }
    try {
      setPassword(req.user, String(next || ''));
    } catch (e) {
      return reply.code(400).send({ error: e.message });
    }
    return { ok: true };
  });

  setInterval(() => {
    const now = Date.now();
    for (const [t, s] of sessions) if (s.expires < now) sessions.delete(t);
    for (const [ip, a] of attempts) if (a.resetAt < now) attempts.delete(ip);
  }, 10 * 60 * 1000).unref();
}
