import crypto from 'node:crypto';
import { setPassword } from './auth.js';

const [, , name, given] = process.argv;
if (!name) {
  console.error('Usage: npm run user -- <username> [password]\nCreates the user or resets their password. A password is generated if omitted.');
  process.exit(1);
}
const password = given || crypto.randomBytes(12).toString('base64url');
try {
  setPassword(name, password);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
console.log(`User "${name}" saved.${given ? '' : ` Password: ${password}`}`);
