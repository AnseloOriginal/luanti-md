import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';

function run(cmd, args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function systemctlArgs(server, ...rest) {
  return [...(server.systemd === 'user' ? ['--user'] : []), ...rest];
}

/** Returns { state, sub, pid, uptimeSec } where state is active|inactive|failed|activating|deactivating|unknown. */
export async function serviceStatus(server) {
  if (!server.unit) return { state: 'unmanaged', sub: '', pid: 0, uptimeSec: null };
  const props = 'ActiveState,SubState,MainPID,ActiveEnterTimestampMonotonic,LoadState';
  const r = await run('systemctl', systemctlArgs(server, 'show', server.unit, `--property=${props}`));
  if (!r.ok) return { state: 'unknown', sub: '', pid: 0, uptimeSec: null, error: r.stderr.trim() || 'systemctl failed' };

  const kv = Object.fromEntries(
    r.stdout
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const i = l.indexOf('=');
        return [l.slice(0, i), l.slice(i + 1)];
      }),
  );
  if (kv.LoadState === 'not-found') return { state: 'unknown', sub: '', pid: 0, uptimeSec: null, error: `Unit ${server.unit} not found` };

  let uptimeSec = null;
  if (kv.ActiveState === 'active') {
    try {
      const bootSec = Number((await fs.readFile('/proc/uptime', 'utf8')).split(' ')[0]);
      const enterSec = Number(kv.ActiveEnterTimestampMonotonic) / 1e6;
      if (Number.isFinite(bootSec) && enterSec > 0) uptimeSec = Math.max(0, Math.round(bootSec - enterSec));
    } catch {
      /* non-Linux: leave null */
    }
  }
  return { state: kv.ActiveState || 'unknown', sub: kv.SubState || '', pid: Number(kv.MainPID) || 0, uptimeSec };
}

export const ACTIONS = ['start', 'stop', 'restart'];

export function serviceActionInvocation(server, action) {
  const generated = /^luanti-([a-z0-9][a-z0-9-]{0,31})\.service$/.exec(server.unit || '');
  if (generated && server.systemd !== 'user' && server.worldDir?.startsWith('/opt/luanti/luanti/worlds/')) {
    return { command: 'sudo', args: ['-n', '/usr/local/sbin/luanti-dashboard-service-control', action, generated[1]] };
  }
  const args = systemctlArgs(server, action, server.unit);
  if (server.systemd === 'user') return { command: 'systemctl', args };
  // System services always use non-interactive sudo. The dashboard must never
  // wait for a password prompt that has no interactive terminal to receive it.
  return { command: 'sudo', args: ['-n', '/usr/bin/systemctl', ...args] };
}

export async function serviceAction(server, action) {
  if (!server.unit) return { ok: false, message: 'This server has no systemd unit configured' };
  if (!ACTIONS.includes(action)) return { ok: false, message: 'Unknown action' };
  const invocation = serviceActionInvocation(server, action);
  const r = await run(invocation.command, invocation.args, 60000);
  if (r.ok) return { ok: true, message: `${action} requested` };
  const hint = invocation.command === 'sudo' && /(password is required|a password is required|not allowed to execute)/i.test(r.stderr)
    ? ' (check the dashboard user’s NOPASSWD rule in /etc/sudoers.d/luanti-dashboard; see deploy/sudoers.example)'
    : '';
  return { ok: false, message: (r.stderr.trim() || `systemctl ${action} failed`) + hint };
}
