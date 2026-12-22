import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const OWNER = 'AnseloOriginal';
const REPO = 'luanti-md';

async function command(file, args, timeout = 15000) {
  const { stdout } = await exec(file, args, { timeout, maxBuffer: 1024 * 1024 });
  return String(stdout).trim();
}

export default async function updateRoutes(app) {
  app.get('/api/update', async (req, reply) => {
    try {
      const current = await command('git', ['-C', process.cwd(), 'rev-parse', 'HEAD']);
      const response = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/commits/main`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'luanti-md-updater' },
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
      const latest = await response.json();
      return {
        current,
        latest: latest.sha,
        updateAvailable: current !== latest.sha,
        message: latest.commit?.message?.split('\\n')[0] || 'Latest main update',
        publishedAt: latest.commit?.committer?.date || null,
        url: latest.html_url || `https://github.com/${OWNER}/${REPO}/commit/${latest.sha}`,
      };
    } catch (error) {
      req.log.warn({ err: error }, 'Could not check dashboard updates');
      return reply.code(503).send({ error: 'Could not check GitHub for updates. Check the server internet connection and try again.' });
    }
  });

  app.post('/api/update', async (req, reply) => {
    try {
      const result = await exec('sudo', ['-n', 'systemctl', 'start', '--no-block', 'luanti-dashboard-updater.service'], {
        timeout: 5000, maxBuffer: 1024 * 1024,
      });
      return reply.code(202).send({ ok: true, message: 'Update started. The dashboard will restart shortly.' });
    } catch (error) {
      req.log.error({ err: error }, 'Could not start dashboard updater');
      return reply.code(503).send({ error: 'The updater is not installed or the dashboard user is not permitted to start it. Follow the one-time updater setup instructions.' });
    }
  });
}
