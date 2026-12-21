import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';

const CONFIG_NAMES = ['luanti.conf', 'minetest.conf'];
const SYSTEM_CONFIG_DIRS = ['/etc/luanti', '/etc/minetest'];
const WORLD_MARKER = 'world.mt';
export const DEFAULT_ROOTS = ['/opt/luanti', '/var/lib/luanti', '/srv/luanti', '/home/luanti', '/home/minetest', '/var/games/minetest-server'];

const exists = async file => { try { await fs.access(file); return true; } catch { return false; } };

export async function walkWorlds(root, depth = 0, out = []) {
  if (depth > 4 || out.length >= 100) return out;
  let entries;
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return out; }
  if (entries.some(e => e.isFile() && e.name === WORLD_MARKER)) {
    out.push({ worldDir: root, name: path.basename(root) });
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || ['node_modules', '.git', 'cache'].includes(entry.name)) continue;
    await walkWorlds(path.join(root, entry.name), depth + 1, out);
  }
  return out;
}

/** Splits an ExecStart line into words, honouring simple quotes. */
function words(line) {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
}

/** Reads the arguments that matter from the text of a systemd unit (the output of `systemctl cat`). */
export function parseUnitText(text) {
  const result = { world: null, worldname: null, config: null, logfile: null, workingDirectory: null, execStart: '' };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('WorkingDirectory=')) result.workingDirectory = line.slice('WorkingDirectory='.length).replace(/^[-!]/, '');
    if (!line.startsWith('ExecStart=')) continue;
    const argv = words(line.slice('ExecStart='.length).replace(/^[-@:+!]+/, ''));
    result.execStart = argv.join(' ');
    for (let i = 0; i < argv.length; i++) {
      for (const [flag, key] of [['--world', 'world'], ['--worldname', 'worldname'], ['--config', 'config'], ['--logfile', 'logfile']]) {
        if (argv[i] === flag && argv[i + 1]) result[key] = argv[i + 1];
        else if (argv[i].startsWith(flag + '=')) result[key] = argv[i].slice(flag.length + 1);
      }
    }
  }
  return result;
}

/** Looks beside a world (its worlds folder, and the install folder above it) for config, log and mods. */
async function suggestFiles(worldDir) {
  const worldsDir = path.dirname(worldDir);
  const roots = [path.dirname(worldsDir), worldsDir];
  const find = async (names, dirs) => { for (const dir of dirs) for (const name of names) { const f = path.join(dir, name); if (await exists(f)) return f; } return null; };
  const config = (await find(CONFIG_NAMES, roots)) || (await find(CONFIG_NAMES, SYSTEM_CONFIG_DIRS));
  const log = await find(['debug.txt'], roots);
  const modsDir = roots.map(r => path.join(r, 'mods'));
  let mods = null;
  for (const dir of modsDir) if (await exists(dir)) { mods = dir; break; }
  return { config, logFile: log, modsDir: mods };
}

/** Which unit runs this world? Only explicit evidence counts: a unit never matches a world it does not name. */
function unitFor(worldDir, units) {
  const resolved = path.resolve(worldDir);
  const byPath = units.find(u => u.world && path.resolve(u.world) === resolved);
  if (byPath) return byPath;
  const byName = units.filter(u => !u.world && u.worldname && u.worldname === path.basename(resolved));
  return byName.length === 1 ? byName[0] : null;
}

export async function readUnits() {
  const run = (cmd, args) => new Promise(resolve => execFile(cmd, args, { timeout: 8000 }, (_, stdout) => resolve(String(stdout || ''))));
  const listing = await run('systemctl', ['list-unit-files', '--type=service', '--no-legend', '--no-pager']);
  const names = listing.split('\n').map(l => l.trim().split(/\s+/)[0]).filter(n => /(?:luanti|minetest)/i.test(n) && n.endsWith('.service') && !n.includes('@.'));
  return Promise.all(names.map(async name => ({ name, ...parseUnitText(await run('systemctl', ['cat', name])) })));
}

export async function discoverInstallation({ roots = DEFAULT_ROOTS, units = null } = {}) {
  const found = [];
  for (const root of roots) await walkWorlds(root, 0, found);
  const unitList = units ?? (await readUnits().catch(() => []));
  const worlds = [];
  for (const world of found) {
    const files = await suggestFiles(world.worldDir);
    const unit = unitFor(world.worldDir, unitList);
    worlds.push({
      ...world,
      // Values from the unit's own command line are authoritative; fall back to files found beside the world.
      unit: unit ? unit.name : null,
      configFile: unit?.config || files.config,
      logFile: unit?.logfile || files.logFile,
      modsDir: files.modsDir,
    });
  }
  return {
    worlds,
    configs: [...new Set(worlds.map(w => w.configFile).filter(Boolean))],
    units: unitList.map(u => u.name),
    modDirs: [...new Set(worlds.map(w => w.modsDir).filter(Boolean))],
  };
}
