import path from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { ROOT, settings } from './config.js';
import { ensureAdmin, registerAuth } from './auth.js';
import serversRoutes from './routes/servers.js';
import logsRoutes from './routes/logs.js';
import playersRoutes from './routes/players.js';
import configRoutes from './routes/config.js';
import setupRoutes from './routes/setup.js';
import fileRoutes from './routes/files.js';
import tunnelRoutes from './routes/tunnel.js';
import { startTunnelSupervisor } from './tunnel.js';

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info' },
  trustProxy: settings.trustProxy,
  bodyLimit: 24 * 1024 * 1024,
});

app.addHook('onSend', async (req, reply) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
});

await registerAuth(app);
await app.register(setupRoutes);
await app.register(serversRoutes);
await app.register(logsRoutes);
await app.register(playersRoutes);
await app.register(configRoutes);
await app.register(fileRoutes);
await app.register(tunnelRoutes);
await app.register(fastifyStatic, { root: path.join(ROOT, 'public') });

const firstPassword = ensureAdmin();
if (firstPassword) {
  app.log.warn(`First run: created user "admin" with password: ${firstPassword}`);
  app.log.warn('Change it after signing in, or reset it with: npm run user -- admin <new-password>');
}

await app.listen({ host: settings.host, port: settings.port });
startTunnelSupervisor().catch(error => app.log.error({ err: error }, 'Could not start Cloudflare Tunnel connector'));
