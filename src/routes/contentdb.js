import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { getServer, ROOT } from '../config.js';
import { serviceStatus } from '../systemd.js';
import { audit } from '../audit.js';

const C = 'https://content.luanti.org';
const ID = /^[A-Za-z0-9_.-]{1,80}$/;
const valid = value => typeof value === 'string' && ID.test(value);
const runningStates = new Set(['active', 'activating', 'deactivating']);

async function json(url) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'Luanti-Dashboard/0.2' },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error('ContentDB HTTP ' + response.status);
  return response.json();
}
function openZip(buffer) {
  return new Promise((resolve, reject) => yauzl.fromBuffer(
    buffer, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true },
    (error, zip) => error ? reject(error) : resolve(zip),
  ));
}
function entryStream(zip, entry) {
  return new Promise((resolve, reject) => zip.openReadStream(
    entry, (error, stream) => error ? reject(error) : resolve(stream),
  ));
}
async function unpack(buffer, stage) {
  const zip = await openZip(buffer);
  const seen = new Set();
  let count = 0;
  let total = 0;
  try {
    await fs.mkdir(stage, { mode: 0o750 });
    await new Promise((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', async entry => {
        try {
          if (++count > 1500) throw new Error('Too many archive entries');
          const mode = (entry.externalFileAttributes >>> 16) & 65535;
          if ((mode & 61440) === 40960) throw new Error('Symbolic links are forbidden');
          const name = String(entry.fileName).replace(/\\/g, '/');
          if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')) {
            throw new Error('Unsafe archive path');
          }
          const parts = name.split('/').filter(Boolean);
          if (parts.some(part => part === '.' || part === '..')) throw new Error('Path traversal in archive');
          if (!parts.length) { zip.readEntry(); return; }
          const key = parts.join('/');
          if (seen.has(key)) throw new Error('Duplicate archive path');
          seen.add(key);
          if (entry.uncompressedSize > 48 * 1024 * 1024 || (total += entry.uncompressedSize) > 160 * 1024 * 1024) {
            throw new Error('Archive size limit exceeded');
          }
          if (entry.uncompressedSize > 1048576 && entry.compressedSize && entry.uncompressedSize / entry.compressedSize > 200) {
            throw new Error('Unsafe compression ratio');
          }
          const destination = path.resolve(stage, ...parts);
          const relative = path.relative(stage, destination);
          if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
            throw new Error('Path escapes staging folder');
          }
          if (name.endsWith('/')) {
            await fs.mkdir(destination, { recursive: true, mode: 0o750 });
          } else {
            await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o750 });
            await pipeline(await entryStream(zip, entry), createWriteStream(destination, { flags: 'wx', mode: 0o640 }));
          }
          zip.readEntry();
        } catch (error) {
          reject(error);
          zip.close();
        }
      });
      zip.readEntry();
    });

    let root = stage;
    const items = await fs.readdir(stage, { withFileTypes: true });
    if (items.length === 1 && items[0].isDirectory()) root = path.join(stage, items[0].name);
    let mod = path.basename(root);
    try {
      const conf = await fs.readFile(path.join(root, 'mod.conf'), 'utf8');
      mod = conf.match(/^\s*name\s*=\s*([A-Za-z0-9_.-]+)/m)?.[1] || mod;
    } catch {}
    if (!valid(mod)) throw new Error('No valid mod name found in archive');

    const payload = path.join(stage, 'payload');
    if (root !== stage) {
      await fs.rename(root, payload);
    } else {
      await fs.mkdir(payload);
      for (const name of await fs.readdir(stage)) {
        if (name !== 'payload') await fs.rename(path.join(stage, name), path.join(payload, name));
      }
    }
    return { payload, mod };
  } catch (error) {
    zip.close();
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
async function downloadRelease(author, name, release) {
  const response = await fetch(
    C + '/packages/' + encodeURIComponent(author) + '/' + encodeURIComponent(name) +
      '/releases/' + Number(release) + '/download/',
    { redirect: 'follow', signal: AbortSignal.timeout(60000) },
  );
  if (!response.ok) throw new Error('ContentDB download HTTP ' + response.status);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > 32 * 1024 * 1024 || buffer.length < 4 ||
      (buffer.readUInt32LE(0) !== 0x04034b50 && buffer.readUInt32LE(0) !== 0x06054b50)) {
    throw new Error('Invalid ZIP or package exceeds 32 MB');
  }
  return buffer;
}
async function writePackageMetadata(folder, packageInfo, release) {
  // Tracking data goes in cdb_* keys. The mod's own "name" must stay as the author wrote it, because
  // other mods depend on it and ContentDB package names often differ from mod names.
  const file = path.join(folder, 'mod.conf');
  let conf = '';
  try { conf = await fs.readFile(file, 'utf8'); } catch {}
  const values = { cdb_author: packageInfo.author, cdb_name: packageInfo.name, cdb_release: String(release) };
  for (const [key, value] of Object.entries(values)) {
    const line = key + ' = ' + value;
    const pattern = new RegExp('^\\s*' + key + '\\s*=.*$', 'm');
    if (pattern.test(conf)) conf = conf.replace(pattern, line);
    else conf += (conf && !conf.endsWith('\n') ? '\n' : '') + line + '\n';
  }
  await fs.writeFile(file, conf, { mode: 0o640 });
}
async function readMod(folder, folderName) {
  let conf = '';
  try { conf = await fs.readFile(path.join(folder, 'mod.conf'), 'utf8'); } catch {}
  const value = key => conf.match(new RegExp('^\\s*' + key + '\\s*=\\s*(.*)$', 'm'))?.[1]?.trim() || '';
  const depends = (value('depends') || '').split(',').map(x => x.trim().replace(/\?$/, '')).filter(Boolean);
  let legacy = [];
  try {
    legacy = (await fs.readFile(path.join(folder, 'depends.txt'), 'utf8'))
      .split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#') && !x.endsWith('?'));
  } catch {}
  // Older installs stored tracking in author/name/release; newer ones use cdb_* keys.
  const packageAuthor = value('cdb_author') || value('author');
  const packageName = value('cdb_name') || value('name');
  return {
    name: value('name') || folderName,
    title: value('title') || folderName,
    author: packageAuthor,
    packageAuthor,
    packageName,
    package: packageName && packageAuthor ? packageAuthor + '/' + packageName : '',
    release: Number(value('cdb_release') || value('release')) || 0,
    depends: [...new Set([...depends, ...legacy])],
  };
}
async function installedMods(root) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const mods = [];
  const names = new Set();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    const folder = path.join(root, entry.name);
    const info = await readMod(folder, entry.name);
    mods.push({ ...info, folder: entry.name });
    names.add(info.name);
    names.add(entry.name);
    // A modpack may provide individual mods in its immediate child folders.
    try {
      for (const child of await fs.readdir(folder, { withFileTypes: true })) {
        if (!child.isDirectory() || child.isSymbolicLink()) continue;
        const childInfo = await readMod(path.join(folder, child.name), child.name);
        if (await fs.access(path.join(folder, child.name, 'init.lua')).then(() => true, () => false) || await fs.access(path.join(folder, child.name, 'mod.conf')).then(() => true, () => false)) {
          names.add(childInfo.name);
          names.add(child.name);
        }
      }
    } catch {}
  }
  return { mods, names };
}
function packageParts(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split('/');
  return parts.length === 2 && valid(parts[0]) && valid(parts[1]) ? { author: parts[0], name: parts[1] } : null;
}
async function resolvePackages(rootPackage, installedNames) {
  const ordered = [];
  const visiting = new Set();
  const visited = new Set();
  const provided = new Set(installedNames);

  async function visit(pkg) {
    const key = pkg.author + '/' + pkg.name;
    if (visited.has(key)) return;
    if (visiting.has(key)) throw new Error('ContentDB dependency cycle detected at ' + key);
    visiting.add(key);

    const dependencyMap = await json(C + '/api/packages/' + encodeURIComponent(pkg.author) + '/' +
      encodeURIComponent(pkg.name) + '/dependencies/?only_hard=1');
    const dependencies = Object.values(dependencyMap || {}).flatMap(value => Array.isArray(value) ? value : []);
    for (const dependency of dependencies) {
      if (!dependency || dependency.is_optional || provided.has(dependency.name)) continue;
      const candidates = (Array.isArray(dependency.packages) ? dependency.packages : [])
        .map(packageParts).filter(Boolean);
      if (!candidates.length) throw new Error('No ContentDB package provides required dependency: ' + dependency.name);
      candidates.sort((a, b) => Number(b.name === dependency.name) - Number(a.name === dependency.name));
      let selected = candidates[0];
      const details = await json(C + '/api/packages/' + encodeURIComponent(selected.author) + '/' + encodeURIComponent(selected.name) + '/');
      const provides = Array.isArray(details.provides) ? details.provides : [];
      await visit({ ...selected, release: Number(details.release) });
      provided.add(dependency.name);
      provided.add(selected.name);
      for (const item of provides) if (typeof item === 'string') provided.add(item);
    }

    visiting.delete(key);
    visited.add(key);
    const details = await json(C + '/api/packages/' + encodeURIComponent(pkg.author) + '/' + encodeURIComponent(pkg.name) + '/');
    const release = Number(pkg.release || details.release);
    if (!Number.isInteger(release) || release < 1) throw new Error('ContentDB did not provide a valid release for ' + key);
    ordered.push({ author: pkg.author, name: pkg.name, release, provides: details.provides || [] });
    provided.add(pkg.name);
    for (const item of details.provides || []) if (typeof item === 'string') provided.add(item);
  }
  await visit(rootPackage);
  return ordered;
}
async function assertStopped(server) {
  const status = await serviceStatus(server);
  if (runningStates.has(status.state)) throw new Error('Stop the Luanti server before changing mods.');
}
async function getModsRoot(server) {
  if (!server.modsDir) throw new Error('Configure the server mods directory first.');
  const root = await fs.realpath(server.modsDir);
  if (!(await fs.stat(root)).isDirectory()) throw new Error('Mods path is not a directory');
  return root;
}

