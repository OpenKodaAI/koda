import { MessageChannel } from 'node:worker_threads';
import { expect, it, onTestFinished } from 'vitest';
import { testKernel } from '../kernel/testing';
import { buildChildEnv } from '../secrets';
import { createDesktopPtyBridge } from './bridge';
import { PtyCommand } from './wire';

const programFiles = 'ProgramFiles(x86)';
const request = {
  owner: 'terminal',
  cwd: 'C:\\Users\\Test User',
  command: 'C:\\Program Files\\Node\\node.exe',
  args: ['peer.ts', 'auth', 'login'],
  stdin: 'pipe',
  runId: null,
  stepId: null,
  sandboxed: false,
  pty: { cols: 80, rows: 24, term: 'xterm-256color' },
} as const;

it.each([
  ['win32', programFiles],
  ['win32', 'PROGRAMFILES(X86)'],
  ['linux', programFiles],
])(
  'L05 AC 5 and L20 AC 17 forward a canonical %s sign-in environment for %s',
  async (platform, key) => {
    const { clock } = testKernel();
    const source = buildChildEnv({
      consumer: 'user-terminal',
      platform,
      source: { [key]: 'fixture' },
    });
    const env = buildChildEnv({
      consumer: 'sign-in-terminal',
      platform,
      source,
      set: { TERM: 'xterm-256color' },
    });
    const expected = platform === 'win32' ? [programFiles, 'TERM'] : ['TERM'];
    expect(Object.keys(env)).toEqual(expected);
    const bridge = createDesktopPtyBridge(clock);
    const { port1, port2 } = new MessageChannel();
    onTestFinished(() => {
      port2.close();
      bridge.close();
    });
    let received: string[] = [];
    port2.on('message', (frame: PtyCommand) => {
      if (frame.op !== 'spawn') return;
      received = Object.keys(frame.env);
      port2.postMessage({ op: 'ready', id: frame.id, pid: 42 });
      port2.postMessage({ op: 'exit', id: frame.id, code: 0 });
    });
    bridge.attach(1, port1);
    const child = await bridge.spawn({ ...request, env });
    expect(await child.exited).toMatchObject({ exitCode: 0 });
    expect(received).toEqual(expected);
  },
);

it.each(['ProgramFiles(arm)', 'PROGRAMFILES(X86)', 'Extra(Name)', 'NAME=VALUE'])(
  'L20 AC 17 rejects unknown punctuation or a noncanonical key %s at the PTY wire',
  (name) => {
    const { command, args, cwd } = request;
    const frame = { op: 'spawn', id: 1, command, args, cwd, cols: 80, rows: 24, scrollback: 1000 };
    const valid = PtyCommand.safeParse({ ...frame, env: { TERM: 'fixture' } });
    expect(valid.success).toBe(true);
    expect(PtyCommand.safeParse({ ...frame, env: { [name]: 'fixture' } }).success).toBe(false);
  },
);
