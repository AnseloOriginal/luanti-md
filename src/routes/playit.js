import { playitStatus } from '../playit.js';

export default async function playitRoutes(app) {
  app.get('/api/playit/status', async (req, reply) => {
    try { return await playitStatus(); }
    catch (error) { return reply.code(502).send({ error: error.message }); }
  });
}
