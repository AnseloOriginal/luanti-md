import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, getSetting, setSetting, deleteSetting, getTotpRecord, saveTotpRecord, settings } from './config.js';
import { encryptSecret, decryptSecret } from './secrets.js';
import { verifyTotp } from './totp.js';

const API = 'https://api.cloudflare.com/client/v4';
const BINARY_DIR = path.join(DATA_DIR, 'bin');
const BINARY = path.join(BINARY_DIR, 'cloudflared');
const TOKEN_FILE = path.join(DATA_DIR, 'cloudflared-token');
let child = null;
let restartTimer = null;
let stopping = false;
let restartDelay = 1500;

function requireTwoFactor(username, code) {
  const factor = getTotpRecord(username);
  if (!factor?.enabled) throw new Error('Enable two-factor authentication in the account menu before configuring public access.');
  const step = verifyTotp(decryptSecret(factor.secretCiphertext), code, factor.lastStep);
  if (step === null) throw new Error('Enter a fresh, valid authenticator code to confirm this sensitive action.');
  saveTotpRecord(username, factor.secretCiphertext, true, step);
}
function validHostname(value) {
  const host = String(value || '').trim().toLowerCase();
  if (host.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) throw new Error('Enter a valid hostname such as dashboard.example.com.');
  return host;
}
async function cf(token, endpoint, options = {}) {
  const response = await fetch(API + endpoint, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
    signal: AbortSignal.timeout(20000),
  });
  let data;
  try { data = await response.json(); } catch { throw new Error(`Cloudflare returned an unreadable response (${response.status}).`); }
  if (!response.ok || data.success === false) {
    const message = (data.errors || []).map(item => item.message).filter(Boolean).join('; ');
    throw new Error(message || `Cloudflare API request failed (${response.status}).`);
  }
  return data.result;
}
function json(body) { return { method: 'POST', body: JSON.stringify(body) }; }
function setting(key) { return getSetting('tunnel.' + key); }
function save(key, value) { setSetting('tunnel.' + key, value); }

export async function discoverCloudflare(username, apiToken, code) {
  requireTwoFactor(username, code);
  const token = String(apiToken || '').trim();
  if (token.length < 20) throw new Error('Enter a Cloudflare API token first.');
  const [accounts, zones] = await Promise.all([
    cf(token, '/accounts?per_page=50'),
    cf(token, '/zones?per_page=50'),
  ]);
  return {
    accounts: (accounts || []).map(item => ({ id: item.id, name: item.name })),
    zones: (zones || []).map(item => ({ id: item.id, name: item.name, accountId: item.account?.id })),
  };
}

export async function provisionTunnel(username, input) {
  requireTwoFactor(username, input.code);
  const apiToken = String(input.apiToken || '').trim();
  const accountId = String(input.accountId || '').trim();
  const zoneId = String(input.zoneId || '').trim();
  const hostname = validHostname(input.hostname);
  const name = String(input.name || 'luanti-dashboard').trim().slice(0, 64);
  if (apiToken.length < 20) throw new Error('Cloudflare API token is missing or too short.');
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-f0-9]{32}$/i.test(zoneId)) throw new Error('Account ID and Zone ID must each be 32 hexadecimal characters.');
  if (!/^[A-Za-z0-9 _.-]{2,64}$/.test(name)) throw new Error('Tunnel name may contain letters, numbers, spaces, dots, underscores and hyphens.');

  if (setting('id')) throw new Error('A tunnel is already configured. Remove it before creating another one.');
  const zone = await cf(apiToken, `/zones/${encodeURIComponent(zoneId)}`);
  const zoneName = String(zone.name || '').toLowerCase();
  if (!zoneName || !(hostname === zoneName || hostname.endsWith('.' + zoneName))) throw new Error('The hostname must belong to the selected Cloudflare zone.');

  const created = await cf(apiToken, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel`, json({ name, config_src: 'cloudflare' }));
  if (!created?.id) throw new Error('Cloudflare created a tunnel but did not return its ID.');
  save('apiToken', encryptSecret(apiToken));
  save('accountId', accountId);
  save('zoneId', zoneId);
  save('hostname', hostname);
  save('name', name);
  save('id', created.id);

  const tokenResult = await cf(apiToken, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(created.id)}/token`);
  const tunnelToken = typeof tokenResult === 'string' ? tokenResult : tokenResult?.token;
  if (!tunnelToken || typeof tunnelToken !== 'string') throw new Error('Tunnel was created, but Cloudflare did not return a connector token. Remove it and try again.');
  save('token', encryptSecret(tunnelToken));
  await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  await fs.writeFile(TOKEN_FILE, tunnelToken + '\n', { mode: 0o600 });

  await cf(apiToken, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(created.id)}/configurations`, {
    method: 'PUT',
    body: JSON.stringify({ config: { ingress: [
      { hostname, service: `http://127.0.0.1:${settings.port}`, originRequest: {} },
      { service: 'http_status:404' },
    ] } }),
  });

  const target = `${created.id}.cfargotunnel.com`;
  const existing = await cf(apiToken, `/zones/${encodeURIComponent(zoneId)}/dns_records?type=CNAME&name=${encodeURIComponent(hostname)}`);
  let record = Array.isArray(existing) ? existing.find(item => item.type === 'CNAME' && item.content === target) : null;
  if (!record) {
    const conflicting = Array.isArray(existing) && existing.length > 0;
    if (conflicting) throw new Error('A DNS record already exists for this hostname. Remove or rename it in Cloudflare DNS, then retry tunnel setup.');
    record = await cf(apiToken, `/zones/${encodeURIComponent(zoneId)}/dns_records`, json({ type: 'CNAME', name: hostname, content: target, proxied: true }));
  }
  save('dnsRecordId', record.id || '');
  const running = await startTunnelSupervisor();
  return { id: created.id, hostname, running, message: running ? 'Tunnel configured and connector started.' : 'Tunnel and DNS configured. Install cloudflared from this page to connect the server.' };
}

