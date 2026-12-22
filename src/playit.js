import net from 'node:net';
import readline from 'node:readline';
import { execFile } from 'node:child_process';

const SOCKET_PATH = process.env.PLAYIT_SOCKET || '/run/playit/playitd.sock';
const UNIT = process.env.PLAYIT_UNIT || 'playit.service';

function command(cmd, args, timeout = 5000) {
  return new Promise(resolve => execFile(cmd, args, { timeout }, (error, stdout, stderr) => {
    resolve({ ok: !error, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() });
  }));
}

function parseProperties(text) {
  return Object.fromEntries(text.split('\n').filter(Boolean).map(line => {
    const i = line.indexOf('=');
    return [line.slice(0, i), line.slice(i + 1)];
  }));
}

/** Read the agent's verified status request over its local IPC socket. */
export async function readAgentStatus(socketPath = SOCKET_PATH, timeoutMs = 2500) {
  const socket = net.createConnection(socketPath);
  socket.setTimeout(timeoutMs);
  const lines = readline.createInterface({ input: socket, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  let timer;
  const nextLine = async () => {
    const result = await Promise.race([
      iterator.next(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Playit IPC response timed out')), timeoutMs); }),
    ]);
    clearTimeout(timer);
    if (result.done) throw new Error('Playit closed its IPC connection');
    try { return JSON.parse(result.value); }
    catch { throw new Error('Playit returned invalid IPC JSON'); }
  };

  try {
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
      socket.setTimeout(timeoutMs, () => reject(new Error('Playit IPC connection timed out')));
    });
    const hello = await nextLine();
    if (hello?.message_kind !== 'hello' || hello?.data?.protocol?.ipc_version !== 2) {
      throw new Error('Unsupported Playit IPC handshake');
    }
    socket.write(JSON.stringify({
      ipc_version: 2,
      request_id: 1,
      request: { type: 'get_status' },
    }) + '\n');
    const message = await nextLine();
    if (message?.message_kind !== 'response' || message?.data?.request_id !== 1) {
      throw new Error('Unexpected Playit IPC response');
    }
    const response = message.data.response;
    if (response?.type !== 'status' || !response.data) {
      throw new Error(response?.data?.message || 'Playit did not return agent status');
    }
    return {
      available: true,
      phase: response.data.phase || 'unknown',
      pid: Number(response.data.pid) || 0,
      uptimeSecs: Number(response.data.uptime_secs) || 0,
      version: response.data.version || null,
      lastError: response.data.last_error || null,
      protocol: response.data.protocol || hello.data.protocol,
    };
  } finally {
    clearTimeout(timer);
    lines.close();
    socket.destroy();
  }
}

export async function playitStatus() {
  const [unit, enabled] = await Promise.all([
    command('systemctl', ['show', UNIT, '--property=LoadState,ActiveState,SubState,MainPID']),
    command('systemctl', ['is-enabled', UNIT]),
  ]);
  const properties = parseProperties(unit.stdout);
  const service = {
    unit: UNIT,
    installed: properties.LoadState !== 'not-found' && Boolean(properties.LoadState),
    state: properties.ActiveState || 'unknown',
    subState: properties.SubState || '',
    pid: Number(properties.MainPID) || 0,
    enabled: enabled.ok && enabled.stdout === 'enabled',
  };

  let agent;
  try {
    agent = await readAgentStatus();
  } catch (error) {
    agent = { available: false, error: error.code === 'EACCES'
      ? 'Dashboard cannot access the Playit socket. Grant its service the playit supplementary group.'
      : error.message };
  }
  return { service, agent };
}
