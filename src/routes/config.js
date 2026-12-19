import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, getServer } from '../config.js';
import { audit } from '../audit.js';

const MAX_BYTES = 256 * 1024;
const KEEP_BACKUPS = 30;

/** Light syntax check for minetest.conf: reports lines Luanti would silently ignore. */
function lint(text) {
  const warnings = [];
  let inBlock = false;
  let depth = 0;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (inBlock) {
      if (line.endsWith('"""')) inBlock = false;
      return;
    }
    if (!line || line.startsWith('#')) return;
    if (line === '}') {
      depth -= 1;
      if (depth < 0) {
        warnings.push(`Line ${i + 1}: closing brace without a matching group`);
        depth = 0;
      }
      return;
    }
    const m = line.match(/^([A-Za-z0-9_.\-[\]]+)\s*=\s*(.*)$/);
    if (!m) {
      warnings.push(`Line ${i + 1}: not a "setting = value" line, Luanti will ignore it`);
      return;
    }
    if (m[2] === '{') depth += 1;
    else if (m[2].startsWith('"""') && !(m[2].length >= 6 && m[2].endsWith('"""'))) inBlock = true;
  });
  if (inBlock) warnings.push('A multi-line value starting with """ is never closed');
  if (depth > 0) warnings.push('A settings group opened with { is never closed');
  return warnings;
}

async function backup(server, file) {
  const dir = path.join(DATA_DIR, 'backups', server.id);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(dir, `${path.basename(file)}.${stamp}.bak`);
  await fs.copyFile(file, dest);
  const all = (await fs.readdir(dir)).filter((f) => f.endsWith('.bak')).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) await fs.rm(path.join(dir, old), { force: true });
  return path.basename(dest);
}

export default async function configRoutes(app) {
  app.decorateRequest('lserver', null);
  app.addHook('preHandler', async (req, reply) => {
    req.lserver = getServer(req.params.id);
    if (!req.lserver) return reply.code(404).send({ error: 'Unknown server' });
    if (!req.lserver.configFile) return reply.code(404).send({ error: 'No config file configured for this server. Set the configuration file in the server settings.' });
  });

  app.get('/api/servers/:id/config', async (req, reply) => {
    const file = req.lserver.configFile;
    try {
      const [content, st] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
      const writable = await fs.access(file, fs.constants.W_OK).then(() => true, () => false);
      return { path: file, content, mtime: st.mtimeMs, writable };
    } catch (e) {
      if (e.code === 'ENOENT') return { path: file, content: '', mtime: 0, writable: true, missing: true };
      return reply.code(500).send({ error: `Cannot read ${file}: ${e.code || e.message}` });
    }
  });

  app.put('/api/servers/:id/config', async (req, reply) => {
    const file = req.lserver.configFile;
    const { content, mtime } = req.body || {};
    if (typeof content !== 'string') return reply.code(400).send({ error: 'content must be text' });
    if (Buffer.byteLength(content) > MAX_BYTES) return reply.code(413).send({ error: 'Config file is too large (limit 256 KB)' });
    if (content.includes('\u0000')) return reply.code(400).send({ error: 'Config contains a null character' });

    let current = null;
    try {
      current = await fs.stat(file);
    } catch (e) {
      if (e.code !== 'ENOENT') return reply.code(500).send({ error: `Cannot access ${file}: ${e.code}` });
    }
    // Refuse to overwrite edits made elsewhere (for example over SSH) since this page was loaded.
    if (current && Math.abs(current.mtimeMs - Number(mtime)) > 1) {
      return reply.code(409).send({ error: 'The file changed on disk after you opened it. Reload to see the latest version, then reapply your edits.' });
    }
    try {
      const backupName = current ? await backup(req.lserver, file) : null;
      await fs.writeFile(file, content.endsWith('\n') || !content ? content : `${content}\n`);
      const st = await fs.stat(file);
      audit(req.user, req.lserver.id, `config saved${backupName ? ` (backup ${backupName})` : ''}`);
      return { ok: true, mtime: st.mtimeMs, backup: backupName, warnings: lint(content) };
    } catch (e) {
      return reply.code(500).send({ error: `Cannot write ${file}: ${e.code === 'EACCES' ? 'permission denied. The dashboard user needs write access to this file.' : e.message}` });
    }
  });
}