export default async function contentDbRoutes(app) {
  async function dashboardBridgeInfo(server) {
    const root = await getModsRoot(server);
    const target = path.join(root, 'dashboard_bridge');
    let installed = false;
    let version = null;
    try {
      const st = await fs.lstat(target);
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('dashboard_bridge path is not a safe directory');
      installed = true;
      const conf = await fs.readFile(path.join(target, 'mod.conf'), 'utf8');
      version = conf.match(/^\\s*version\\s*=\\s*(.+)$/m)?.[1]?.trim() || null;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const worldMeta = path.join(server.worldDir, 'world.mt');
    const metaStat = await fs.lstat(worldMeta);
    if (!metaStat.isFile() || metaStat.isSymbolicLink()) throw new Error('world.mt is not a regular file');
    const meta = await fs.readFile(worldMeta, 'utf8');
    const enabled = /^\\s*load_mod_dashboard_bridge\\s*=\\s*true\\s*$/mi.test(meta);
    const bundledConf = await fs.readFile(path.join(ROOT, 'mod', 'dashboard_bridge', 'mod.conf'), 'utf8');
    const bundledVersion = bundledConf.match(/^\\s*version\\s*=\\s*(.+)$/m)?.[1]?.trim() || null;
    return { installed, enabled, version, bundledVersion };
  }

  app.get('/api/servers/:id/dashboard-bridge', async (req, reply) => {
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    try { return await dashboardBridgeInfo(server); }
    catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.post('/api/servers/:id/dashboard-bridge', async (req, reply) => {
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    const action = req.body?.action;
    if (!['install', 'update'].includes(action)) return reply.code(400).send({ error: 'Action must be install or update.' });
    let root, stage, backup, destination, movedExisting = false;
    try {
      const service = await serviceStatus(server);
      if (!['inactive', 'failed'].includes(service.state)) {
        return reply.code(409).send({ error: 'Stop this server first. The dashboard cannot safely verify that the world is stopped.' });
      }
      root = await getModsRoot(server);
      const info = await dashboardBridgeInfo(server);
      if (action === 'install' && info.installed) return reply.code(409).send({ error: 'dashboard_bridge is already installed. Use Update instead.' });
      if (action === 'update' && !info.installed) return reply.code(404).send({ error: 'dashboard_bridge is not installed. Use Install instead.' });

      const source = path.join(ROOT, 'mod', 'dashboard_bridge');
      const sourceStat = await fs.stat(source);
      if (!sourceStat.isDirectory()) throw new Error('Bundled dashboard_bridge source is missing.');
      destination = path.join(root, 'dashboard_bridge');
      stage = path.join(root, '.dashboard-bridge-stage-' + randomUUID());
      await fs.cp(source, stage, { recursive: true, errorOnExist: true, force: false });
      const recovery = path.join(root, '.luanti-md-removed');
      await fs.mkdir(recovery, { recursive: true, mode: 0o700 });
      const recoveryStat = await fs.lstat(recovery);
      if (!recoveryStat.isDirectory() || recoveryStat.isSymbolicLink()) throw new Error('Mod recovery path is not a safe directory.');
      if (info.installed) {
        backup = path.join(recovery, 'dashboard_bridge-' + Date.now() + '-' + randomUUID().slice(0, 8));
        await fs.rename(destination, backup);
        movedExisting = true;
      }
      try {
        await fs.rename(stage, destination);
        stage = null;
      } catch (error) {
        if (movedExisting) { await fs.rename(backup, destination); movedExisting = false; }
        throw error;
      }

      const worldMeta = path.join(server.worldDir, 'world.mt');
      const oldMeta = await fs.readFile(worldMeta, 'utf8');
      const metaStat = await fs.stat(worldMeta);
      const line = 'load_mod_dashboard_bridge = true';
      const nextMeta = /^\\s*load_mod_dashboard_bridge\\s*=.*$/mi.test(oldMeta)
        ? oldMeta.replace(/^\\s*load_mod_dashboard_bridge\\s*=.*$/mi, line)
        : oldMeta + (oldMeta.endsWith('\\n') || oldMeta.length === 0 ? '' : '\\n') + line + '\\n';
      const tempMeta = worldMeta + '.dashboard-bridge-' + randomUUID();
      try {
        await fs.writeFile(tempMeta, nextMeta, { mode: metaStat.mode });
        await fs.rename(tempMeta, worldMeta);
      } catch (error) {
        await fs.rm(tempMeta, { force: true }).catch(() => {});
        await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
        if (movedExisting) await fs.rename(backup, destination).catch(() => {});
        throw error;
      }
      audit(req.user, server.id, 'dashboard_bridge ' + action + (backup ? '; previous version backed up to ' + path.basename(backup) : ''));
      return { ok: true, action, backup: backup ? path.basename(backup) : null, enabled: true };
    } catch (error) {
      if (stage) await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
      return reply.code(error.message.startsWith('Stop this server') ? 409 : 400).send({ error: error.message || 'dashboard_bridge operation failed' });
    }
  });
  app.get('/api/servers/:id/contentdb/search', async (req, reply) => {
    if (!getServer(req.params.id)) return reply.code(404).send({ error: 'Unknown server' });
    const query = String(req.query.q || '').trim().slice(0, 100);
    if (!query) return { packages: [] };
    try {
      const packages = await json(C + '/api/packages/?type=mod&q=' + encodeURIComponent(query));
      return { packages: (Array.isArray(packages) ? packages : []).slice(0, 40).map(pkg => ({
        author: pkg.author, name: pkg.name, title: pkg.title || pkg.name,
        description: pkg.short_description || '', release: pkg.release,
      })) };
    } catch (error) {
      return reply.code(502).send({ error: error.message });
    }
  });

  app.get('/api/servers/:id/mods', async (req, reply) => {
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    try {
      const root = await getModsRoot(server);
      const { mods } = await installedMods(root);
      const tracked = mods.filter(mod => mod.packageAuthor && mod.packageName && mod.release > 0);
      const updates = new Map();
      await Promise.all(tracked.map(async mod => {
        try {
          const details = await json(C + '/api/packages/' + encodeURIComponent(mod.packageAuthor) + '/' + encodeURIComponent(mod.packageName) + '/');
          if (Number(details.release) > mod.release) updates.set(mod.folder, Number(details.release));
        } catch {}
      }));
      return {
        mods: mods.map(mod => ({
          name: mod.folder, title: mod.title, author: mod.author,
          package: mod.package, release: mod.release || null,
          updateRelease: updates.get(mod.folder) || null,
          tracked: Boolean(mod.package && mod.release),
        })),
      };
    } catch (error) {
      return reply.code(400).send({ error: error.message });
    }
  });

  app.post('/api/servers/:id/contentdb/install', async (req, reply) => {
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    const { author, name, release } = req.body || {};
    if (!valid(author) || !valid(name) || !Number.isInteger(Number(release)) || Number(release) < 1) {
      return reply.code(400).send({ error: 'Invalid ContentDB package.' });
    }
    let root;
    let stage;
    const moved = [];
    try {
      await assertStopped(server);
      root = await getModsRoot(server);
      const current = await installedMods(root);
      const packages = await resolvePackages({ author, name, release: Number(release) }, current.names);
      stage = path.join(root, '.cdb-' + randomUUID());
      await fs.mkdir(stage, { mode: 0o700 });
      const prepared = [];
      for (let index = 0; index < packages.length; index++) {
        const pkg = packages[index];
        const buffer = await downloadRelease(pkg.author, pkg.name, pkg.release);
        const result = await unpack(buffer, path.join(stage, 'package-' + index));
        await writePackageMetadata(result.payload, pkg, pkg.release);
        const destination = path.join(root, result.mod);
        try {
          await fs.lstat(destination);
          throw new Error('Mod folder already exists: ' + result.mod + '. Refusing to overwrite it.');
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (prepared.some(item => item.mod === result.mod)) throw new Error('Two packages would install to the same mod folder: ' + result.mod);
        prepared.push({ ...result, destination, package: pkg });
      }
      for (const item of prepared) {
        await fs.rename(item.payload, item.destination);
        moved.push(item);
      }
      await fs.rm(stage, { recursive: true, force: true });
      audit(req.user, server.id, 'ContentDB packages installed: ' + packages.map(pkg => pkg.author + '/' + pkg.name).join(', '));
      return { ok: true, mod: prepared.at(-1)?.mod, installed: prepared.map(item => item.mod), dependencies: prepared.length - 1 };
    } catch (error) {
      for (const item of moved.reverse()) {
        await fs.rename(item.destination, item.payload).catch(() => {});
      }
      if (stage) await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
      return reply.code(error.message.startsWith('Stop the Luanti') ? 409 : 400).send({ error: error.message || 'Install failed' });
    }
  });

  app.post('/api/servers/:id/mods/:mod/update', async (req, reply) => {
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    const modName = req.params.mod;
    if (!valid(modName)) return reply.code(400).send({ error: 'Invalid mod name' });
    let stage;
    let destination;
    let previous;
    try {
      await assertStopped(server);
      const root = await getModsRoot(server);
      const current = await installedMods(root);
      const mod = current.mods.find(item => item.folder === modName);
      if (!mod) return reply.code(404).send({ error: 'Installed mod not found' });
      if (!mod.packageAuthor || !mod.packageName || !mod.release) return reply.code(409).send({ error: 'This mod has no ContentDB release metadata. Reinstall it from ContentDB to enable managed updates.' });
      const details = await json(C + '/api/packages/' + encodeURIComponent(mod.packageAuthor) + '/' + encodeURIComponent(mod.packageName) + '/');
      const latest = Number(details.release);
      if (!Number.isInteger(latest) || latest < 1) throw new Error('ContentDB did not return a valid latest release');
      if (latest <= mod.release) return { ok: true, updated: false, release: mod.release };
      stage = path.join(root, '.cdb-update-' + randomUUID());
      const result = await unpack(await downloadRelease(mod.packageAuthor, mod.packageName, latest), stage);
      if (result.mod !== modName) throw new Error('The new release changes the installed mod folder name. Update was stopped to avoid removing the wrong folder.');
      await writePackageMetadata(result.payload, { author: mod.packageAuthor, name: mod.packageName }, latest);
      destination = path.join(root, modName);
      previous = path.join(stage, 'previous');
      await fs.rename(destination, previous);
      try {
        await fs.rename(result.payload, destination);
      } catch (error) {
        await fs.rename(previous, destination);
        throw error;
      }
      await fs.rm(stage, { recursive: true, force: true });
      audit(req.user, server.id, 'ContentDB mod updated: ' + mod.packageAuthor + '/' + mod.packageName + ' to release ' + latest);
      return { ok: true, updated: true, mod: modName, release: latest };
    } catch (error) {
      if (stage) {
        if (previous && destination) {
          try { await fs.access(destination); } catch { await fs.rename(previous, destination).catch(() => {}); }
        }
        await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
      }
      return reply.code(error.message.startsWith('Stop the Luanti') ? 409 : 400).send({ error: error.message || 'Update failed' });
    }
  });

  app.delete('/api/servers/:id/mods/:mod', async (req, reply) => {
    const server = getServer(req.params.id);
    if (!server) return reply.code(404).send({ error: 'Unknown server' });
    const modName = req.params.mod;
    if (!valid(modName) || modName.startsWith('.')) return reply.code(400).send({ error: 'Invalid mod name' });
    try {
      await assertStopped(server);
      const root = await getModsRoot(server);
      const { mods } = await installedMods(root);
      const target = mods.find(mod => mod.folder === modName);
      if (!target) return reply.code(404).send({ error: 'Installed mod not found' });
      const dependents = mods.filter(mod => mod.folder !== modName && mod.depends.includes(target.name)).map(mod => mod.folder);
      if (dependents.length) return reply.code(409).send({
        error: 'Cannot remove ' + target.name + '; installed mods depend on it.',
        dependents,
      });
      const source = path.join(root, modName);
      const stat = await fs.lstat(source);
      if (!stat.isDirectory() || stat.isSymbolicLink() || path.dirname(await fs.realpath(source)) !== root) {
        return reply.code(400).send({ error: 'Mod folder is not a safe direct child of the configured mods directory.' });
      }
      const trash = path.join(root, '.luanti-md-removed');
      await fs.mkdir(trash, { recursive: true, mode: 0o700 });
      const trashStat = await fs.lstat(trash);
      if (!trashStat.isDirectory() || trashStat.isSymbolicLink() || await fs.realpath(trash) !== path.join(root, '.luanti-md-removed')) {
        return reply.code(400).send({ error: 'Recovery folder is not a safe directory inside the mods directory.' });
      }
      const removed = path.join(trash, modName + '-' + Date.now() + '-' + randomUUID().slice(0, 8));
      await fs.rename(source, removed);
      audit(req.user, server.id, 'Mod removed (recoverable): ' + modName);
      return { ok: true, removed: modName, recoverable: true };
    } catch (error) {
      return reply.code(error.message.startsWith('Stop the Luanti') ? 409 : 400).send({ error: error.message || 'Removal failed' });
    }
  });
}