export async function installCloudflared(username, code) {
  requireTwoFactor(username, code);
  if (process.platform !== 'linux') throw new Error('The automatic cloudflared installer currently supports Linux servers only.');
  const arch = process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : null;
  if (!arch) throw new Error(`Unsupported server architecture: ${process.arch}`);
  const releaseResponse = await fetch('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'luanti-md' },
    signal: AbortSignal.timeout(20000),
  });
  if (!releaseResponse.ok) throw new Error(`Could not check cloudflared releases (${releaseResponse.status}).`);
  const release = await releaseResponse.json();
  const assetName = `cloudflared-linux-${arch}`;
  const asset = (release.assets || []).find(item => item.name === assetName);
  const checksumMatch = String(release.body || '').match(new RegExp('^' + assetName + ': ([a-f0-9]{64})$', 'm'));
  if (!asset || !checksumMatch) throw new Error('The latest cloudflared release did not provide a verifiable binary for this architecture.');
  const binaryResponse = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(60000) });
  if (!binaryResponse.ok) throw new Error(`cloudflared download failed (${binaryResponse.status}).`);
  const binary = Buffer.from(await binaryResponse.arrayBuffer());
  if (binary.length > 100 * 1024 * 1024) throw new Error('The cloudflared release asset is unexpectedly large.');
  const actual = crypto.createHash('sha256').update(binary).digest('hex');
  if (actual !== checksumMatch[1]) throw new Error('cloudflared checksum verification failed; the binary was not installed.');
  await fs.mkdir(BINARY_DIR, { recursive: true, mode: 0o700 });
  const temporary = BINARY + '.new';
  await fs.writeFile(temporary, binary, { mode: 0o700 });
  await fs.chmod(temporary, 0o755);
  await fs.rename(temporary, BINARY);
  const running = setting('token') ? await startTunnelSupervisor() : false;
  return { version: release.tag_name, running };
}

