import fs from 'node:fs/promises';
import path from 'node:path';
import { getServer, getServers } from '../config.js';
import { audit } from '../audit.js';

const MAX_FILE = 2 * 1024 * 1024;
function selectedRoot(server, area) {
  if (area === 'mods') { if (!server.modsDir) throw new Error('No mods directory is configured for this server'); return server.modsDir; }
  if (area === 'library') return path.dirname(server.worldDir);
  return server.worldDir;
}
const MAX_UPLOAD = 20 * 1024 * 1024;
function inside(root, target) { const rel = path.relative(root, target); return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); }
async function safeTarget(root, relative = '') {
  const base = await fs.realpath(root);
  const target = path.resolve(base, String(relative || '.'));
  if (!inside(base, target)) throw new Error('Path is outside this server world');
  let cursor = base;
  for (const part of path.relative(base, target).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try { const st = await fs.lstat(cursor); if (st.isSymbolicLink()) throw new Error('Symbolic links are not allowed in the file manager'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return target;
}
function cleanName(name) { return typeof name === 'string' && name.length > 0 && name.length <= 120 && name !== '.' && name !== '..' && !/[\\/\0]/.test(name); }

export default async function fileRoutes(app) {
  app.decorateRequest('fileServer', null);
  app.addHook('preHandler', async (req, reply) => {
    if (!req.params?.id) return;
    req.fileServer = getServer(req.params.id);
    if (!req.fileServer) return reply.code(404).send({ error: 'Unknown server' });
  });

  app.get('/api/servers/:id/files', async (req, reply) => {
    try {
      const target = await safeTarget(selectedRoot(req.fileServer, req.query.area), req.query.path || '');
      const st = await fs.stat(target);
      if (!st.isDirectory()) return reply.code(400).send({ error: 'Path is not a directory' });
      const entries = await fs.readdir(target, { withFileTypes: true });
      const files = await Promise.all(entries.map(async entry => {
        if (entry.isSymbolicLink()) return null;
        const full = path.join(target, entry.name);
        const info = await fs.stat(full);
        return { name: entry.name, type: entry.isDirectory() ? 'directory' : 'file', size: info.size, modified: info.mtime.toISOString() };
      }));
      return { path: path.relative(selectedRoot(req.fileServer, req.query.area), target), entries: files.filter(Boolean).sort((a,b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1) };
    } catch (e) { return reply.code(e.code === 'ENOENT' ? 404 : 400).send({ error: e.message }); }
  });

  app.get('/api/servers/:id/files/read', async (req, reply) => {
    try {
      const target = await safeTarget(selectedRoot(req.fileServer, req.query.area), req.query.path || '');
      const st = await fs.stat(target);
      if (!st.isFile() || st.size > MAX_FILE) return reply.code(413).send({ error: 'Only files up to 2 MB can be edited here' });
      return { path: path.relative(selectedRoot(req.fileServer, req.query.area), target), content: await fs.readFile(target, 'utf8'), mtime: st.mtimeMs };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });

  app.put('/api/servers/:id/files/write', async (req, reply) => {
    const { path: relative, content, mtime, area } = req.body || {};
    if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_FILE || content.includes('\0')) return reply.code(400).send({ error: 'Text content is invalid or exceeds 2 MB' });
    try {
      const target = await safeTarget(selectedRoot(req.fileServer, req.body.area), relative);
      const st = await fs.stat(target);
      if (!st.isFile() || Math.abs(st.mtimeMs - Number(mtime)) > 1) return reply.code(409).send({ error: 'File changed since it was opened. Reload before saving.' });
      await fs.writeFile(target, content, { encoding: 'utf8', mode: st.mode });
      audit(req.user, req.fileServer.id, `file edited: ${relative}`);
      return { ok: true };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });

  app.post('/api/servers/:id/files/mkdir', async (req, reply) => {
    const { path: parent, name, area } = req.body || {};
    if (!cleanName(name)) return reply.code(400).send({ error: 'Invalid folder name' });
    try {
      const target = await safeTarget(selectedRoot(req.fileServer, req.body.area), path.join(parent || '', name));
      await fs.mkdir(target, { recursive: true });
      audit(req.user, req.fileServer.id, `folder created: ${path.relative(selectedRoot(req.fileServer, req.body.area),target)}`);
      return { ok: true };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });

  app.delete('/api/servers/:id/files', async (req, reply) => {
    const relative = req.query.path;
    if (!relative || relative === '.') return reply.code(400).send({ error: 'Cannot delete the selected root directory' });
    try {
      const root = selectedRoot(req.fileServer, req.query.area);
      const target = await safeTarget(root, relative);
      // "./", "a/.." and similar resolve to the root itself, so compare resolved paths, not the raw string.
      if (target === await fs.realpath(root)) return reply.code(400).send({ error: 'Cannot delete the selected root directory' });
      if (req.query.area === 'library') {
        const registered = getServers().some(server => inside(target, path.resolve(server.worldDir)) || inside(path.resolve(server.worldDir), target));
        if (registered) return reply.code(409).send({ error: 'This folder contains a registered server world and cannot be deleted from the library.' });
      }
      const st = await fs.lstat(target);
      if (st.isSymbolicLink()) return reply.code(400).send({ error: 'Symbolic links cannot be deleted here' });
      await fs.rm(target, { recursive: st.isDirectory(), force: false });
      audit(req.user, req.fileServer.id, `file removed: ${relative}`);
      return { ok: true };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });

  app.post('/api/servers/:id/files/upload', async (req, reply) => {
    const { path: parent, name, data, area } = req.body || {};
    if (!cleanName(name) || typeof data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return reply.code(400).send({ error: 'Invalid upload' });
    const bytes = Buffer.from(data, 'base64');
    if (!bytes.length || bytes.length > MAX_UPLOAD) return reply.code(413).send({ error: 'Uploads must be between 1 byte and 20 MB' });
    try {
      const target = await safeTarget(selectedRoot(req.fileServer, req.body.area), path.join(parent || '', name));
      try { await fs.lstat(target); return reply.code(409).send({ error: 'A file with that name already exists' }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      await fs.writeFile(target, bytes, { flag: 'wx', mode: 0o640 });
      audit(req.user, req.fileServer.id, `file uploaded: ${path.relative(selectedRoot(req.fileServer, req.body.area),target)} (${bytes.length} bytes)`);
      return { ok: true };
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
}
