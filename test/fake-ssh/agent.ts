import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ssh2 from 'ssh2';
import type { ParsedKey } from 'ssh2';
import { fingerprintOf, type TestKey } from './keys';

/** An agent that holds keys of a test, for `SSH_AUTH_SOCK` and `IdentityAgent`. */

export interface FakeAgent {
  /** A socket, or a named pipe on Windows. */
  path: string;
  /** What clients asked, in order. A test counts them to know which agent was used. */
  requests: { kind: 'identities' | 'sign'; key?: string }[];
  close(): Promise<void>;
}

function parsed({ privateKey }: TestKey): ParsedKey {
  const key = ssh2.utils.parseKey(privateKey);
  if (key instanceof Error) throw key;
  return key;
}

export async function startFakeAgent(keys: readonly TestKey[]): Promise<FakeAgent> {
  const held = keys.map(parsed);
  const requests: FakeAgent['requests'] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    const protocol = new ssh2.AgentProtocol(false);
    protocol.on('error', () => socket.destroy());
    protocol.on('identities', (request) => {
      requests.push({ kind: 'identities' });
      protocol.getIdentitiesReply(request, held);
    });
    protocol.on('sign', (request, publicKey, data, { hash }) => {
      const wanted = publicKey.getPublicSSH();
      requests.push({ kind: 'sign', key: fingerprintOf(wanted) });
      const key = held.find((one) => one.getPublicSSH().equals(wanted));
      const signature = key?.sign(data, hash);
      if (!signature || signature instanceof Error) protocol.failureReply(request);
      else protocol.signReply(request, signature);
    });
    socket.pipe(protocol).pipe(socket);
  });
  const folder = await mkdtemp(join(tmpdir(), 'koda-agent-'));
  const path =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\koda-agent-${randomBytes(6).toString('hex')}`
      : join(folder, 'agent.sock');
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  return {
    path,
    requests,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(folder, { recursive: true, force: true });
    },
  };
}
