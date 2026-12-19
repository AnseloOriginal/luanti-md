import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { getServer } from '../config.js';
import { audit } from '../audit.js';
import { createBackup, listBackups, backupPath, deleteBackup, restoreBackup, getBackupPolicy, saveBackupPolicy } from '../backups.js';

export default async function backupRoutes(app) {
  app.decorateRequest('backupServer', null);
  app.addHook('preHandler', async (req, reply) => {
    if (!req.params?.id) return;
    req.backupServer = getServer(req.params.id);
    if (!req.backupServer) return reply.code(404).send({ error: 'Unknown server' });
  });

  app.get('/api/servers/:id/backups', async (req, reply) => {
    try { return { backups: await listBackups(req.backupServer.id), policy: getBackupPolicy(req.backupServer.id) }; }
    catch (error) { return reply.code(500).send({ error: error.message }); }
  });

  app.post('/api/servers/:id/backups', async (req, reply) => {
    try {
      const backup = await createBackup(req.backupServer, { reason: 'manual' });
      audit(req.user, req.backupServer.id, `backup created: ${backup.name} (${backup.size} bytes)`);
      return { ok: true, backup };
    } catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.put('/api/servers/:id/backups/policy', async (req, reply) => {
    try {
      const policy = saveBackupPolicy(req.backupServer.id, req.body || {});
      audit(req.user, req.backupServer.id, `backup schedule changed: enabled=${policy.enabled}, every ${policy.intervalHours}h, keep ${policy.retention}`);
      return { ok: true, policy };
    } catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.get('/api/servers/:id/backups/:name/download', async (req, reply) => {
    try {
      const file = await backupPath(req.backupServer.id, req.params.name);
      const st = await fs.stat(file);
      reply.header('Content-Type', 'application/gzip');
      reply.header('Content-Length', st.size);
      reply.header('Content-Disposition', `attachment; filename="${req.params.name}"`);
      return reply.send(createReadStream(file));
    } catch (error) { return reply.code(404).send({ error: 'Backup not found' }); }
  });

  app.delete('/api/servers/:id/backups/:name', async (req, reply) => {
    try {
      await deleteBackup(req.backupServer.id, req.params.name);
      audit(req.user, req.backupServer.id, `backup deleted: ${req.params.name}`);
      return { ok: true };
    } catch (error) { return reply.code(404).send({ error: 'Backup not found' }); }
  });

  app.post('/api/servers/:id/backups/:name/restore', async (req, reply) => {
    try {
      const result = await restoreBackup(req.backupServer, req.params.name);
      audit(req.user, req.backupServer.id, `world restored from ${req.params.name}; safety backup: ${result.safetyBackup}`);
      return result;
    } catch (error) { return reply.code(400).send({ error: error.message }); }
  });
}
