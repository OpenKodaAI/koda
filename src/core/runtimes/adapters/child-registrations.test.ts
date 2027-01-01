import { expect, it, onTestFinished, vi } from 'vitest';
import { fixture, all } from './fixture';
import { createExternalRuntimes } from './index';

function tracked() {
  const f = fixture();
  const active = new Set<string>();
  const released: string[] = [];
  let generation = 0;
  f.deps.launch = async (_kind, start, spawn = true) => {
    if (!spawn) return f.launch;
    const label = start.agentId + '/' + ++generation;
    active.add(label);
    return {
      ...f.launch,
      releaseChild() {
        active.delete(label);
        released.push(label);
      },
    };
  };
  const registry = createExternalRuntimes(f.deps);
  onTestFinished(() => registry.close());
  return { ...f, registry, runtime: registry.get('codex'), active, released };
}

it('L05 §5.8 revalidation preserves each live child and a resumed agent gets a fresh registration', async () => {
  const {
    active,
    released,
    runtime,
    registry,
    start,
    turn,
    peers: [a, b],
  } = tracked();
  const left = await runtime.start(start);
  const right = await runtime.start({ ...start, agentId: 'b' });
  await runtime.send(left, turn);
  a.emit({
    method: 'turn/completed',
    params: { threadId: 'T', turn: { id: 'turn', status: 'completed' } },
  });
  await all(runtime.events(left));
  expect([...active]).toEqual(['a/1', 'b/2']);
  await runtime.dispose(left);
  expect([...active]).toEqual(['b/2']);
  b.exit();
  await vi.waitFor(() => expect(active.size).toBe(0));
  await runtime.resume(right);
  expect([...active]).toEqual(['b/3']);
  await registry.close();
  expect(released).toEqual(['a/1', 'b/2', 'b/3']);
});

it.each(['bridge', 'spawn', 'established'])(
  'L05 §5.8 failure during %s retires only the new child registration',
  async (stage) => {
    const { active, released, deps, runtime, start, spawn } = tracked();
    await runtime.start(start);
    const fail = async (): Promise<never> => {
      throw new Error('synthetic startup failure');
    };
    if (stage === 'bridge') deps.prepareBridge = fail;
    if (stage === 'spawn') spawn.mockImplementationOnce(fail);
    if (stage === 'established') deps.established = fail;
    await expect(runtime.start({ ...start, agentId: 'b' })).rejects.toThrow();
    expect([...active]).toEqual(['a/1']);
    expect(released).toEqual(['b/2']);
  },
);
