import { buildApp } from './app.js';
import { settings } from './config.js';
import { startTunnelSupervisor } from './tunnel.js';
import { startBackupScheduler } from './backups.js';

const { app, firstPassword } = await buildApp();
if (firstPassword) {
  app.log.warn(`First run: created user "admin" with password: ${firstPassword}`);
  app.log.warn('Change it after signing in. Back up data/encryption.key with data/dashboard.sqlite.');
}
const stopBackups = startBackupScheduler(app.log);
app.addHook('onClose', async () => stopBackups());
await app.listen({ host: settings.host, port: settings.port });
startTunnelSupervisor().catch(error => app.log.error({ err: error }, 'Could not start Cloudflare Tunnel connector'));
