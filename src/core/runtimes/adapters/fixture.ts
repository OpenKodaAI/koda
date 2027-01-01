import { PassThrough } from 'node:stream';
import { mkdtempSync } from 'node:fs';
import { tempDir } from '../../kernel/testing';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import { FakeClock } from '../../kernel';
import { createLocalWorkspace, rootsGuard, type SpawnOpts } from '../../workspace';
import type { ExternalStart, ExternalTurn } from '../ports';
import type { AdapterDeps, AdapterLaunch } from './ports';

export function peer() {
  const stream = new PassThrough();
  let finish!: () => void;
  const exited = new Promise<{ exitCode: number; signal: null }>((resolve) => {
    finish = () => resolve({ exitCode: 0, signal: null });
  });
  const out: unknown[] = [];
  const emit = (msg: unknown) => stream.write(JSON.stringify(msg) + '\n');
  const exit = () => {
    stream.end();
    finish();
  };
  const kill = vi.fn((_signal?: string) => exit());
  const input = vi.fn((msg: Record<string, unknown>) => {
    const { id, method } = msg;
    if (!method) return;
    if (method === 'initialize') emit({ id, result: {} });
    if (method === 'thread/start' || method === 'thread/resume')
      emit({
        id,
        result: {
          approvalPolicy: 'untrusted',
          sandbox: { type: 'workspaceWrite' },
          thread: { id: 'T' },
        },
      });
    if (method === 'turn/start') emit({ id, result: { turn: { id: 'turn' } } });
  });
  return {
    stream,
    emit,
    out,
    exit,
    input,
    proc: {
      pid: 3,
      pgid: 3,
      output: stream,
      exited,
      kill,
      endInput: () => {},
      write(data: Uint8Array) {
        const msg = JSON.parse(Buffer.from(data).toString());
        out.push(msg);
        input(msg);
      },
    },
  };
}

export function fixture() {
  const { path: root, cleanup } = tempDir('koda-adapter-');
  afterEach(cleanup);
  let n = 0;
  const clock = new FakeClock();
  const workspace = createLocalWorkspace({
    guard: rootsGuard({ writeRoots: [root], readRoots: [], denylist: [] }),
    trashDir: join(root, 'trash'),
    clock,
    sandbox: 'active',
    token: () => String(++n),
  });
  const peers = [peer(), peer(), peer(), peer()] as const;
  let i = 0;
  const spawn = vi.fn(async (_argv: readonly string[], _opts: SpawnOpts) => peers[i++]!.proc);
  workspace.spawn = spawn;
  const signal = new AbortController().signal;
  const start: ExternalStart = {
    sessionId: 's',
    agentId: 'a',
    installation: 'codex',
    credentialId: 'credential',
    hostId: null,
    drive: 'local',
    workspace,
    cwd: root,
    model: { slug: 'x', effort: null },
    permissionMode: 'ask',
    instructions: 'test',
    bridge: { url: 'http://127.0.0.1:1234/mcp', tokenFile: null },
    signal,
  };
  const turn: ExternalTurn = { runId: 'r', turnId: 't', message: 'go', signal };
  const launch: AdapterLaunch = {
    argv: ['codex'],
    env: {},
    mediation: 'handler',
    sandboxed: false,
    oneShot: true,
    steer: false,
    effort: false,
    revision: 'A',
    fullAccessAuthorized: false,
  };
  const deps: AdapterDeps = {
    clock,
    uuid: () => '12345678-1234-4234-8234-123456789abc',
    limits: () => ({ maxProcesses: 2, idleProcessMinutes: 1, turnCapMinutes: 1 }),
    launch: async () => launch,
    oneShotStart: async () => ({ ...start, bridge: null }),
    scratch: async () => ({ dir: mkdtempSync(join(root, 'work-')), close: async () => {} }),
    riskClasses: () => ['execute'],
    permission: vi.fn(async () => false),
    clientTool: vi.fn(async () => ({})),
    lifecycle: vi.fn(),
    established: vi.fn(async () => {}),
    finished: vi.fn(async () => {}),
    capabilities: async () => ({
      steer: 'queue',
      resume: true,
      compact: false,
      oneShot: true,
      models: ['x'],
      permissionModes: ['plan', 'ask', 'auto-edit', 'full-access'],
      fullAccess: { ackRequired: true, unenforced: [] },
      enforcement: [],
    }),
  };
  return { clock, workspace, peers, spawn, start, turn, launch, deps };
}
export async function all<T>(events: AsyncIterable<T>) {
  const values: T[] = [];
  for await (const e of events) values.push(e);
  return values;
}
