import { PassThrough, Readable } from 'node:stream';
import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vitest';
import { testKernel } from '../../src/core/kernel/testing';
import { fixture } from '../../src/core/runtimes/adapters/fixture';
import type { ExternalStart } from '../../src/core/runtimes';
import {
  runRuntimeHelper,
  type ForwardChannel,
  type ForwardReservation,
  type ForwardTarget,
  type RuntimeMediation,
} from '../../src/core/runtimes/policy';
import { privateRuntimeFile } from '../../src/core/runtimes/policy/scratch';

type Receiver = Parameters<ForwardChannel['reserve']>[1];

async function listen(target: ForwardTarget, receive: (socket: Socket) => void) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    receive(socket);
  });
  server.listen('socketPath' in target ? target.socketPath : target);
  await once(server, 'listening');
  const address = server.address();
  if (!address) throw new Error('No test endpoint');
  return {
    endpoint:
      typeof address === 'string'
        ? { socketPath: address }
        : { host: address.address, port: address.port },
    sockets,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export function forwarded(
  kind: 'claude-cli' | 'codex' = 'claude-cli',
  helper = true,
  verified: ForwardChannel['mediation'] = kind === 'claude-cli' ? 'helper' : 'handler',
) {
  const f = fixture();
  const { ids } = testKernel();
  const hostId = ids.next('hst');
  const namespace = ids.ulid();
  const processId = ids.next('prc');
  const controller = new AbortController();
  const link = new AbortController();
  const lease = new AbortController();
  const start: ExternalStart = {
    ...f.start,
    installation: kind,
    drive: 'ssh-channel',
    hostId,
    workspace: { ...f.workspace, target: { kind: 'host', hostId } },
    agentId: ids.next('agt'),
    credentialId: ids.next('crd'),
    sessionId: ids.next('ses'),
    bridge: null,
    signal: controller.signal,
  };
  // Keep the full path below sockaddr_un.sun_path on macOS.
  const runRoot =
    process.platform === 'win32' ? f.start.cwd : realpathSync.native(mkdtempSync('/tmp/koda-fwd-'));
  onTestFinished(() => {
    if (process.platform !== 'win32') rmSync(runRoot, { recursive: true, force: true });
  });
  const dir = join(runRoot, 'rts', processId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let server: Awaited<ReturnType<typeof listen>> | undefined;
  let remove: (() => Promise<void>) | undefined;
  let receive: Receiver | undefined;
  let reservation: ForwardReservation | null = null;
  let keyWrites = 0;
  const close = vi.fn(async () => {
    reservation = null;
    try {
      await server?.close();
    } finally {
      await remove?.();
    }
  });
  const route = (socket: Socket) => {
    if (reservation && receive) receive(reservation, reservation.endpoint, socket);
    else socket.destroy();
  };
  const reserve = vi.fn<ForwardChannel['reserve']>(async (target, accept) => {
    receive = accept;
    server = await listen(target, route);
    reservation = {
      channel,
      endpoint: server.endpoint,
      signal: lease.signal,
      close,
      async stageToken(file, value) {
        if (file !== join(dir, 'bridge.token')) throw new Error('Unowned test file');
        keyWrites++;
        remove = await privateRuntimeFile(file, value);
      },
    };
    return reservation;
  });
  const channel: ForwardChannel = {
    start,
    hostId,
    processId,
    namespace,
    runRoot,
    helper,
    mediation: verified,
    signal: link.signal,
    reserve,
    get reservation() {
      return reservation;
    },
  };
  onTestFinished(async () => {
    link.abort();
    if (reservation || (server && !close.mock.calls.length)) await close();
    await close.mock.results[0]?.value;
  });
  const permission = vi.fn<RuntimeMediation['permission']>(async () => true);
  const call = vi.fn(async () => ({ ok: true, text: 'accepted' }));
  const mediation: RuntimeMediation = {
    permission,
    hook: permission,
    prompt: permission,
    call,
    clientTool: vi.fn(),
    finished: vi.fn(),
    tools: () => [{ name: 'inspect', description: 'Inspect', inputSchema: { type: 'object' } }],
    riskClasses: () => ['read'],
  };
  let n = 1;
  const deps = {
    start,
    processId,
    namespace,
    channel,
    clock: f.clock,
    random: (size: number) => Buffer.alloc(size, n++),
    active: vi.fn(() => ({ start, turn: f.turn, pid: f.peers[0].proc.pid })),
    owner: vi.fn<() => ForwardChannel | null>(() => channel),
    rejected: vi.fn(),
    crossSession: vi.fn(),
    mediation,
  };
  return {
    f,
    deps,
    dir,
    channel,
    link,
    controller,
    lease,
    permission,
    call,
    close,
    reserve,
    writes: () => keyWrites,
    receive: () => receive,
    sockets: () => server?.sockets.size,
    replace: (next: ForwardReservation | null) => {
      reservation = next;
    },
  };
}

export async function helper(
  p: ReturnType<typeof forwarded>,
  args: string[],
  action?: 'inspect' | 'list' | 'approve',
) {
  const stdout = new PassThrough();
  let out = '';
  stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  const hook = { tool_name: 'Read', tool_input: { file_path: 'test.txt' } };
  const rpc = { jsonrpc: '2.0', id: 1 };
  function body() {
    if (!action) return hook;
    if (action === 'list') return { ...rpc, method: 'tools/list' };
    const input = action === 'approve' ? { tool_name: hook.tool_name, input: hook.tool_input } : {};
    return { ...rpc, method: 'tools/call', params: { name: action, arguments: input } };
  }
  const code = await runRuntimeHelper(
    [action ? 'mcp' : 'pre-tool-use', ...args],
    { stdin: Readable.from([JSON.stringify(body()) + '\n']), stdout },
    {},
    p.deps.random,
    p.f.clock,
  );
  return { code, out };
}
