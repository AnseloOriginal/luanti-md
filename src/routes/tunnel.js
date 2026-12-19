import { provisionTunnel, installCloudflared, tunnelStatus, removeTunnel, discoverCloudflare } from '../tunnel.js';

export default async function tunnelRoutes(app) {
  app.get('/api/tunnel/status', async (req, reply) => {
    try { return await tunnelStatus(); }
    catch (error) { return reply.code(502).send({ error: error.message }); }
  });

  app.post('/api/tunnel/discover', async (req, reply) => {\n    try { return await discoverCloudflare(req.user, req.body?.apiToken, req.body?.code); }\n    catch (error) { return reply.code(400).send({ error: error.message }); }\n  });\n\n  app.post('/api/tunnel/install', async (req, reply) => {
    try { return await installCloudflared(req.user, req.body?.code); }
    catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.post('/api/tunnel/setup', async (req, reply) => {
    try { return await provisionTunnel(req.user, req.body || {}); }
    catch (error) { return reply.code(400).send({ error: error.message }); }
  });

  app.delete('/api/tunnel', async (req, reply) => {
    try { return await removeTunnel(req.user, req.body?.code); }
    catch (error) { return reply.code(502).send({ error: error.message }); }
  });
}
