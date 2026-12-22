import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import readline from 'node:readline';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readAgentStatus } from '../src/playit.js';

test('reads the verified Playit v2 get_status IPC response', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'playit-ipc-'));
  const socketPath = path.join(dir, 'agent.sock');
  const server = net.createServer(socket => {
    socket.write(JSON.stringify({
      message_kind: 'hello',
      data: { protocol: { ipc_version: 2, capabilities: ['structured_responses', 'rich_status'] } },
    }) + '\n');
    const lines = readline.createInterface({ input: socket });
    lines.once('line', line => {
      const request = JSON.parse(line);
      assert.equal(request.request.request.type, 'get_status');
      socket.write(JSON.stringify({
        message_kind: 'response',
        data: {
          ipc_version: 2,
          request_id: request.request_id,
          response: {
            type: 'status',
            data: {
              phase: 'running',
              pid: 1022,
              uptime_secs: 6122,
              version: '1.0.10',
              last_error: null,
              protocol: { ipc_version: 2, capabilities: ['structured_responses'] },
            },
          },
        },
      }) + '\n');
    });
  });

  try {
    await new Promise((resolve, reject) => server.listen(socketPath, resolve).once('error', reject));
    const result = await readAgentStatus(socketPath);
    assert.equal(result.available, true);
    assert.equal(result.phase, 'running');
    assert.equal(result.pid, 1022);
    assert.equal(result.uptimeSecs, 6122);
    assert.equal(result.version, '1.0.10');
    assert.equal(result.lastError, null);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
