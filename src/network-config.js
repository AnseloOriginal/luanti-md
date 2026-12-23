import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseConf } from './luanti.js';

export function updateLocalPortText(original, localPort) {
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
    throw new Error('Local UDP port must be between 1 and 65535.');
  }
  const currentPort = Number(parseConf(original).get('port')) || 30000;
  if (currentPort === localPort) return { content: original, currentPort, changed: false };

  const lines = original ? original.split(/\r?\n/) : [];
  const matcher = /^\s*port\s*=/;
  let found = false;
  const next = [];
  for (const line of lines) {
    if (matcher.test(line) && !line.trimStart().startsWith('#')) {
      if (!found) {
        next.push('port = ' + localPort);
        found = true;
      }
    } else {
      next.push(line);
    }
  }
  if (!found) next.push('port = ' + localPort);
  const content = next.join('\n').replace(/\n+$/, '') + '\n';
  return { content, currentPort, changed: content !== original };
}

async function writeAtomically(file, content, mode) {
  const temporary = file + '.luanti-md-' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    await fs.writeFile(temporary, content, { flag: 'wx', mode });
    await fs.chmod(temporary, mode);
    await fs.rename(temporary, file);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export async function writeWorldLocalPort(server, localPort, backupDir) {
  if (!server.configFile) {
    throw new Error('Configure this world’s Luanti configuration file in Server Settings before assigning a Playit tunnel.');
  }

  const file = server.configFile;
  let original = '';
  let existed = true;
  let originalMode = 0o600;
  try {
    const [content, stat] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
    original = content;
    originalMode = stat.mode & 0o777;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    existed = false;
  }

  const update = updateLocalPortText(original, localPort);
  if (!update.changed) {
    return { changed: false, previousPort: update.currentPort, backup: null };
  }

  let backup = null;
  if (existed) {
    await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
    backup = path.basename(file) + '.playit-' + new Date().toISOString().replace(/[:.]/g, '-') +
      '-' + crypto.randomBytes(3).toString('hex') + '.bak';
    await fs.copyFile(file, path.join(backupDir, backup));
  }

  await fs.mkdir(path.dirname(file), { recursive: true });
  await writeAtomically(file, update.content, originalMode);
  return {
    changed: true,
    previousPort: update.currentPort,
    previousContent: original,
    existed,
    originalMode,
    content: update.content,
    backup,
  };
}

export async function restoreWorldLocalPort(server, change) {
  if (!change?.changed) return;
  const file = server.configFile;
  const current = await fs.readFile(file, 'utf8');
  if (current !== change.content) {
    throw new Error('The Luanti configuration changed after the tunnel assignment; refusing to overwrite the newer file.');
  }
  if (!change.existed) {
    await fs.rm(file, { force: true });
    return;
  }
  await writeAtomically(file, change.previousContent, change.originalMode || 0o600);
}
