import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import yauzl from 'yauzl';
import { DATA_DIR, getServers } from '../config.js';
import { serviceStatus } from '../systemd.js';
import { audit } from '../audit.js';

const exec = promisify(execFile);
const GAMES_DIR = path.resolve(process.env.LUANTI_GAMES_DIR || '/opt/luanti/luanti/games');
const INSTALL_HELPER = process.env.LUANTI_GAME_INSTALL_HELPER || '/usr/local/sbin/luanti-dashboard-game-install';
const SOURCE_FILE = path.join(DATA_DIR, 'game-sources.json');
const STAGING_DIR = path.join(DATA_DIR, 'game-staging');
const MAX_ARCHIVE = 128 * 1024 * 1024;
const MAX_UNPACKED = 512 * 1024 * 1024;
const GAME_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const OWNER_REPO = /^[A-Za-z0-9_.-]{1,100}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,120}$/;

export function validGameId(value) { return typeof value === 'string' && GAME_ID.test(value) && !value.includes('..'); }
export function validBranch(value) { return typeof value === 'string' && BRANCH.test(value) && !value.startsWith('/') && !value.endsWith('/') && !value.includes('..') && !value.includes('//'); }
export function normalizeRepository(value) {
  if (typeof value !== 'string') throw new Error('Enter a GitHub repository URL.');
  const match = value.trim().replace(/\.git$/i, '').match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})\/?$/i);
  if (!match || match[1] === '.' || match[2] === '.' || match[1] === '..' || match[2] === '..') {
    throw new Error('Use a public GitHub repository URL such as https://github.com/owner/game.');
  }
  return { owner: match[1], repo: match[2], url: `https://github.com/${match[1]}/${match[2]}` };
}
export function parseGameConfig(content) {
  const name = String(content).match(/^\s*name\s*=\s*(.+?)\s*$/mi)?.[1]?.trim();
  if (!name) throw new Error('The repository does not contain a valid game.conf with a name field.');
  return name;
}
async function readSources() {
  try {
    const parsed = JSON.parse(await fs.readFile(SOURCE_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed.filter(item => validGameId(item.id)) : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error('The saved GitHub game list is invalid. Check game-sources.json before continuing.');
  }
}
async function writeSources(items) {
  const temp = SOURCE_FILE + '.' + randomUUID() + '.tmp';
  await fs.writeFile(temp, JSON.stringify(items, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await fs.rename(temp, SOURCE_FILE);
}
async function githubCommit(source) {
  const response = await fetch(`https://api.github.com/repos/${source.owner}/${source.repo}/commits/${encodeURIComponent(source.branch)}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'luanti-md-game-updater' },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(response.status === 404
    ? 'GitHub repository or branch was not found. Check the URL and branch name.'
    : `GitHub returned HTTP ${response.status} while checking the repository.`);
  const commit = await response.json();
  if (!/^[a-f0-9]{40}$/i.test(commit.sha || '')) throw new Error('GitHub returned an invalid commit identifier.');
  return { sha: commit.sha, message: String(commit.commit?.message || 'Repository update').split('\n')[0], date: commit.commit?.committer?.date || null, url: commit.html_url };
}
function openZip(file) {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (error, zip) => error ? reject(error) : resolve(zip)));
}
function zipEntryStream(zip, entry) {
  return new Promise((resolve, reject) => zip.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream)));
}
async function downloadAndExtract(source, id, token) {
  await fs.mkdir(STAGING_DIR, { recursive: true, mode: 0o700 });
  const work = path.join(STAGING_DIR, id + '-' + token);
  await fs.mkdir(work, { mode: 0o700 });
  const archive = path.join(work, 'source.zip');
  const payload = path.join(work, 'payload');
  try {
    const url = `https://api.github.com/repos/${source.owner}/${source.repo}/zipball/${encodeURIComponent(source.branch)}`;
    const response = await fetch(url, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'luanti-md-game-updater' },
      redirect: 'follow',
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok || !response.body) throw new Error(`GitHub archive download failed (HTTP ${response.status}).`);
    const announced = Number(response.headers.get('content-length') || 0);
    if (announced > MAX_ARCHIVE) throw new Error('Game archive exceeds the 128 MB download limit.');
    let downloaded = 0;
    const limiter = new Transform({ transform(chunk, encoding, callback) {
      downloaded += chunk.length;
      callback(downloaded > MAX_ARCHIVE ? new Error('Game archive exceeds the 128 MB download limit.') : null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), limiter, createWriteStream(archive, { flags: 'wx', mode: 0o600 }));

    const zip = await openZip(archive);
    await fs.mkdir(payload, { mode: 0o700 });
    let entries = 0, total = 0, topFolder = null;
    await new Promise((resolve, reject) => {
      let settled = false;
      const fail = error => { if (!settled) { settled = true; zip.close(); reject(error); } };
      zip.on('error', fail);
      zip.on('end', () => { if (!settled) { settled = true; resolve(); } });
      zip.on('entry', entry => {
        (async () => {
          if (++entries > 6000) throw new Error('Game archive contains too many files.');
          const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
          if ((mode & 0o170000) === 0o120000) throw new Error('Symbolic links are not allowed in game archives.');
          const name = String(entry.fileName).replace(/\\/g, '/');
          if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')) throw new Error('Unsafe path in game archive.');
          const parts = name.split('/').filter(Boolean);
          if (!parts.length || parts.some(part => part === '.' || part === '..')) throw new Error('Unsafe path in game archive.');
          if (topFolder === null) topFolder = parts[0];
          if (parts[0] !== topFolder) throw new Error('Game archive must contain one repository root folder.');
          parts.shift();
          if (!parts.length) { zip.readEntry(); return; }
          if (entry.uncompressedSize > 128 * 1024 * 1024 || (total += entry.uncompressedSize) > MAX_UNPACKED) throw new Error('Unpacked game exceeds the 512 MB safety limit.');
          if (entry.uncompressedSize > 1024 * 1024 && entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > 200) throw new Error('Unsafe compression ratio in game archive.');
          const destination = path.resolve(payload, ...parts);
          const relative = path.relative(payload, destination);
          if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Archive path escapes the game folder.');
          if (name.endsWith('/')) await fs.mkdir(destination, { recursive: true, mode: 0o755 });
          else {
            await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o755 });
            await pipeline(await zipEntryStream(zip, entry), createWriteStream(destination, { flags: 'wx', mode: (mode & 0o111) ? 0o755 : 0o644 }));
          }
          zip.readEntry();
        })().catch(fail);
      });
      zip.readEntry();
    });
    const conf = await fs.readFile(path.join(payload, 'game.conf'), 'utf8');
    const displayName = parseGameConfig(conf);
    await fs.writeFile(path.join(payload, '.luanti-md-source.json'), JSON.stringify({
      repository: source.url, branch: source.branch, commit: source.latestSha, installedAt: new Date().toISOString(),
    }, null, 2) + '\n', { mode: 0o644, flag: 'wx' });
    await fs.rm(archive, { force: true });
    return { work, payload, displayName };
  } catch (error) {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
async function installedInfo(id) {
  const folder = path.join(GAMES_DIR, id);
  try {
    const stat = await fs.lstat(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Installed game path is not a safe directory.');
    const conf = await fs.readFile(path.join(folder, 'game.conf'), 'utf8');
    const name = parseGameConfig(conf);
    let source = null;
    try {
      source = JSON.parse(await fs.readFile(path.join(folder, '.luanti-md-source.json'), 'utf8'));
    } catch {}
    return { installed: true, name, commit: /^[a-f0-9]{40}$/i.test(source?.commit || '') ? source.commit : null, repository: source?.repository || null, branch: source?.branch || null };
  } catch (error) {
    if (error.code === 'ENOENT') return { installed: false, name: null, commit: null, repository: null, branch: null };
    throw error;
  }
}
async function assertGameStopped(id) {
  for (const server of getServers()) {
    let worldMeta;
    try { worldMeta = await fs.readFile(path.join(server.worldDir, 'world.mt'), 'utf8'); }
    catch { continue; }
    const gameId = worldMeta.match(/^\s*gameid\s*=\s*(.*?)\s*$/mi)?.[1];
    if (gameId !== id) continue;
    const status = await serviceStatus(server);
    if (!['inactive', 'failed'].includes(status.state)) {
      throw new Error(`Stop server "${server.name}" first; it is using this game.`);
    }
  }
}
function sourceView(source) {
  return { id: source.id, name: source.name, repository: source.url, branch: source.branch, addedAt: source.addedAt };
}

export default async function gamesRoutes(app) {
  app.get('/api/games', async (req, reply) => {
    try {
      const sources = await readSources();
      const configured = [];
      for (const source of sources) {
        const installed = await installedInfo(source.id);
        configured.push({ ...installed, ...sourceView(source), installed: installed.installed });
      }
      const known = new Set(configured.map(game => game.id));
      let entries = [];
      try { entries = await fs.readdir(GAMES_DIR, { withFileTypes: true }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.') || known.has(entry.name) || !validGameId(entry.name)) continue;
        try {
          const installed = await installedInfo(entry.name);
          if (installed.installed) configured.push({ id: entry.name, name: installed.name, installed: true, ...installed, repository: null, branch: null, unmanaged: true });
        } catch {}
      }
      return { games: configured.sort((a,b) => a.name.localeCompare(b.name)) };
    } catch (error) {
      req.log.error({ err: error }, 'Could not list installed games');
      return reply.code(500).send({ error: error.message });
    }
  });

  app.post('/api/games', async (req, reply) => {
    try {
      const body = req.body || {};
      const id = String(body.id || '').trim().toLowerCase();
      if (!validGameId(id)) return reply.code(400).send({ error: 'Game ID must use lowercase letters, numbers, hyphens or underscores (max 32 characters).' });
      const name = String(body.name || id).trim().slice(0, 80);
      if (!name) return reply.code(400).send({ error: 'Enter a display name.' });
      const repository = normalizeRepository(body.repository);
      const branch = String(body.branch || 'main').trim();
      if (!validBranch(branch)) return reply.code(400).send({ error: 'Enter a valid Git branch name.' });
      const source = { id, name, owner: repository.owner, repo: repository.repo, url: repository.url, branch };
      const latest = await githubCommit(source);
      const sources = await readSources();
      if (sources.some(item => item.id === id)) return reply.code(409).send({ error: 'A GitHub game with this ID is already configured.' });
      sources.push({ ...source, latestSha: latest.sha, addedAt: new Date().toISOString() });
      await writeSources(sources);
      audit(req.user, null, `GitHub game source added: ${id} (${repository.url})`);
      return reply.code(201).send({ ok: true, game: sourceView(source), latest });
    } catch (error) {
      return reply.code(400).send({ error: error.message || 'Could not add GitHub game.' });
    }
  });

  app.get('/api/games/:id/check', async (req, reply) => {
    const id = req.params.id;
    if (!validGameId(id)) return reply.code(400).send({ error: 'Invalid game ID.' });
    try {
      const source = (await readSources()).find(item => item.id === id);
      if (!source) return reply.code(404).send({ error: 'No GitHub source is configured for this game.' });
      const [latest, installed] = await Promise.all([githubCommit(source), installedInfo(id)]);
      return { id, ...installed, latest: latest.sha, message: latest.message, publishedAt: latest.date, url: latest.url, updateAvailable: !installed.installed || installed.commit !== latest.sha };
    } catch (error) {
      return reply.code(502).send({ error: error.message || 'Could not check GitHub.' });
    }
  });

  app.get('/api/games/:id/backups', async (req, reply) => {
    const id = req.params.id;
    if (!validGameId(id)) return reply.code(400).send({ error: 'Invalid game ID.' });
    try {
      const { stdout } = await exec('sudo', ['-n', INSTALL_HELPER, 'list', id], { timeout: 15000, maxBuffer: 65536 });
      const pattern = new RegExp('^' + id + '-[0-9]{8}T[0-9]{6}Z-[a-f0-9-]{36}
    const id = req.params.id;
    if (!validGameId(id)) return reply.code(400).send({ error: 'Invalid game ID.' });
    let work = null;
    try {
      const source = (await readSources()).find(item => item.id === id);
      if (!source) return reply.code(404).send({ error: 'No GitHub source is configured for this game.' });
      await assertGameStopped(id);
      const latest = await githubCommit(source);
      const installed = await installedInfo(id);
      if (installed.installed && installed.commit === latest.sha) return reply.code(409).send({ error: 'This game is already up to date.' });
      const token = randomUUID();
      source.latestSha = latest.sha;
      const staged = await downloadAndExtract({ ...source, latestSha: latest.sha }, id, token);
      work = staged.work;
      await exec('sudo', ['-n', INSTALL_HELPER, id, token], { timeout: 120000, maxBuffer: 1024 * 1024 });
      await fs.rm(work, { recursive: true, force: true });
      work = null;
      audit(req.user, null, `GitHub game ${installed.installed ? 'updated' : 'installed'}: ${id} at ${latest.sha}`);
      return { ok: true, id, commit: latest.sha, message: latest.message, backupRetained: installed.installed };
    } catch (error) {
      req.log.error({ err: error, gameId: id }, 'GitHub game installation failed');
      if (work) await fs.rm(work, { recursive: true, force: true }).catch(() => {});
      const detail = String(error.stderr || error.message || '');
      if (detail.includes('sudo') || detail.includes('not permitted') || detail.includes('not found')) {
        return reply.code(503).send({ error: 'The game installer helper is not installed or permitted. Follow the one-time GitHub game updater setup instructions.' });
      }
      return reply.code(detail.startsWith('Stop server') ? 409 : 400).send({ error: detail || 'Game update failed.' });
    }
  });

  app.delete('/api/games/:id', async (req, reply) => {
    const id = req.params.id;
    if (!validGameId(id)) return reply.code(400).send({ error: 'Invalid game ID.' });
    try {
      const sources = await readSources();
      const next = sources.filter(item => item.id !== id);
      if (next.length === sources.length) return reply.code(404).send({ error: 'GitHub source not found.' });
      await writeSources(next);
      audit(req.user, null, `GitHub game source removed: ${id}; installed game files were left untouched`);
      return { ok: true, filesRemoved: false };
    } catch (error) {
      return reply.code(400).send({ error: error.message });
    }
  });
}
);
      return { backups: String(stdout).split(/\\r?\\n/).map(value => value.trim()).filter(value => pattern.test(value)) };
    } catch (error) {
      req.log.error({ err: error, gameId: id }, 'Could not list game backups');
      return reply.code(503).send({ error: 'Could not read game backups. Check the root-owned game installer helper and sudoers rule.' });
    }
  });

  app.post('/api/games/:id/rollback', async (req, reply) => {
    const id = req.params.id;
    const backup = String(req.body?.backup || '');
    if (!validGameId(id)) return reply.code(400).send({ error: 'Invalid game ID.' });
    const pattern = new RegExp('^' + id + '-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}
    const id = req.params.id;
    if (!validGameId(id)) return reply.code(400).send({ error: 'Invalid game ID.' });
    let work = null;
    try {
      const source = (await readSources()).find(item => item.id === id);
      if (!source) return reply.code(404).send({ error: 'No GitHub source is configured for this game.' });
      await assertGameStopped(id);
      const latest = await githubCommit(source);
      const installed = await installedInfo(id);
      if (installed.installed && installed.commit === latest.sha) return reply.code(409).send({ error: 'This game is already up to date.' });
      const token = randomUUID();
      source.latestSha = latest.sha;
      const staged = await downloadAndExtract({ ...source, latestSha: latest.sha }, id, token);
      work = staged.work;
      await exec('sudo', ['-n', INSTALL_HELPER, id, token], { timeout: 120000, maxBuffer: 1024 * 1024 });
      await fs.rm(work, { recursive: true, force: true });
      work = null;
      audit(req.user, null, `GitHub game ${installed.installed ? 'updated' : 'installed'}: ${id} at ${latest.sha}`);
      return { ok: true, id, commit: latest.sha, message: latest.message, backupRetained: installed.installed };
    } catch (error) {
      req.log.error({ err: error, gameId: id }, 'GitHub game installation failed');
      if (work) await fs.rm(work, { recursive: true, force: true }).catch(() => {});
      const detail = String(error.stderr || error.message || '');
      if (detail.includes('sudo') || detail.includes('not permitted') || detail.includes('not found')) {
        return reply.code(503).send({ error: 'The game installer helper is not installed or permitted. Follow the one-time GitHub game updater setup instructions.' });
      }
      return reply.code(detail.startsWith('Stop server') ? 409 : 400).send({ error: detail || 'Game update failed.' });
    }
  });

  app.delete('/api/games/:id', async (req, reply) => {
    const id = req.params.id;
    if (!validGameId(id)) return reply.code(400).send({ error: 'Invalid game ID.' });
    try {
      const sources = await readSources();
      const next = sources.filter(item => item.id !== id);
      if (next.length === sources.length) return reply.code(404).send({ error: 'GitHub source not found.' });
      await writeSources(next);
      audit(req.user, null, `GitHub game source removed: ${id}; installed game files were left untouched`);
      return { ok: true, filesRemoved: false };
    } catch (error) {
      return reply.code(400).send({ error: error.message });
    }
  });
}
);
    if (!pattern.test(backup)) return reply.code(400).send({ error: 'Invalid backup identifier.' });
    try {
      await assertGameStopped(id);
      await exec('sudo', ['-n', INSTALL_HELPER, 'rollback', id, backup], { timeout: 120000, maxBuffer: 65536 });
      audit(req.user, null, `GitHub game rolled back: ${id} from ${backup}`);
      return { ok: true, id, backup };
    } catch (error) {
      const detail = String(error.stderr || error.message || '');
      return reply.code(detail.startsWith('Stop server') ? 409 : 400).send({ error: detail || 'Game rollback failed.' });
    }
  });

  app.post('/api/games/:id/update', async (req, reply) => {
    const id = req.params.id;
    if (!validGameId(id)) return reply.code(400).send({ error: 'Invalid game ID.' });
    let work = null;
    try {
      const source = (await readSources()).find(item => item.id === id);
      if (!source) return reply.code(404).send({ error: 'No GitHub source is configured for this game.' });
      await assertGameStopped(id);
      const latest = await githubCommit(source);
      const installed = await installedInfo(id);
      if (installed.installed && installed.commit === latest.sha) return reply.code(409).send({ error: 'This game is already up to date.' });
      const token = randomUUID();
      source.latestSha = latest.sha;
      const staged = await downloadAndExtract({ ...source, latestSha: latest.sha }, id, token);
      work = staged.work;
      await exec('sudo', ['-n', INSTALL_HELPER, id, token], { timeout: 120000, maxBuffer: 1024 * 1024 });
      await fs.rm(work, { recursive: true, force: true });
      work = null;
      audit(req.user, null, `GitHub game ${installed.installed ? 'updated' : 'installed'}: ${id} at ${latest.sha}`);
      return { ok: true, id, commit: latest.sha, message: latest.message, backupRetained: installed.installed };
    } catch (error) {
      req.log.error({ err: error, gameId: id }, 'GitHub game installation failed');
      if (work) await fs.rm(work, { recursive: true, force: true }).catch(() => {});
      const detail = String(error.stderr || error.message || '');
      if (detail.includes('sudo') || detail.includes('not permitted') || detail.includes('not found')) {
        return reply.code(503).send({ error: 'The game installer helper is not installed or permitted. Follow the one-time GitHub game updater setup instructions.' });
      }
      return reply.code(detail.startsWith('Stop server') ? 409 : 400).send({ error: detail || 'Game update failed.' });
    }
  });

  app.delete('/api/games/:id', async (req, reply) => {
    const id = req.params.id;
    if (!validGameId(id)) return reply.code(400).send({ error: 'Invalid game ID.' });
    try {
      const sources = await readSources();
      const next = sources.filter(item => item.id !== id);
      if (next.length === sources.length) return reply.code(404).send({ error: 'GitHub source not found.' });
      await writeSources(next);
      audit(req.user, null, `GitHub game source removed: ${id}; installed game files were left untouched`);
      return { ok: true, filesRemoved: false };
    } catch (error) {
      return reply.code(400).send({ error: error.message });
    }
  });
}
