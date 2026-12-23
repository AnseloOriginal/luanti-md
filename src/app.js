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
import backupRoutes from './routes/backups.js';
import worldImportRoutes from './routes/world-import.js';
import contentDbRoutes from './routes/contentdb.js';
import userRoutes from './routes/users.js';
import playitRoutes from './routes/playit.js';
import networkRoutes from './routes/network.js';
import networkingRoutes from './routes/networking.js';
import updateRoutes from './routes/update.js';
import gamesRoutes from './routes/games.js';

export async function buildApp(options = {}) {
  const app = Fastify({
    logger: options.logger ?? { level: process.env.LOG_LEVEL || 'info' },
    trustProxy: settings.trustProxy,
    bodyLimit: 28 * 1024 * 1024,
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
  await app.register(backupRoutes);
  await app.register(worldImportRoutes);
  await app.register(contentDbRoutes);
  await app.register(tunnelRoutes);
  await app.register(userRoutes);
  await app.register(playitRoutes);
  await app.register(networkRoutes);
  await app.register(networkingRoutes);
  await app.register(updateRoutes);
  await app.register(gamesRoutes);
  await app.register(fastifyStatic, { root: path.join(ROOT, 'public') });

  const firstPassword = ensureAdmin();
  return { app, firstPassword };
}
