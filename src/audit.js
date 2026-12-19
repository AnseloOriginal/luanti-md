import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

const FILE = path.join(DATA_DIR, 'audit.log');

/** Appends one line per administrative action: time, user, server, what happened. */
export function audit(user, serverId, message) {
  const line = `${new Date().toISOString()}\t${user}\t${serverId}\t${message.replace(/[\r\n\t]+/g, ' ')}\n`;
  fs.appendFile(FILE, line, { mode: 0o600 }, () => {});
}
