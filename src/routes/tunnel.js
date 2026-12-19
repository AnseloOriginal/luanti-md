import { provisionTunnel, installCloudflared, tunnelStatus, removeTunnel } from '../tunnel.js';

export default async function tunnelRoutes(app) {
  app.get('/api/tunnel/status', async (req, reply) => {
    try { return await tunnelStatus(); }
    catch (error) { return reply.code(502).send({ error: error.message }); }
  });

  app.post('/api/tunnel/install', async (req, reply) => {
    try { return await installCloudflared(req.user); }
    catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.post('/api/tunnel/setup', async (req, reply) => {
    try { return await provisionTunnel(req.user, req.body || {}); }
    catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.delete('/api/tunnel', async (req, reply) => {
    try { return await removeTunnel(req.user); }
    catch (error) { return reply.code(502).send({ error: error.message }); }
  });
}
