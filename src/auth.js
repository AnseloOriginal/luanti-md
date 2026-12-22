import qrcode from 'qrcode-generator';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';
import { DATA_DIR, getUserRecord, getUserRecords, saveUserRecord, updateUserRecord, getTotpRecord, saveTotpRecord, removeTotpRecord, getSetting } from './config.js';
import { authorizeRequest, permissionsForAccount } from './permissions.js';
import { encryptSecret, decryptSecret } from './secrets.js';
import { newTotpSecret, totpUri, verifyTotp } from './totp.js';

const LEGACY_USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const COOKIE = 'ldm_session';
const USER_RE = /^[A-Za-z0-9_.-]{2,32}$/;
const sessions = new Map();
const attempts = new Map();

// Import old credentials once; new credentials are stored only in SQLite.
try {
  if (fs.existsSync(LEGACY_USERS_FILE)) {
    const legacy = JSON.parse(fs.readFileSync(LEGACY_USERS_FILE, 'utf8'));
    for (const [name, user] of Object.entries(legacy)) {
      if (user?.hash && !getUserRecord(name)) saveUserRecord(name, user.hash);
    }
    fs.renameSync(LEGACY_USERS_FILE, LEGACY_USERS_FILE + '.migrated');
  }
} catch (error) {
  console.error('Could not migrate legacy users.json:', error.message);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  try {
    const calculated = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64);
    const expected = Buffer.from(hash, 'hex');
    return calculated.length === expected.length && crypto.timingSafeEqual(calculated, expected);
  } catch { return false; }
}
export function setPassword(name, password) {
  if (!USER_RE.test(name)) throw new Error('Username must be 2-32 characters: letters, digits, . _ -');
  if (String(password).length < 10) throw new Error('Password must be at least 10 characters');
  saveUserRecord(name, hashPassword(String(password)));
}
export function ensureAdmin() {
  const users = getUserRecords();
  if (users.length > 0) {
    if (!users.some(user => user.role === 'owner')) {
      const first = users.find(user => user.username === 'admin') || users[0];
      updateUserRecord(first.username, { role: 'owner', serverIds: ['*'] });
    }
    return null;
  }
  const password = process.env.DASHBOARD_ADMIN_PASSWORD || crypto.randomBytes(18).toString('base64url');
  saveUserRecord('admin', hashPassword(password), { role: 'owner', active: true, serverIds: ['*'] });
  return process.env.DASHBOARD_ADMIN_PASSWORD ? '(from DASHBOARD_ADMIN_PASSWORD)' : password;
}
export function invalidateUserSessions(username) {
  for (const [token, session] of sessions) if (session.user === username) sessions.delete(token);
}
function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch {} }
  }
  return out;
}
function cookieHeader(value, maxAgeSec, secure) {
  return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}
