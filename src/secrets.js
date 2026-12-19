import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

const KEY_FILE = path.join(DATA_DIR, 'encryption.key');
let key;
try {
  key = fs.readFileSync(KEY_FILE);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  const generated = crypto.randomBytes(32);
  try {
    const fd = fs.openSync(KEY_FILE, 'wx', 0o600);
    fs.writeFileSync(fd, generated);
    fs.closeSync(fd);
    key = generated;
  } catch (writeError) {
    if (writeError.code !== 'EEXIST') throw writeError;
    key = fs.readFileSync(KEY_FILE);
  }
}
if (key.length !== 32) throw new Error('Dashboard encryption key is invalid. Restore the matching encryption.key backup.');

export function encryptSecret(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('hex'), cipher.getAuthTag().toString('hex'), encrypted.toString('hex')].join(':');
}
export function decryptSecret(value) {
  const [version, ivHex, tagHex, dataHex] = String(value).split(':');
  if (version !== 'v1' || !ivHex || !tagHex || !dataHex) throw new Error('Encrypted dashboard secret is invalid.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}
