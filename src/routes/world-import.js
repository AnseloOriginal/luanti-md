import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { getServer } from '../config.js';
import { audit } from '../audit.js';

const MAX_ARCHIVE = 20 * 1024 * 1024;
const MAX_FILE = 64 * 1024 * 1024;
const MAX_TOTAL = 256 * 1024 * 1024;
const MAX_ENTRIES = 1000;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

function openZip(buffer) {
  return new Promise((resolve, reject) => yauzl.fromBuffer(buffer, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (error, zip) => error ? reject(error) : resolve(zip)));
}
function readStream(zip, entry) {
  return new Promise((resolve, reject) => zip.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream)));
}
function safeEntryName(raw) {
  const name = String(raw).replace(/\\/g, '/');
  if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')) throw new Error('Archive contains an unsafe file path');
  const parts = name.split('/').filter(Boolean);
  if (parts.some(part => part === '.' || part === '..')) throw new Error('Archive contains path traversal');
  return parts;
}
function isSymlink(entry) {
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  return (mode & 0o170000) === 0o120000;
}
async function extractWorld(buffer, destination) {
  const zip = await openZip(buffer);
  const seen = new Set();
  let count = 0, total = 0, worldMarker = false;
  try {
    await fs.mkdir(destination, { recursive: false, mode: 0o750 });
    await new Promise((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', async entry => {
        try {
          if (++count > MAX_ENTRIES) throw new Error('Archive contains too many entries (maximum 1,000)');
          if (isSymlink(entry)) throw new Error('Symbolic links are not allowed in world archives');
          const parts = safeEntryName(entry.fileName);
          if (!parts.length) { zip.readEntry(); return; }
          const key = parts.join('/');
          if (seen.has(key)) throw new Error('Archive contains duplicate paths');
          seen.add(key);
          const directory = entry.fileName.endsWith('/');
          if (entry.uncompressedSize > MAX_FILE) throw new Error(`Archive entry exceeds the 64 MB per-file limit: ${key}`);
          total += entry.uncompressedSize;
          if (total > MAX_TOTAL) throw new Error('Uncompressed archive exceeds the 256 MB limit');
          if (entry.uncompressedSize > 1024 * 1024 && entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > 250) throw new Error('Archive compression ratio is too high');
          const target = path.resolve(destination, ...parts);
          const rel = path.relative(destination, target);
          if (rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) throw new Error('Archive path escapes the import directory');
          if (directory) {
            await fs.mkdir(target, { recursive: true, mode: 0o750 });
          } else {
            await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o750 });
            const stream = await readStream(zip, entry);
            await pipeline(stream, createWriteStream(target, { flags: 'wx', mode: 0o640 }));
            if (path.basename(target) === 'world.mt') worldMarker = true;
          }
          zip.readEntry();
        } catch (error) { reject(error); zip.close(); }
      });
      zip.readEntry();
    });
    if (!worldMarker) throw new Error('This ZIP does not contain a world.mt file. Select a Luanti world archive.');
  } catch (error) {
    zip.close();
    await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export default async function worldImportRoutes(app) {
  app.post('/api/servers/:id/world-import', async (req, reply) => {
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    const { name, data } = req.body || {};
    if (typeof name !== 'string' || !SAFE_NAME.test(name.trim()) || name.trim() === '.' || name.trim() === '..') return reply.code(400).send({ error: 'Choose a world name using letters, numbers, spaces, dots, hyphens or underscores (64 characters max).' });
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return reply.code(400).send({ error: 'Choose a valid ZIP archive.' });
    const buffer = Buffer.from(data, 'base64');
    if (!buffer.length || buffer.length > MAX_ARCHIVE) return reply.code(413).send({ error: 'ZIP uploads must be between 1 byte and 20 MB.' });
    if (buffer.readUInt32LE(0) !== 0x04034b50 && buffer.readUInt32LE(0) !== 0x06054b50) return reply.code(400).send({ error: 'The uploaded file is not a ZIP archive.' });
    const library = path.dirname(path.resolve(server.worldDir));
    const finalPath = path.join(library, name.trim());
    const stage = path.join(library, `.luanti-import-${randomUUID()}`);
    try {
      await fs.access(library);
      try { await fs.lstat(finalPath); return reply.code(409).send({ error: 'A world with that name already exists. Choose another name.' }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await extractWorld(buffer, stage);
      // Support archives containing one enclosing folder as well as world files at the ZIP root.
      let worldRoot = stage;
      const top = await fs.readdir(stage, { withFileTypes: true });
      if (!top.some(entry => entry.isFile() && entry.name === 'world.mt') && top.length === 1 && top[0].isDirectory()) worldRoot = path.join(stage, top[0].name);
      await fs.access(path.join(worldRoot, 'world.mt'));
      await fs.rename(worldRoot, finalPath);
      await fs.rm(stage, { recursive: true, force: true });
      audit(req.user, server.id, `world imported from ZIP: ${name.trim()}`);
      return { ok: true, name: name.trim(), worldDir: finalPath, message: 'World imported. Review its settings and register it as a server before starting it.' };
    } catch (error) {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
      return reply.code(400).send({ error: error.message || 'World import failed.' });
    }
  });
}
