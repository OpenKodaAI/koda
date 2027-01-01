import { expect, it, onTestFinished } from 'vitest';
import { createMockCore } from '..';

function setup() {
  const core = createMockCore({ params: new URLSearchParams('seed=empty&live=off') });
  onTestFinished(() => core.dispose());
  return core;
}
it('L20 AC 17 replay terminal output, isolate cancellation and finish the live reader', async () => {
  const core = setup();
  const { code, status } = core.client;
  const {
    value: { id },
  } = await code.createTerminal({ cols: 80, rows: 24 });
  expect((await status.snapshot({})).terminals).toBe(1);
  const streamId = 'stream-id-123';
  const read = (await code.attachTerminal({ id, streamId }))[Symbol.asyncIterator]();
  expect((await read.next()).value).toMatchObject({ type: 'snapshot', cursor: 0 });
  await core.connect().streams.cancel({ streamId });
  await code.writeTerminal({ id, data: 'sample' });
  expect((await read.next()).value).toMatchObject({
    type: 'items',
    items: [{ kind: 'output', data: 'sample' }],
    cursor: 1,
  });
  await core.client.streams.cancel({ streamId });
  expect((await read.next()).done).toBe(true);
  const replay = (await code.attachTerminal({ id, after: 0 }))[Symbol.asyncIterator]();
  expect((await replay.next()).value).toMatchObject({ type: 'items', cursor: 1 });
  await code.killTerminal({ id });
  await expect(code.writeTerminal({ id, data: 'more' })).rejects.toMatchObject({
    code: 'terminal.exited',
  });
  expect((await replay.next()).value).toMatchObject({ type: 'items', items: [{ kind: 'exit' }] });
  expect((await replay.next()).value).toMatchObject({ type: 'end', reason: 'completed' });
  await replay.return?.();
  expect(core.feed.activeStreams).toBe(0);
  expect(JSON.stringify(core.kernel.changesAfter(0))).not.toContain('sample');
  expect((await status.snapshot({})).terminals).toBe(0);
});
it('L20 AC 17 falls back to a bounded snapshot when the reader falls outside replay', async () => {
  const core = setup();
  const { code } = core.client;
  const {
    value: { id },
  } = await code.createTerminal({ cols: 80, rows: 24 });
  for (let i = 0; i < 17; i++)
    await code.writeTerminal({ id, data: String.fromCharCode(65 + i).repeat(65536) });
  const reader = (await code.attachTerminal({ id, after: 0 }))[Symbol.asyncIterator]();
  const next = await reader.next();
  if (next.done) throw new Error('Incomplete replay');
  const frame = next.value;
  expect(frame).toMatchObject({ type: 'snapshot', cursor: 17 });
  if (!frame || frame.type !== 'snapshot') throw new Error('Missing replay snapshot');
  expect(frame.value.data.endsWith('Q')).toBe(true);
  expect(frame.value.data.length).toBeLessThanOrEqual(1048576);
  await reader.return?.();
  expect(core.feed.activeStreams).toBe(0);
});
it('L30 AC 2 rejects user input for a closed terminal and cancels an idle reader', async () => {
  const core = setup();
  const { code } = core.client;
  const {
    value: { id },
  } = await code.createTerminal({ cols: 80, rows: 24 });
  const controller = new AbortController();
  const reader = (await code.attachTerminal({ id }, { signal: controller.signal }))[
    Symbol.asyncIterator
  ]();
  await reader.next();
  const waiting = reader.next();
  controller.abort();
  expect((await waiting).done).toBe(true);
  expect(core.feed.activeStreams).toBe(0);
  await code.closeTerminal({ id });
  await expect(code.writeTerminal({ id, data: 'again' })).rejects.toMatchObject({
    code: 'rpc.not_found',
  });
});
it.each(['user', 'setup', 'archive', 'signin'] as const)(
  'L20 AC 17 restarts an exited %s as a new user shell without replaying its input',
  async (kind) => {
    const { state, client } = setup();
    const terminals = state.code.terminals;
    const original = { title: 'Review', cwd: '/mock/demo', kind, cols: 105, rows: 40 };
    let invoked = 0;
    const { id } = terminals.start(original, 'previous output', () => {
      invoked++;
      return true;
    });
    expect(() => terminals.restart(id, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'rpc.invalid_input' }),
    );
    terminals.exit(id, 1);
    if (kind === 'signin')
      expect(() => terminals.restart(id, 'remote')).toThrow(
        expect.objectContaining({ code: 'rpc.forbidden' }),
      );
    const row = terminals.restart(id, 'local-desktop');
    expect(row).toMatchObject({
      ...original,
      id,
      kind: 'user',
      shell: 'zsh',
      state: 'running',
      exitCode: null,
    });
    expect(row.generation).toBeGreaterThan(0);
    expect(terminals.list()).toHaveLength(1);
    const reader = (
      await client.code.attachTerminal({ id, after: 0, generation: row.generation! + 1 })
    )[Symbol.asyncIterator]();
    expect((await reader.next()).value).toMatchObject({
      type: 'snapshot',
      cursor: 0,
      value: { data: '' },
    });
    await client.code.writeTerminal({ id, data: '\r' });
    expect(invoked).toBe(0);
    await reader.return?.();
  },
);