function sessionFor(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  const session = token ? sessions.get(token) : null;
  if (!session) return null;
  if (session.expires < Date.now()) { sessions.delete(token); return null; }
  return { token, user: session.user };
}
function throttled(ip) {
  const attempt = attempts.get(ip);
  return Boolean(attempt && attempt.resetAt > Date.now() && attempt.count >= 10);
}
function clientIp(req) {
  if (getSetting('tunnel.id')) {
    const forwarded = String(req.headers['cf-connecting-ip'] || '').trim();
    if (isIP(forwarded)) return forwarded;
  }
  return req.ip;
}
function cookieIsSecure(req) { return req.protocol === 'https' || Boolean(getSetting('tunnel.id')); }
function recordFailure(ip) {
  const now = Date.now(), attempt = attempts.get(ip);
  if (!attempt || attempt.resetAt < now) attempts.set(ip, { count: 1, resetAt: now + 600000 });
  else attempt.count += 1;
}
export async function registerAuth(app) {
  app.decorateRequest('user', null);
  app.decorateRequest('account', null);
  app.addHook('onRequest', async (req, reply) => {
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/')) return;
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-requested-with'] !== 'ldm') return reply.code(403).send({ error: 'Missing X-Requested-With header' });
    if (url === '/api/login' || url === '/api/session') return;
    const session = sessionFor(req);
    if (!session) return reply.code(401).send({ error: 'Sign in required' });
    const account = getUserRecord(session.user);
    if (!account?.active) {
      sessions.delete(session.token);
      return reply.code(401).send({ error: 'This dashboard account is disabled. Contact the owner.' });
    }
    req.user = session.user;
    req.account = account;
    if (url !== '/api/logout' && url !== '/api/password' && !url.startsWith('/api/2fa/')) {
      const access = authorizeRequest(account, req.method, url);
      if (!access.allowed) return reply.code(403).send({ error: access.reason });

    }
  });
  app.addHook('preHandler', async (req, reply) => {
    const url = req.url.split('?')[0];
    const account = req.account;
    if (url === '/api/servers' && req.method === 'POST' && account && account.role !== 'owner' &&
        account.serverIds?.[0] !== '*' && !account.serverIds?.includes(String(req.body?.id || ''))) {
      return reply.code(403).send({ error: 'You cannot register or edit a server outside your assigned scope.' });
    }
  });
  app.get('/api/session', async req => {
    const session = sessionFor(req);
    const account = session ? getUserRecord(session.user) : null;
    const factor = account?.active ? getTotpRecord(session.user) : null;
    return { user: account?.active ? session.user : null, role: account?.role || null, permissions: account?.active ? permissionsForAccount(account) : [], totp: Boolean(factor?.enabled) };
  });
  // Unauthenticated route: keep its body tiny instead of the 28 MB limit used for uploads.
  app.post('/api/login', { bodyLimit: 4096 }, async (req, reply) => {
    const { username, password } = req.body || {};
    const name = String(username || ''), ip = clientIp(req);
    if (throttled(ip)) return reply.code(429).send({ error: 'Too many attempts. Try again in a few minutes.' });
    const user = getUserRecord(name);
    const valid = verifyPassword(String(password || ''), user?.passwordHash || hashPassword('dummy-password-value')) && Boolean(user?.active);
    if (!valid) { recordFailure(ip); return reply.code(401).send({ error: 'Wrong username or password' }); }
    const factor = getTotpRecord(name);
    if (factor?.enabled) {
      // Asking for the code is the normal second step of signing in, not a failed attempt.
      if (!req.body?.code) return { needCode: true, error: null };
      const step = verifyTotp(decryptSecret(factor.secretCiphertext), req.body.code, factor.lastStep);
      if (step === null) {
        recordFailure(ip);
        return { needCode: true, error: 'Invalid or expired authenticator code' };
      }
      saveTotpRecord(name, factor.secretCiphertext, true, step);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(token, { user: name, expires: Date.now() + SESSION_TTL_MS });
    reply.header('Set-Cookie', cookieHeader(token, SESSION_TTL_MS / 1000, cookieIsSecure(req)));
    return { user: name };
  });
  app.post('/api/2fa/setup', async (req, reply) => {
    const account = getUserRecord(req.user);
    if (!account || !verifyPassword(String(req.body?.currentPassword || ''), account.passwordHash)) return reply.code(400).send({ error: 'Confirm your current password before changing two-factor authentication.' });
    if (getTotpRecord(req.user)?.enabled) return reply.code(409).send({ error: 'Two-factor authentication is already enabled. Disable it first before replacing the authenticator.' });
    const secret = newTotpSecret();
    saveTotpRecord(req.user, encryptSecret(secret), false, -1);
    const uri = totpUri(secret, req.user);
    const qr = qrcode(0, 'M');
    qr.addData(uri);
    qr.make();
    return { secret, uri, qr: qr.createSvgTag({ cellSize: 6, margin: 4, scalable: true }) };
  });
  app.post('/api/2fa/enable', async (req, reply) => {
    const factor = getTotpRecord(req.user);
    if (!factor) return reply.code(400).send({ error: 'Start two-factor setup first.' });
    const step = verifyTotp(decryptSecret(factor.secretCiphertext), req.body?.code, factor.lastStep);
    if (step === null) return reply.code(400).send({ error: 'Invalid or expired authenticator code.' });
    saveTotpRecord(req.user, factor.secretCiphertext, true, step);
    return { ok: true };
  });
  app.post('/api/2fa/disable', async (req, reply) => {
    if (getSetting('tunnel.id')) return reply.code(409).send({ error: 'Two-factor authentication cannot be disabled while the public tunnel is configured. Remove the tunnel first.' });
    const account = getUserRecord(req.user);
    if (!account || !verifyPassword(String(req.body?.currentPassword || ''), account.passwordHash)) return reply.code(400).send({ error: 'Confirm your current password before disabling two-factor authentication.' });
    const factor = getTotpRecord(req.user);
    if (!factor?.enabled) return reply.code(400).send({ error: 'Two-factor authentication is not enabled.' });
    const step = verifyTotp(decryptSecret(factor.secretCiphertext), req.body?.code, factor.lastStep);
    if (step === null) return reply.code(400).send({ error: 'Invalid or expired authenticator code.' });
    removeTotpRecord(req.user);
    return { ok: true };
  });

  app.post('/api/logout', async (req, reply) => {
    const session = sessionFor(req);
    if (session) sessions.delete(session.token);
    reply.header('Set-Cookie', cookieHeader('', 0, cookieIsSecure(req)));
    return { ok: true };
  });
  app.post('/api/password', async (req, reply) => {
    const { current, next } = req.body || {};
    const user = getUserRecord(req.user);
    if (!user || !verifyPassword(String(current || ''), user.passwordHash)) return reply.code(400).send({ error: 'Current password is wrong' });
    try { setPassword(req.user, String(next || '')); }
    catch (error) { return reply.code(400).send({ error: error.message }); }
    for (const [token, session] of sessions) if (session.user === req.user) sessions.delete(token);
    reply.header('Set-Cookie', cookieHeader('', 0, cookieIsSecure(req)));
    return { ok: true, reauthenticate: true };
  });
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [token, session] of sessions) if (session.expires < now) sessions.delete(token);
    for (const [ip, attempt] of attempts) if (attempt.resetAt < now) attempts.delete(ip);
  }, 600000);
  cleanup.unref();
}