export async function startTunnelSupervisor() {
  if (child && child.exitCode === null && !child.killed) return true;
  const encryptedToken = setting('token');
  if (!encryptedToken) return false;
  try { await fs.access(BINARY); } catch { return false; }
  const token = decryptSecret(encryptedToken);
  await fs.writeFile(TOKEN_FILE, token + '\n', { mode: 0o600 });
  stopping = false;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  const activeTunnelId = setting('id');
  const logFile = path.join(DATA_DIR, 'cloudflared.log');
  // Keep one previous log and never let the file grow without bound.
  try { if ((await fs.stat(logFile)).size > 5 * 1024 * 1024) await fs.rename(logFile, logFile + '.1'); } catch {}
  const log = await fs.open(logFile, 'a', 0o600);
  const stream = log.createWriteStream();
  const proc = spawn(BINARY, ['tunnel', 'run', '--token-file', TOKEN_FILE], { stdio: ['ignore', 'pipe', 'pipe'] });
  child = proc;
  proc.stdout.pipe(stream, { end: false });
  proc.stderr.pipe(stream, { end: false });
  // Only treat the connector as healthy after it has stayed up for a while; otherwise a bad token
  // would be retried every 1.5 seconds forever instead of backing off.
  let stableTimer = null;
  proc.once('spawn', () => { stableTimer = setTimeout(() => { restartDelay = 1500; }, 30000); stableTimer.unref(); });
  proc.once('error', error => { stream.write(`\ncloudflared spawn error: ${error.message}\n`); });
  proc.once('close', (code, signal) => {
    if (stableTimer) clearTimeout(stableTimer);
    stream.write(`\ncloudflared exited (code=${code}, signal=${signal})\n`);
    stream.end(); log.close();
    if (child === proc) child = null; // a late close must not clear a newer connector
    if (!stopping && setting('token') && setting('id') === activeTunnelId) {
      const delay = restartDelay;
      restartDelay = Math.min(restartDelay * 2, 60000);
      restartTimer = setTimeout(() => startTunnelSupervisor().catch(() => {}), delay);
      restartTimer.unref();
    }
  });
  return true;
}

/** Stops the connector and waits (up to 8 s) for it to exit so Cloudflare sees the connections drop. */
async function stopConnector() {
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  const proc = child;
  if (!proc || proc.exitCode !== null) return;
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 8000);
    proc.once('close', () => { clearTimeout(timer); resolve(); });
    proc.kill('SIGTERM');
  });
}

async function connectionCount(token, accountId, id, fallback) {
  try {
    const list = await cf(token, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(id)}/connections`);
    // The result is one entry per connector, each with its edge connections in `conns`.
    return Array.isArray(list) ? list.reduce((n, connector) => n + (Array.isArray(connector.conns) ? connector.conns.length : 1), 0) : 0;
  } catch {
    return Array.isArray(fallback) ? fallback.length : 0;
  }
}

export async function tunnelStatus() {
  const id = setting('id');
  if (!id) return { configured: false, installed: await fs.access(BINARY).then(() => true, () => false), running: Boolean(child && child.exitCode === null) };
  const token = decryptSecret(setting('apiToken'));
  const accountId = setting('accountId');
  const remote = await cf(token, `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(id)}`);
  return {
    configured: true,
    installed: await fs.access(BINARY).then(() => true, () => false),
    running: Boolean(child && child.exitCode === null),
    id,
    name: setting('name'),
    hostname: setting('hostname'),
    status: remote.status || 'unknown',
    connections: await connectionCount(token, accountId, id, remote.connections),
  };
}

export async function removeTunnel(username, code) {
  requireTwoFactor(username, code);
  const id = setting('id');
  if (!id) return { ok: true };
  const apiToken = decryptSecret(setting('apiToken'));
  const accountId = setting('accountId'), zoneId = setting('zoneId'), recordId = setting('dnsRecordId');
  const base = `/accounts/${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(id)}`;

  await stopConnector();
  try {
    // Cloudflare refuses to delete a tunnel that still has connections, and keeps counting them for minutes
    // after the connector stops, so clear them explicitly first.
    await cf(apiToken, `${base}/connections`, { method: 'DELETE' }).catch(() => {});
    await cf(apiToken, base, { method: 'DELETE' });
  } catch (error) {
    // Nothing was removed. Bring the connector back so remote access is not lost half-way through.
    stopping = false;
    startTunnelSupervisor().catch(() => {});
    throw new Error(`Could not remove the tunnel: ${error.message}. Nothing was changed and the connector was restarted; try again in a minute.`);
  }
  // The tunnel is gone, so the DNS record would only point at nothing.
  if (recordId) {
    try { await cf(apiToken, `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`, { method: 'DELETE' }); } catch {}
  }
  for (const key of ['apiToken', 'accountId', 'zoneId', 'hostname', 'name', 'id', 'token', 'dnsRecordId']) deleteSetting('tunnel.' + key);
  await fs.rm(TOKEN_FILE, { force: true });
  return { ok: true };
}
