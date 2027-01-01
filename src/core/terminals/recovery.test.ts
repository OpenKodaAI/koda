import { createLocalWorkspace } from '../workspace';
import { it, expect, vi } from 'vitest';
import { MessageChannel } from 'node:worker_threads';
import { testKernel } from '../kernel/testing';
import { createDesktopPtyBridge } from './index';
import { terminalOutput } from './output';
import { createRedactor } from '../secrets';
import type { Clock } from '../kernel';

const command = {
  owner: 'terminal',
  cwd: '/fixture',
  command: 'shell',
  args: [],
  env: { TERM: 'xterm-256color' },
  stdin: 'pipe',
  runId: null,
  stepId: null,
  sandboxed: false,
  pty: { cols: 80, rows: 24, term: 'xterm-256color' },
} as const;
it('L20 AC 17: waits for initial delivery, ends readers on host loss and accepts only the fresh host', async () => {
  const { clock } = testKernel();
  const bridge = createDesktopPtyBridge(clock);
  const connect = (epoch: number) => {
    const { port1, port2 } = new MessageChannel();
    port2.on('message', ({ id, op }) => {
      if (op === 'spawn') port2.postMessage({ op: 'ready', id, pid: 42 });
    });
    bridge.attach(epoch, port1);
    return port2;
  };
  const first = bridge.spawn(command);
  const port = connect(1);
  try {
    const proc = await first;
    const snapshot = proc.pty?.snapshot();
    port.close();
    await expect(snapshot).rejects.toMatchObject({ code: 'terminal.spawn_failed' });
    expect(await proc.exited).toEqual({ exitCode: null, signal: null });
    const next = connect(2);
    try {
      expect((await bridge.spawn(command)).pid).toBe(42);
    } finally {
      next.close();
    }
  } finally {
    port.close();
    bridge.close();
  }
});
const caller = { principal: 'local-desktop', clientId: 'local' } as const;
function channel(clock: Clock, snapshot = async () => ({ seq: 1, data: 'one' })) {
  return terminalOutput(
    clock,
    {
      pause: vi.fn(),
      resume: vi.fn(),
      resize: vi.fn(),
      snapshot,
    },
    createRedactor(),
  );
}
it('L20 AC 17: only live readers can fall back to replay on capture failure', async () => {
  const { clock } = testKernel();
  const error = new Error('screen unavailable');
  const output = channel(clock, async () => {
    throw error;
  });
  output.push('first');
  output.push('second');
  const reader = output.attach(undefined, caller);
  expect((await reader.next()).value).toMatchObject({
    type: 'snapshot',
    cursor: 2,
    value: { data: 'firstsecond' },
  });
  await reader.return(undefined);
  await expect(output.snapshot(2000)).rejects.toBe(error);
});

it('L20 AC 17: never drops the write immediately after a pending snapshot or spends credit twice', async () => {
  const { clock } = testKernel();
  const output = channel(clock);
  let wake = () => {},
    bytes = 0;
  const credit = {
    room: () => ({ items: 1, bytes }),
    sent: vi.fn(),
    onAck(fn: () => void) {
      wake = fn;
      return () => {};
    },
  };
  const stream = output.attach(undefined, {
    ...caller,
    stream: { streamId: 'test-stream', credit },
  });
  const first = stream.next();
  output.push('one');
  output.push('two');
  expect((await first).value).toMatchObject({ type: 'snapshot', cursor: 1 });
  const next = stream.next();
  await Promise.resolve();
  expect(credit.sent).not.toHaveBeenCalled();
  bytes = 3;
  wake();
  expect((await next).value).toMatchObject({
    type: 'items',
    cursor: 2,
    items: [{ kind: 'output', data: 'two' }],
  });
  expect(credit.sent).toHaveBeenCalledWith(2, 3);
  await stream.return(undefined);
});

it('L20 AC 17: a cancelled workspace launch does not reach a late PTY host', async () => {
  const { clock, ids } = testKernel();
  const bridge = createDesktopPtyBridge(clock);
  const controller = new AbortController();
  const ws = createLocalWorkspace({
    clock,
    guard: () => 'outside_scope',
    token: ids.ulid,
    spawner: bridge,
    trashDir: '/unused',
    sandbox: 'unsandboxed',
  });
  const pending = ws.spawn(['test'], {
    owner: 'terminal',
    cwd: '/fixture',
    timeoutMs: 0,
    signal: controller.signal,
    env: {},
    pty: command.pty,
  });
  controller.abort();
  const postMessage = vi.fn();
  bridge.attach(1, { postMessage, on: vi.fn(), close: vi.fn() });
  await Promise.resolve();
  bridge.close();
  await expect(pending).rejects.toMatchObject({ code: 'terminal.spawn_failed' });
  expect(postMessage).not.toHaveBeenCalled();
});
