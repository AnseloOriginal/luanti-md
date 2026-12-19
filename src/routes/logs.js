import { getServer } from '../config.js';
import { follow, tail } from '../logs.js';

export default async function logsRoutes(app) {
  app.decorateRequest('lserver', null);
  app.addHook('preHandler', async (req, reply) => {
    req.lserver = getServer(req.params.id);
    if (!req.lserver) return reply.code(404).send({ error: 'Unknown server' });
    if (!req.lserver.logFile) return reply.code(404).send({ error: 'No log file configured for this server. Set the log file in the server settings.' });
  });

  app.get('/api/servers/:id/logs', async (req) => {
    const n = Math.min(Math.max(Number(req.query.lines) || 300, 1), 2000);
    try {
      return { lines: (await tail(req.lserver.logFile, n)).lines };
    } catch (e) {
      if (e.code === 'ENOENT') return { lines: [] };
      throw e;
    }
  });

  // Server-sent events: one "init" event with recent lines, then "lines" events as the file grows.
  app.get('/api/servers/:id/logs/stream', async (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    let initial = { lines: [], size: 0 };
    try {
      initial = await tail(req.lserver.logFile, 300);
    } catch {
      /* log file may not exist yet */
    }
    send('init', { lines: initial.lines });

    const stop = follow(req.lserver.logFile, initial.size, (lines) => send('lines', { lines }), () => send('reset', {}));
    const beat = setInterval(() => res.write(': ping\n\n'), 20000);
    req.raw.on('close', () => {
      stop();
      clearInterval(beat);
    });
  });
}
